// GEMS 현황 중계(12-15): 집 PC가 올린 현황 JSON을 오라클 서버가 보관하고 링콩 앱·태콩이 읽기만 하는지.
// 여기서 보는 것: ①섹션 묶기(낱개 units·capital·orders → system·account, 모르는 섹션 거부)와 합치기(부분 갱신), 장중·종가 검색 섹션 구분
// ②상한(섹션 2MB·전체 4MB·깊이 24)과 위험한 키(__proto__) 제거 ③3인 합의 점수 정리·덮어쓰기·합의 평균
// ④열쇠가 없으면 503, 틀리면 401, Bearer·X-Gems-Token·방 주인 열쇠가 모두 되는지
// ⑤서버를 다시 띄워도 남는지, 저장 파일에 열쇠가 없는지 ⑥4MB를 넘는 본문을 거부하는지
import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'
import zlib from 'node:zlib'
import { spawn } from 'node:child_process'
import { createGemsRelay, SECTIONS, kstDate, MAX_SCAN_DAYS, SCAN_GROUPS, blockWarnings } from '../gems-relay.mjs'

const D = path.resolve(import.meta.dirname, '..'), NODE = process.execPath, PORT = 48985, B = `http://127.0.0.1:${PORT}`
const nap = (ms) => new Promise((k) => setTimeout(k, ms))
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aigit-gems-'))
const TOKEN = 'gems-relay-test-token-0123456789'

const relay = (home = tmp(), token = TOKEN) => createGemsRelay({ home, token })

// ── ① 섹션 묶기·합치기 ──
test('섹션 묶기: 낱개 units·capital은 운용 현황(system)으로, orders·fills·positions는 계좌·체결(account)로', () => {
  const empty = relay().snapshot()   // 아직 아무것도 안 올라온 서버: 앱은 전부 「미수신」으로 그린다
  assert.deepEqual(empty.sections, {}); assert.equal(empty.updatedAt, null); assert.equal(empty.meta.missing.length, SECTIONS.length)
  const g = relay()
  const r = g.push({ units: [{ name: '1호 256' }], capital: { buying_power: 1000000 }, orders: [{ id: 'o1' }], fills: [], positions: [{ symbol: '005930' }], source: { gems: 'GEMS', pc_time: '2026-12-15T02:10:45+09:00' } })
  assert.deepEqual(r.received.sort(), ['account', 'system'])
  const s = g.snapshot()
  assert.equal(s.sections.system.units[0].name, '1호 256')   // 받은 본문은 이름·값을 바꾸지 않는다
  assert.equal(s.sections.system.capital.buying_power, 1000000)
  assert.deepEqual(s.sections.account.positions, [{ symbol: '005930' }])
  assert.equal(s.source.gems, 'GEMS')
  assert.ok(!Number.isNaN(Date.parse(s.updatedAt)))
  // 아직 안 올라온 섹션은 missing으로 알려 준다(앱이 「미수신」으로 표시)
  assert.ok(s.meta.missing.includes('news') && s.meta.missing.includes('journal'))
  assert.ok(!s.meta.missing.includes('system'))
  // 부분 갱신: units만 다시 올려도 system·capital은 남는다(합치기)
  g.push({ units: [{ name: '2호 밥그릇 3단계' }] })
  assert.equal(g.snapshot().sections.system.units[0].name, '2호 밥그릇 3단계')
  assert.equal(g.snapshot().sections.system.capital.buying_power, 1000000)
  // 섹션을 통째로 보내는 모양도 받는다
  g.push({ sections: { news: { articles: [{ title: '공시' }] } } })
  assert.equal(g.snapshot().sections.news.articles[0].title, '공시')
  // 모르는 섹션은 오타로 보고 거부한다(조용히 버리지 않는다)
  assert.throws(() => g.push({ sections: { newz: {} } }), (e) => e.c === 400 && e.code === 'gems_section_unknown')
  assert.throws(() => g.push({}), (e) => e.c === 400 && e.code === 'gems_empty')
})

test('장중 검색(intraday_candidates)은 10번째 허용 섹션 — 종가 검색과 따로 담긴다', () => {
  assert.equal(SECTIONS.length, 10)
  assert.deepEqual(SECTIONS, ['system', 'intraday_candidates', 'closing_candidates', 'search_history', 'journal', 'performance', 'searchers', 'account', 'connections', 'news'])
  const g = relay()
  // 섹션 이름 그대로 보내는 모양과, 낱개 키로 보내는 모양 모두 받는다
  const r = g.push({ intraday_candidates: { candidates: [{ symbol: '000660', name: 'SK하이닉스', score: 78, found_at: '2026-12-15T10:12:30+09:00' }] } })
  assert.deepEqual(r.received, ['intraday_candidates'])
  assert.ok(!r.missing.includes('intraday_candidates'))
  const s = g.snapshot()
  assert.equal(s.sections.intraday_candidates.candidates[0].symbol, '000660')   // 받은 본문은 그대로
  // 종가 검색 섹션은 따로 남는다(한쪽을 올려도 다른 쪽을 지우지 않는다)
  g.push({ sections: { closing_candidates: { candidates: [{ symbol: '005930', name: '삼성전자', score: 82 }] } } })
  assert.equal(g.snapshot().sections.intraday_candidates.candidates[0].symbol, '000660')
  assert.equal(g.snapshot().sections.closing_candidates.candidates[0].symbol, '005930')
  // 모르는 이름(intraday 등)은 그대로 오타로 거부한다
  assert.throws(() => g.push({ sections: { intraday: {} } }), (e) => e.c === 400 && e.code === 'gems_section_unknown')
})

test('상한: 섹션 2MB·전체 4MB·깊이 24, 위험한 키는 버린다', () => {
  const g = relay()
  const big = 'x'.repeat(2 * 1024 * 1024 + 10)
  assert.throws(() => g.push({ sections: { news: { body: big } } }), (e) => e.c === 413 && e.code === 'gems_section_too_large')
  // 깊이 초과(24단계)는 받지 않는다
  let deep = {}
  for (let i = 0; i < 40; i++) deep = { a: deep }
  assert.throws(() => g.push({ sections: { news: deep } }), (e) => e.c === 413 && e.code === 'gems_too_deep')
  // __proto__ 같은 키는 저장하지 않는다(오염 방지)
  const body = JSON.parse('{"sections":{"news":{"__proto__":{"polluted":1},"title":"ok"}}}')
  g.push(body)
  assert.deepEqual(g.snapshot().sections.news, { title: 'ok' })
  assert.equal({}.polluted, undefined)
  assert.equal(g.limits.maxSnapshot, 4 * 1024 * 1024)
})

// ── ② 3인 합의 점수 ──
test('3인 합의 점수: 참가자별 한 표(다시 올리면 덮어씀), 합의는 평균·인원과 함께', () => {
  const g = relay()
  const date = kstDate()
  const r1 = g.pushScores({ participant_id: 'gpt', scores: [{ symbol: '005930', score: 82, verdict: '매수', basis: '종가 강세' }], model: 'gpt-5' })
  assert.equal(r1.saved, 1)
  g.pushScores({ participant_id: 'gemini', scores: { '005930': 74 } })   // 종목→점수 맵도 받는다
  g.pushScores({ participant_id: '태콩', symbol: '005930', score: 90, confidence: 80, basis: ['거래량', '외인'] })
  const c = g.getScores({ symbol: '005930' }).consensus[0]
  assert.equal(c.count, 3)
  assert.equal(c.avg, 82)   // (82+74+90)/3 = 82
  assert.deepEqual(c.members.map((m) => m.participant_id).sort(), ['gemini', 'gpt', '태콩'])
  assert.equal(c.members[2].confidence, 0.8)   // 80% → 0.8
  // 같은 참가자가 다시 올리면 최신 한 표로 덮어쓴다(표가 늘지 않는다)
  g.pushScores({ participant_id: 'gpt', scores: [{ symbol: '005930', score: 60 }] })
  const c2 = g.getScores({ symbol: '005930' }).consensus[0]
  assert.equal(c2.count, 3); assert.equal(c2.avg, 74.67)
  // 참가자·점수가 없으면 거부
  assert.throws(() => g.pushScores({ scores: [{ symbol: 'A', score: 1 }] }), (e) => e.code === 'gems_participant_required')
  assert.throws(() => g.pushScores({ participant_id: 'gpt', scores: [] }), (e) => e.code === 'gems_scores_empty')
  // 참가자·종목 필터
  assert.equal(g.getScores({ participant_id: 'gemini' }).entries.length, 1)
  assert.equal(g.getScores({ date }).entries.length, 3)
  // 숫자는 유한한 값만, 점수는 소수 둘째 자리까지
  const r = g.pushScores({ participant_id: 'gpt', date: '2026-12-14', scores: [{ symbol: '000660', score: '71.239', confidence: 0.5 }] })
  const e = g.getScores({ symbol: '000660' }).entries[0]
  assert.equal(e.score, 71.24); assert.equal(e.date, '2026-12-14'); assert.equal(r.date, '2026-12-14')
})

// ── ⓪ 압축 블록(zlib+base64)과 새 블록·날짜별 이력(12-16) ──
const pack = (v) => { const raw = Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)); return { encoding: 'zlib+base64', bytes: raw.length, data: zlib.deflateSync(raw).toString('base64') } }
const CLOSE = { version: 1, day: '2026-12-12', names: { '005930': '삼성전자', '000660': 'SK하이닉스' }, close: [['005930', 70000, 1000, 123456789, 3, '2026-12-12T15:30:00+09:00', '종가 순위 통과'], ['000660', 180000, 500, 4242, 1, '2026-12-12T15:30:00+09:00', '대조 대기']], scanned: 2, failed: 0, coverage: 2, overlap: [3, 1, 0, 0, 0], shortlist: [{ code: '005930', price: 70000 }], authority: 'NONE' }
const SESSION = { version: 1, day: '2026-12-15', names: { '005930': '삼성전자', '000660': 'SK하이닉스' }, hits: [['005930', 'KRX', '09:01:02', '10:02:03', 70000, 71000, 987654321, 3, 2, 3], ['000660', 'NXT', '09:03:04', '09:40:00', 180000, 181000, 12345, 1, 1, 1]], news: [['005930', '2026-12-15T08:10:00+09:00', '삼성전자 공시', '접수']], reviews: [{ symbol: '005930', day: '2026-12-15', models: { GPT: { score: 80, reason: '외인' } }, phase: 'intraday' }], excluded: { '000660': '단독 뉴스 없음' }, authority: 'NONE' }
const LIVE = { day: '2026-12-15', rows: [['005930', 'KRX', '10:11:12', 70500, 3456789, 3, '2026-12-15T10:11:13+09:00']], ttl: 90, authority: 'NONE' }
const FUNNEL = { closing_day: '2026-12-12', matched: 2, overlap: [3, 1, 0, 0, 0], daily_hits: 2, recent: 1, errors: 0, dispatched: 1, analysis_limit: 40, status: '종가 대조 완료', updated: '2026-12-15T15:35:00+09:00', rejected: { '000660': '가격 대조 실패' } }

test('압축 블록(zlib+base64): 서버가 Base64→zlib→bytes 검증→JSON 파싱까지 풀어서 보관한다', () => {
  const g = relay()
  const r = g.push({ sections: { searchers: { list: [{ no: 6, name: '6호 뉴스' }], closing_scan: pack(CLOSE) } } })
  assert.equal(r.ok, true)
  assert.deepEqual(r.blocks, [{ block: 'searchers.closing_scan', packed: true, ok: true, bytes: Buffer.byteLength(JSON.stringify(CLOSE)), section: 'searchers' }])
  assert.deepEqual(r.warnings, [])
  const searchers = g.snapshot().sections.searchers
  assert.deepEqual(searchers.closing_scan, CLOSE)   // 푼 값은 이름·숫자를 바꾸지 않는다
  assert.equal(searchers.list[0].name, '6호 뉴스')   // 같은 섹션의 다른 칸은 남는다
  assert.equal(searchers.closing_scan.encoding, undefined)   // base64를 화면까지 들고 가지 않는다
  // 압축하지 않고 그대로 올린 블록도 같은 자리에 그대로 담긴다
  g.push({ sections: { search_history: { session: SESSION } } })
  assert.deepEqual(g.snapshot().sections.search_history.session, SESSION)
  assert.deepEqual(g.snapshot().meta.warnings, [])
})

test('풀지 못한 압축 블록은 그 블록만 「자료 확인 필요」로 두고 다른 섹션·그전 값은 그대로 둔다', () => {
  const g = relay()
  g.push({ sections: { searchers: { list: [{ no: 1 }] }, search_history: { rows: [{ at: '2026-12-14T15:40:00+09:00' }] } } })
  const cases = [
    ['bytes 불일치', { ...pack({ day: '2026-12-14' }), bytes: 999 }, 'gems_block_size_mismatch'],
    ['Base64 아님', { encoding: 'zlib+base64', bytes: 10, data: 'not base64!!' }, 'gems_block_base64'],
    ['zlib 아님', { encoding: 'zlib+base64', bytes: 5, data: Buffer.from('hello').toString('base64') }, 'gems_block_inflate'],
    ['JSON 아님', pack('not json'), 'gems_block_json'],
    ['모르는 형식', { encoding: 'gzip+base64', bytes: 4, data: 'AAAA' }, 'gems_block_encoding_unknown'],
    ['푼 크기 상한 초과', { encoding: 'zlib+base64', bytes: 5 * 1024 * 1024, data: 'AAAA' }, 'gems_block_too_large'],
    ['data 없음', { encoding: 'zlib+base64', bytes: 4, data: '' }, 'gems_block_empty'],
  ]
  for (const [label, block, code] of cases) {
    const r = g.push({ sections: { search_history: { session: block } } })
    assert.equal(r.blocks[0].ok, false, label)
    assert.equal(r.blocks[0].code, code, label)
    const session = g.snapshot().sections.search_history.session
    assert.equal(session.needs_check, true, label)
    assert.equal(session.data, null, label)          // base64를 그대로 두지 않는다(메모리·디스크 보호)
    assert.equal(session.code, code, label)
    assert.equal(g.snapshot().sections.searchers.list[0].no, 1, label)   // 다른 섹션은 그대로
    assert.equal(g.snapshot().sections.search_history.rows[0].at, '2026-12-14T15:40:00+09:00', label)
  }
  // 푼 자료가 너무 깊으면 받지 않는다
  let deep = {}
  for (let i = 0; i < 40; i++) deep = { a: deep }
  assert.equal(g.push({ sections: { search_history: { session: pack(deep) } } }).blocks[0].code, 'gems_block_too_deep')
  // 푼 자료에 __proto__가 있어도 오염되지 않는다
  g.push({ sections: { search_history: { session: pack(JSON.parse('{"__proto__":{"polluted":1},"day":"2026-12-14"}')) } } })
  assert.equal({}.polluted, undefined)
  assert.equal(g.snapshot().sections.search_history.session.day, '2026-12-14')
  // 압축이 풀렸는지는 스냅샷 meta.warnings로도 드러난다(앱이 「자료 확인 필요」를 그린다)
  g.push({ sections: { searchers: { closing_scan: { encoding: 'zlib+base64', bytes: 10, data: 'nope!!' } } } })
  assert.ok(g.snapshot().meta.warnings.some((w) => w.block === 'searchers.closing_scan' && w.code === 'gems_block_base64'))
})

test('새 블록 4개: live_scan·funnel이 서로를 지우지 않고, 알 수 없는 하위 필드도 남는다', () => {
  const g = relay()
  g.push({ system: { system: { live: false, emergency_stop: false, session: '장외', funnel: { ...FUNNEL, unknown_sub: { keep: 1 } } }, units: [{ no: 1 }], capital: { buying_power: 1000000 } } })
  // live_scan만 올려도 funnel·emergency_stop은 남는다(한 단계 더 합치기)
  g.push({ system: { system: { live_scan: LIVE } } })
  let sys = g.snapshot().sections.system
  assert.deepEqual(sys.system.live_scan, LIVE)
  assert.equal(sys.system.funnel.status, '종가 대조 완료')
  assert.equal(sys.system.funnel.analysis_limit, 40)
  assert.equal(sys.system.emergency_stop, false)
  assert.equal(sys.units[0].no, 1)
  assert.equal(sys.capital.buying_power, 1000000)
  // funnel 한 칸만 다시 올려도 live_scan·모르는 하위 필드는 남는다
  g.push({ system: { system: { funnel: { closing_day: '2026-12-12', matched: 3 } } } })
  sys = g.snapshot().sections.system
  assert.equal(sys.system.funnel.matched, 3)
  assert.equal(sys.system.funnel.unknown_sub.keep, 1)
  assert.equal(sys.system.live_scan.ttl, 90)
  // 모양이 어긋나면 값을 바꾸지 않고 알리기만 한다
  g.push({ system: { system: { live_scan: { ...LIVE, ttl: '오분', authority: 'ORDER' } } } })
  const codes = blockWarnings({ system: { data: g.snapshot().sections.system } }).map((w) => w.code)
  assert.ok(codes.includes('gems_block_ttl'))
  assert.ok(codes.includes('gems_block_authority'))   // 읽기 전용이 아닌 authority는 드러낸다
  assert.equal(g.snapshot().sections.system.system.live_scan.ttl, '오분')   // 값은 그대로 둔다
  // 후보 목록에 검색 전체 행이 섞이면 알린다
  g.push({ closing_candidates: { candidates: [{ symbol: '005930', name: '삼성전자', score: 82 }, ['000660', 180000]] } })
  assert.ok(blockWarnings({ closing_candidates: { data: g.snapshot().sections.closing_candidates } }).some((w) => w.code === 'gems_candidates_mixed'))
  // 후보 목록은 검색 전체(close·hits)와 섞이지 않는다
  assert.equal(g.snapshot().sections.closing_candidates.candidates.length, 2)
})

test('날짜별 검색 이력: 날짜마다 한 벌 보관하고 오래된 날짜부터 버린다', () => {
  const g = relay()
  const days = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-15']
  for (const d of days) g.push({ sections: { searchers: { closing_scan: { ...CLOSE, day: d } } } })
  const list = g.scanDays()
  assert.equal(list.days.length, MAX_SCAN_DAYS)          // 10일까지만
  assert.equal(list.days[0], '2026-12-15')
  assert.ok(!list.days.includes('2026-12-01'))            // 가장 오래된 날짜부터 버린다
  assert.equal(list.authority, 'NONE')
  assert.equal(list.meta['2026-12-12'].groups.close, 2)
  // 장중 누적(session)은 그날(오늘)로 따로 담긴다 — 종가 스캔 날짜와 달라도 섞지 않는다
  g.push({ search_history: { session: SESSION } })
  assert.equal(g.scanLog('2026-12-15').groups.hits, 2)
  assert.equal(g.scanLog('2026-12-15').groups.close, 2)
  assert.equal(g.scanLog('2026-12-12').groups.hits, 0)   // 12-12에는 12-15의 장중 누적이 섞이지 않는다
  // 사설 게이트웨이와 같은 묶음 이름·같은 모양으로 나눠 준다
  assert.deepEqual(SCAN_GROUPS, ['current', 'hits', 'close', 'news', 'reviews', 'shortlist'])
  const close = g.scanLog('2026-12-12', 'close', { offset: 0, limit: 1 })
  assert.equal(close.total, 2); assert.equal(close.offset, 0); assert.equal(close.limit, 1)
  assert.deepEqual(close.items, [CLOSE.close[0]])
  assert.deepEqual(close.names, { '005930': '삼성전자' })   // 이 쪽에 실린 종목만
  assert.equal(close.overlap[0], 3); assert.equal(close.coverage, 2); assert.equal(close.failed, 0)
  const hits = g.scanLog('2026-12-15', 'hits', { offset: 1, limit: 5 })
  assert.equal(hits.total, 2); assert.deepEqual(hits.items, [SESSION.hits[1]])
  assert.deepEqual(hits.excluded, { '000660': '단독 뉴스 없음' })
  assert.equal(hits.names['000660'], 'SK하이닉스')
  // limit은 250을 넘지 않는다
  assert.equal(g.scanLog('2026-12-15', 'hits', { limit: 999 }).limit, 250)
  // 없는 날짜·모르는 묶음·잘못된 날짜
  assert.throws(() => g.scanLog('1999-01-01', 'close'), (e) => e.c === 404 && e.code === 'gems_day_unknown')
  assert.throws(() => g.scanLog('2026-12-15', 'nope'), (e) => e.c === 404 && e.code === 'gems_group_unknown')
  assert.throws(() => g.scanLog('2026-13-01', 'close'), (e) => e.c === 400 && e.code === 'gems_day_invalid')
  // 풀지 못한 블록은 그날의 check로 드러나고, 엉뚱한 행을 지어내지 않는다
  g.push({ searchers: { closing_scan: { encoding: 'zlib+base64', bytes: 4, data: '!!' } } })
  assert.equal(g.scanLog('2026-12-12', 'close').items.length, 2)
})

// ── ③ 서버 통합 ──
let home, child, ownerKey
const up = async (token = TOKEN) => {
  home = home || tmp()
  child = spawn(NODE, [path.join(D, 'server.mjs')], { env: { ...process.env, AGENTTALK_HOME: home, AGENTTALK_NO_OFFICE: '1', AGENTTALK_NO_AUTOUPDATE: '1', AGENTTALK_PORT: String(PORT), GEMS_RELAY_TOKEN: token }, stdio: 'ignore' })
  for (let i = 0; i < 80; i++) { try { await fetch(B + '/api/hello'); return } catch { await nap(100) } }
  throw new Error('서버가 뜨지 않았습니다')
}
const stop = () => new Promise((ok) => { if (!child || child.exitCode !== null) return ok(); child.once('exit', () => ok()); child.kill('SIGTERM'); setTimeout(() => { try { child.kill('SIGKILL') } catch {} ok() }, 4000) })
const call = async (p, { method = 'GET', body, token, header = 'authorization' } = {}) => {
  const headers = {}
  if (token) headers[header] = header === 'authorization' ? `Bearer ${token}` : token
  const r = await fetch(`${B}/api/gems/${p}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await r.text()
  let j = null; try { j = JSON.parse(text) } catch {}
  return { s: r.status, j, text }
}
const SAMPLE = {
  source: { gems: 'GEMS', pc_time: '2026-12-15T02:10:45+09:00', mode: 'READ_ONLY' },
  sections: {
    system: { system: { live: false, emergency_stop: false }, units: [{ name: '1호 256', holdings: 0 }], capital: { buying_power: 1000000, cost: 0 } },
    intraday_candidates: { candidates: [{ symbol: '000660', name: 'SK하이닉스', score: 78, found_at: '2026-12-15T10:12:30+09:00' }] },
    closing_candidates: { candidates: [{ symbol: '005930', name: '삼성전자', score: 82 }] },
    search_history: { rows: [{ at: '2026-12-14T15:40:00+09:00', searcher: '256', result: '후보 3' }] },
    journal: { entries: [] }, performance: { summary: { trades: 0 } },
    searchers: { list: [{ name: '256', on: true }] },
    account: { account: { no: 'MASKED' }, orders: [], fills: [], positions: [] },
    connections: { brokers: [{ name: '키움', state: '연결' }] }, news: { articles: [] },
  },
}

before(async () => { await up() })
after(async () => { await stop() })

test('열쇠: 없으면 503(꺼짐), 틀리면 401, Bearer·X-Gems-Token·방 주인 열쇠는 통과', async () => {
  // 틀린 열쇠·빈 열쇠
  assert.equal((await call('snapshot')).s, 401)
  assert.equal((await call('snapshot', { token: 'nope' })).s, 401)
  assert.equal((await call('snapshot', { method: 'POST', body: SAMPLE })).s, 401)
  // 맞는 열쇠(Bearer)로 올리고 읽는다
  const post = await call('snapshot', { method: 'POST', body: SAMPLE, token: TOKEN })
  assert.equal(post.s, 200); assert.equal(post.j.ok, true)
  assert.deepEqual(post.j.received.sort(), SECTIONS.slice().sort())
  // X-Gems-Token 헤더도 받는다(링콩 앱이 쓰기 쉽게)
  const xg = await call('snapshot', { token: TOKEN, header: 'x-gems-token' })
  assert.equal(xg.s, 200); assert.equal(xg.j.relayVersion, 'gems-relay-1')
  assert.equal(xg.j.sections.system.capital.buying_power, 1000000)
  assert.equal(xg.j.sections.account.account.no, 'MASKED')
  assert.deepEqual(xg.j.meta.missing, [])
  assert.equal(xg.j.source.mode, 'READ_ONLY')
  // 방 주인 열쇠(기존 노르 인증)로도 읽고 올린다
  ownerKey = fs.readFileSync(path.join(home, 'owner.token'), 'utf8').trim()
  const own = await call('snapshot', { token: ownerKey, header: 'x-agenttalk' })
  assert.equal(own.s, 200)
  assert.equal((await call('snapshot', { method: 'POST', body: { units: [{ name: '2호' }] }, token: ownerKey, header: 'x-agenttalk' })).s, 200)
  // 열쇠가 응답에 새지 않는다
  assert.ok(!xg.text.includes(TOKEN))
})

test('섹션 하나만 읽기·목록, 부분 갱신은 다른 섹션을 지우지 않는다', async () => {
  const one = await call('snapshot/system', { token: TOKEN })
  assert.equal(one.s, 200); assert.equal(one.j.section, 'system')
  assert.equal(one.j.data.units[0].name, '2호')   // 바로 위에서 units만 올린 결과
  assert.equal(one.j.data.capital.buying_power, 1000000)
  const q = await call('snapshot?section=news', { token: TOKEN })
  assert.equal(q.j.section, 'news')
  const intra = await call('snapshot/intraday_candidates', { token: TOKEN })
  assert.equal(intra.s, 200); assert.equal(intra.j.section, 'intraday_candidates')
  assert.equal(intra.j.data.candidates[0].name, 'SK하이닉스')
  assert.equal((await call('section/nope', { token: TOKEN })).s, 404)
  const list = await call('sections', { token: TOKEN })
  assert.deepEqual(list.j.sections, SECTIONS)
  assert.equal(list.j.snapshot.meta.sections.system.data, undefined)   // 목록은 섹션 본문을 싣지 않는다
})

test('3인 합의 점수 중계: 올리고 → 집 PC가 폴링(since)으로 가져간다', async () => {
  const t0 = Date.now() - 1
  for (const [pid, score] of [['gpt', 80], ['gemini', 70], ['태콩', 90]]) {
    const r = await call('ai-scores', { method: 'POST', token: TOKEN, body: { participant_id: pid, scores: [{ symbol: '005930', score, basis: `${pid} 근거` }] } })
    assert.equal(r.s, 200); assert.equal(r.j.participant_id, pid)
  }
  const since = await call(`ai-scores?since=${t0}`, { token: TOKEN })
  assert.equal(since.s, 200)
  assert.equal(since.j.entries.length, 3)
  const c = since.j.consensus.find((x) => x.symbol === '005930')
  assert.equal(c.count, 3); assert.equal(c.avg, 80)
  assert.ok(!JSON.stringify(since.j).includes(TOKEN))
  // 스냅샷에도 합의 요약이 함께 실린다(앱이 한 번에 그린다)
  const snap = await call('snapshot', { token: TOKEN })
  assert.equal(snap.j.ai_scores.consensus.find((x) => x.symbol === '005930').count, 3)
})

test('4MB를 넘는 본문은 거부하고, 그전 스냅샷은 그대로 둔다', async () => {
  const before = (await call('snapshot', { token: TOKEN })).j
  const huge = 'x'.repeat(4 * 1024 * 1024 + 1024)
  const r = await call('snapshot', { method: 'POST', token: TOKEN, body: { sections: { news: { body: huge } } } }).catch(() => ({ s: 0 }))
  assert.ok([0, 413].includes(r.s), `413이어야 합니다(받은 값 ${r.s})`)   // 서버가 읽다가 끊으면 클라이언트는 오류로 본다
  const after = (await call('snapshot', { token: TOKEN })).j
  assert.equal(after.meta.sections.news.updatedAt, before.meta.sections.news.updatedAt)
})

test('서버를 다시 띄워도 남고, 저장 파일에 열쇠가 없다', async () => {
  await nap(1600)   // 저장은 1.2초 뒤 한 번(디스크를 계속 긁지 않는다)
  await stop()
  await up()
  const j = (await call('snapshot', { token: TOKEN })).j
  assert.equal(j.sections.system.capital.buying_power, 1000000)
  assert.equal(j.sections.news.articles.length, 0)
  assert.equal(j.ai_scores.count, 3)
  assert.equal((await call('snapshot', { token: 'nope' })).s, 401)
  const raw = fs.readFileSync(path.join(home, 'gems-snapshot.json'), 'utf8') + fs.readFileSync(path.join(home, 'gems-ai-scores.json'), 'utf8')
  assert.ok(!raw.includes(TOKEN))
  assert.equal(fs.statSync(path.join(home, 'gems-snapshot.json')).mode & 0o777, 0o600)
})

test('열쇠를 설정하지 않은 서버는 중계 전체가 꺼진다(503)', async () => {
  await stop()
  await up('')
  const g = await call('snapshot', { token: TOKEN })
  assert.equal(g.s, 503); assert.equal(g.j.code, 'gems_off')
  assert.equal((await call('snapshot', { method: 'POST', token: TOKEN, body: SAMPLE })).s, 503)
  assert.equal((await call('ai-scores', { token: TOKEN })).s, 503)
  await stop(); await up()   // 뒤 테스트를 위해 원래대로
})

test('HTTP: 압축 블록을 올리고 scan-days·scan-log로 날짜별로 다시 읽는다(링콩 v4.8.1 계약)', async () => {
  const post = await call('snapshot', {
    method: 'POST', token: TOKEN, body: {
      source: { gems: 'GEMS', pc_time: '2026-12-15T15:36:00+09:00' },
      sections: {
        searchers: { list: [{ no: 6, name: '6호 뉴스' }], closing_scan: pack(CLOSE) },
        search_history: { rows: [{ at: '2026-12-14T15:40:00+09:00', searcher: '256' }], session: pack(SESSION) },
        system: { system: { live_scan: LIVE, funnel: FUNNEL } },
      },
    },
  })
  assert.equal(post.s, 200)
  assert.deepEqual(post.j.blocks.map((b) => `${b.block}:${b.ok}`).sort(), ['search_history.session:true', 'searchers.closing_scan:true'])
  assert.deepEqual(post.j.scan_days, ['2026-12-15', '2026-12-12'])
  assert.deepEqual(post.j.warnings, [])
  assert.ok(!post.text.includes('base64'))   // 압축 원문을 되돌려 주지 않는다
  // 날짜 목록: 최신 날짜부터, 집 PC 사설 게이트웨이와 같은 이름
  const days = await call('scan-days', { token: TOKEN })
  assert.equal(days.s, 200)
  assert.deepEqual(days.j.days, ['2026-12-15', '2026-12-12'])
  assert.equal(days.j.authority, 'NONE')
  assert.equal(days.j.meta['2026-12-12'].status, '종가 대조 완료')
  assert.equal(days.j.meta['2026-12-12'].groups.close, 2)
  assert.equal((await call('scan-days')).s, 401)
  // 묶음 하나를 쪽으로 나눠 읽는다: total·offset·items·names·overlap·coverage·failed
  const log = await call('scan-log/2026-12-12/close?offset=0&limit=1', { token: TOKEN })
  assert.equal(log.s, 200)
  assert.equal(log.j.day, '2026-12-12'); assert.equal(log.j.group, 'close')
  assert.equal(log.j.total, 2); assert.equal(log.j.limit, 1)
  assert.deepEqual(log.j.items, [CLOSE.close[0]])
  assert.deepEqual(log.j.names, { '005930': '삼성전자' })   // 이 쪽에 실린 종목만
  assert.deepEqual(log.j.overlap, [3, 1, 0, 0, 0])
  assert.equal(log.j.coverage, 2); assert.equal(log.j.failed, 0); assert.equal(log.j.authority, 'NONE')
  // 요약(묶음 생략)
  const sum = await call('scan-log/2026-12-12', { token: TOKEN })
  assert.equal(sum.j.groups.close, 2); assert.equal(sum.j.groups.shortlist, 1)
  assert.equal(sum.j.funnel.status, '종가 대조 완료')
  // 장중 누적·지금 포착
  const hits = await call('scan-log/2026-12-15/hits?limit=2', { token: TOKEN })
  assert.equal(hits.j.total, 2); assert.deepEqual(hits.j.excluded, { '000660': '단독 뉴스 없음' })
  const cur = await call('scan-log/2026-12-15/current', { token: TOKEN })
  assert.equal(cur.j.total, 1); assert.deepEqual(cur.j.items[0], LIVE.rows[0])
  // 모르는 묶음·없는 날짜·잘못된 날짜
  assert.equal((await call('scan-log/2026-12-12/nope', { token: TOKEN })).j.code, 'gems_group_unknown')
  assert.equal((await call('scan-log/1999-01-01/close', { token: TOKEN })).s, 404)
  assert.equal((await call('scan-log/2026-13-01/close', { token: TOKEN })).s, 400)
  // 스냅샷도 같은 블록을 압축 풀린 모양으로 준다(앱은 압축을 몰라도 된다)
  const snap = await call('snapshot', { token: TOKEN })
  assert.equal(snap.j.sections.searchers.closing_scan.close.length, 2)
  assert.equal(snap.j.sections.system.system.live_scan.ttl, 90)
  assert.deepEqual(snap.j.meta.scan_days, ['2026-12-15', '2026-12-12'])
})

test('HTTP: 날짜별 이력은 서버를 다시 띄워도 남고, 저장 파일에 열쇠·압축 원문이 없다', async () => {
  await nap(1600)
  await stop()
  await up()
  const days = await call('scan-days', { token: TOKEN })
  assert.deepEqual(days.j.days, ['2026-12-15', '2026-12-12'])
  const log = await call('scan-log/2026-12-12/close', { token: TOKEN })
  assert.equal(log.j.total, 2)
  assert.deepEqual(log.j.items[1], CLOSE.close[1])
  const file = path.join(home, 'gems-scan-days.json')
  const raw = fs.readFileSync(file, 'utf8')
  assert.ok(!raw.includes(TOKEN))
  assert.ok(!raw.includes('base64'))
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)
})
