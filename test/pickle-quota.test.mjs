// 피클 남은 한도(12-10): 피클 서버의 CreditUsage(세션 조회·usage 이벤트) → 남은 한도 % → 대화방 화면 배지.
// 여기서 보는 것: ①퍼센트 계산이 공식 앱과 같은지(floor·0~100 자름·소진·allowance 없음/0·음수·문자 숫자·bonus는 계산에 넣지 않음)
// ②SSE usage 이벤트(credits·plan)가 실제로 파싱되는지 ③다리가 시작 직후·주기로 부르는 startSession의 credits를 올리고 세션 값은 남기지 않는지
// ④GET /api/setup/pickle·GET /api/rooms/:id people[]·GET /api/peers?v=2가 quota / quotaRemainingPct(·usedPct)를 내보내고, 모르면 null인지
// ⑤서버를 다시 띄워도 저장한 값이 남고, 저장 파일에 토큰·세션 값이 없는지 ⑥ui-chat.html이 배지를 그리고 값이 없으면 숨기는지
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import vm from 'node:vm'
import { spawn } from 'node:child_process'
import { quotaOf, cleanQuota, pctOf } from '../pickle-quota.mjs'
import { SseParser, toPickleEvent } from '../vendor/openpickle/src/events.ts'

const D = path.resolve(import.meta.dirname, '..'), NODE = process.execPath
const nap = (ms) => new Promise((k) => setTimeout(k, ms))
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aigit-pq-'))
const stop = (c) => new Promise((ok) => { if (!c || c.exitCode !== null || c.signalCode) return ok(); c.once('exit', () => ok()); try { c.kill('SIGTERM') } catch { return ok() } setTimeout(() => { try { c.kill('SIGKILL') } catch {} ok() }, 5000) })
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4a10000000049454e44ae426082', 'hex')

// 피클 앱이 보내는 CreditUsage 한 벌(events.ts의 검사기가 요구하는 필드를 모두 채운다)
const CREDIT = { allowance: 200, used: 56, remaining: 144, bonus: 0, exhausted: false, reset_at: '2026-12-11T00:00:00Z', ticket_credits: 0, tickets: 0, tickets_by_kind: {}, ticket_auto_use: true, period: 'day', balance: 144, credit_auto_use: true, auto_use_order: 'credits_first', ticket_order: 'half_first', credit_spending: true }

// ── ① 퍼센트 계산 ──
test('한도 계산: 144/200 → 72%, 값이 없거나 0이어도 NaN을 만들지 않는다', () => {
  const q = quotaOf({ ...CREDIT })
  assert.equal(q.remainingPct, 72)
  assert.deepEqual([q.remaining, q.allowance, q.used, q.exhausted], [144, 200, 56, false])
  assert.equal(q.resetAt, '2026-12-11T00:00:00Z')
  assert.ok(!Number.isNaN(Date.parse(q.updatedAt)))
  // 다 씀: 남은 숫자가 0이면 0%
  assert.equal(quotaOf({ ...CREDIT, used: 200, remaining: 0, exhausted: true }).remainingPct, 0)
  // exhausted가 true면 남은 숫자가 있어도 소진(0%)으로 본다(화면이 강조한다)
  assert.equal(quotaOf({ ...CREDIT, exhausted: true }).remainingPct, 0)
  // allowance가 0이면 나눗셈을 하지 않는다 → 퍼센트 없음(null). 소진이면 0
  assert.equal(quotaOf({ ...CREDIT, allowance: 0, used: 0, remaining: 0, exhausted: false }).remainingPct, null)
  assert.equal(quotaOf({ ...CREDIT, allowance: 0, used: 0, remaining: 0, exhausted: true }).remainingPct, 0)
  // allowance가 없으면(누락) 퍼센트를 지어내지 않는다. 남은 숫자는 그대로 전한다
  const miss = quotaOf({ ...CREDIT, allowance: undefined })
  assert.equal(miss.remainingPct, null); assert.equal(miss.remaining, 144)
  // 음수·이상치는 0 쪽으로 자른다(NaN·Infinity 금지)
  const neg = quotaOf({ ...CREDIT, allowance: -5, used: -3, remaining: -1 })
  assert.equal(neg.allowance, 0); assert.equal(neg.remaining, 0); assert.equal(neg.remainingPct, null)
  assert.ok(!Number.isNaN(neg.remainingPct))
  // 보너스로 allowance보다 많이 남아도 100%를 넘기지 않는다
  assert.equal(quotaOf({ ...CREDIT, remaining: 250 }).remainingPct, 100)
  // 문자열 숫자도 받는다(피클 서버가 문자열로 보내는 경우)
  assert.equal(quotaOf({ allowance: '200', used: '50', remaining: '150' }).remainingPct, 75)
  // remaining이 없으면 allowance - used로 계산한다
  assert.equal(quotaOf({ allowance: 200, used: 50 }).remainingPct, 75)
  // 숫자가 하나도 없거나 객체가 아니면 null(가짜 숫자를 만들지 않는다)
  for (const bad of [null, undefined, {}, 'x', 12, []]) assert.equal(quotaOf(bad), null)
  assert.equal(quotaOf({ allowance: NaN, used: Infinity, remaining: undefined }), null)   // 숫자가 없으면 퍼센트를 만들지 않는다(NaN 금지)
  // usedPct = 100 - remainingPct. 퍼센트를 모르면 usedPct도 null(가짜 숫자 금지)
  assert.equal(q.usedPct, 28)
  assert.equal(quotaOf({ ...CREDIT, allowance: 0, used: 0, remaining: 0, exhausted: false }).usedPct, null)
  assert.equal(quotaOf({ ...CREDIT, exhausted: true }).usedPct, 100)
  // 티켓은 숫자일 때만 담는다(링콩 연동): 숫자·문자열 숫자는 그대로, 숫자가 아니면 null
  const tk = quotaOf({ ...CREDIT, tickets: 3, ticket_credits: 60 })
  assert.deepEqual([tk.tickets, tk.ticketCredits], [3, 60])
  assert.deepEqual([quotaOf({ ...CREDIT, tickets: '2', ticket_credits: 'abc' }).tickets, quotaOf({ ...CREDIT, tickets: '2', ticket_credits: 'abc' }).ticketCredits], [2, null])
  assert.deepEqual([quotaOf({ ...CREDIT, tickets: -1 }).tickets, quotaOf({ ...CREDIT }).ticketCredits], [0, 0], '음수 티켓은 0 쪽으로 자르고, 없으면 0으로 온 값 그대로')
})

test('저장 값 검사: 숫자·참거짓·짧은 때만 남기고, 알 수 없는 필드(토큰 등)는 버린다', () => {
  const q = cleanQuota({ remainingPct: 72.4, remaining: 144, allowance: 200, used: 56, exhausted: false, resetAt: '2026-12-11T00:00:00Z', updatedAt: '2026-12-10T00:00:00.000Z', token: 'tok_secret', login_session_token: 'tok_secret' })
  assert.equal(q.remainingPct, 72)   // 0~100 정수
  assert.equal(q.usedPct, 28)   // usedPct는 받은 값을 믿지 않고 remainingPct에서 다시 센다
  assert.equal(q.updatedAt, '2026-12-10T00:00:00.000Z')
  assert.ok(!JSON.stringify(q).includes('tok_secret'), '토큰·세션 값은 남기지 않는다')
  assert.deepEqual(Object.keys(q).sort(), ['allowance', 'bonus', 'exhausted', 'remaining', 'remainingPct', 'resetAt', 'ticketCredits', 'tickets', 'updatedAt', 'used', 'usedPct'])
  assert.equal(cleanQuota({ remainingPct: 140 }).remainingPct, 100)   // 100을 넘는 값은 자른다
  assert.equal(cleanQuota({ remainingPct: 140 }).usedPct, 0)
  const t2 = cleanQuota({ remaining: 3, tickets: 2, ticket_credits: 40 })
  assert.deepEqual([t2.tickets, t2.ticketCredits, t2.usedPct], [2, 40, null], '티켓은 숫자만, 퍼센트를 모르면 usedPct도 null')
  assert.deepEqual([cleanQuota({ remainingPct: 72.4, usedPct: 5 }).usedPct, cleanQuota({ remainingPct: 72.4 }).usedPct], [28, 28], 'usedPct는 remainingPct에서 다시 센다')
  assert.deepEqual([cleanQuota({ remaining: 3, tickets: 'x' }).tickets, cleanQuota({ remaining: 3, tickets: -2 }).tickets], [null, 0], '숫자가 아닌 티켓은 null, 음수는 0')
  for (const bad of [null, undefined, {}, { token: 'x' }, '7']) assert.equal(cleanQuota(bad), null)
  assert.ok(!Number.isNaN(Date.parse(cleanQuota({ remaining: 3, updatedAt: '언제' }).updatedAt)), '잘못된 시각은 지금으로')
})

// ── ①-2 공식 앱 식(버림) 정렬 · bonus는 퍼센트에 넣지 않는다 ──
test('한도 계산: 공식 앱(profile.rs used_percent)과 같은 버림 식이고, bonus(보너스 한도)는 퍼센트에 넣지 않는다', () => {
  // 공식: floor((allowance - remaining) * 100 / allowance). 반올림하지 않는다
  assert.deepEqual(pctOf(200, 144, false), { usedPct: 28, remainingPct: 72 })
  assert.deepEqual(pctOf(200, 143, false), { usedPct: 28, remainingPct: 72 }, '28.5%는 버려 28%(반올림 29%가 아니다)')
  assert.deepEqual(pctOf(3, 1, false), { usedPct: 66, remainingPct: 34 }, '66.6%는 66%')
  assert.deepEqual(pctOf(7, 1, false), { usedPct: 85, remainingPct: 15 }, '85.7%는 85%')
  assert.deepEqual(pctOf(200, 200, false), { usedPct: 0, remainingPct: 100 })
  assert.deepEqual(pctOf(200, 0, false), { usedPct: 100, remainingPct: 0 })
  // 공식은 used를 0~allowance로 자른다: 보너스로 남은 값이 allowance보다 커도 0%
  assert.deepEqual(pctOf(200, 260, false), { usedPct: 0, remainingPct: 100 })
  assert.deepEqual(pctOf(200, -40, false), { usedPct: 100, remainingPct: 0 })
  // allowance가 0·음수·없음이면 퍼센트를 만들지 않는다(공식도 None)
  for (const a of [0, -5, null]) assert.deepEqual(pctOf(a, 0, false), { usedPct: null, remainingPct: null })
  // exhausted면 남은 숫자가 있어도 100/0
  assert.deepEqual(pctOf(200, 144, true), { usedPct: 100, remainingPct: 0 })
  assert.deepEqual(pctOf(null, null, true), { usedPct: 100, remainingPct: 0 })
  // 남은 퍼센트와 쓴 퍼센트는 항상 100을 이룬다
  for (const [a, r] of [[200, 144], [3, 1], [7, 1], [1000, 1]]) { const p = pctOf(a, r, false); assert.equal(p.usedPct + p.remainingPct, 100) }

  // bonus는 quota에 숫자로만 담고 계산에는 넣지 않는다(공식 from_credits도 allowance·remaining만 쓴다)
  const withBonus = quotaOf({ ...CREDIT, bonus: 500 })
  assert.deepEqual([withBonus.usedPct, withBonus.remainingPct, withBonus.bonus], [28, 72, 500])
  assert.deepEqual([quotaOf({ ...CREDIT, bonus: undefined }).bonus, quotaOf({ ...CREDIT, bonus: '30' }).bonus, quotaOf({ ...CREDIT, bonus: -2 }).bonus], [null, 30, 0])
  // bonus만 와도 퍼센트를 지어내지 않는다(한도 숫자가 없으면 quota 자체를 만들지 않는다)
  assert.equal(quotaOf({ bonus: 20 }), null)
  assert.deepEqual([quotaOf({ remaining: 120, bonus: 20 }).remainingPct, quotaOf({ remaining: 120, bonus: 20 }).bonus], [null, 20], 'allowance가 없으면 보너스로 나누지 않는다')
  // 저장 검사도 bonus를 숫자로만 남기고, 받은 퍼센트를 받은 채로 믿지 않고 공식 식으로 다시 센다
  const c = cleanQuota({ ...quotaOf({ ...CREDIT, remaining: 143 }), usedPct: 99, bonus: 50 })
  assert.deepEqual([c.usedPct, c.remainingPct, c.bonus], [28, 72, 50])
  assert.deepEqual([cleanQuota({ remainingPct: 40 }).usedPct, cleanQuota({ remainingPct: 40, bonus: 'x' }).bonus], [60, null], 'allowance가 없으면 받은 퍼센트에서, bonus는 숫자만')
})

// ── ② SSE usage 이벤트 파싱 ──
test('usage 이벤트: credits·plan 두 꼴 모두 파싱해 같은 한도가 나온다', () => {
  const p = new SseParser()
  const frames = p.push(`event: usage\ndata: ${JSON.stringify({ v: 1, kind: 'credits', ...CREDIT })}\n\n` + `event: usage\ndata: ${JSON.stringify({ v: 1, kind: 'plan', plan: 'free', plan_rank: 0, expires_at: null, credits: { ...CREDIT, used: 100, remaining: 100 } })}\n\n`)
  const evs = frames.map(toPickleEvent).filter(Boolean)
  assert.equal(evs.length, 2)
  assert.equal(evs[0].event, 'usage'); assert.equal(evs[0].data.kind, 'credits')
  assert.equal(quotaOf(evs[0].data).remainingPct, 72)
  assert.equal(evs[1].event, 'usage'); assert.equal(evs[1].data.kind, 'plan')
  assert.equal(quotaOf(evs[1].data.credits).remainingPct, 50)
  // 에너지 이벤트(pct만)는 한도와 상관없다 — 다리는 credits·plan만 본다
  const en = toPickleEvent(new SseParser().push(`event: usage\ndata: ${JSON.stringify({ v: 1, kind: 'energy', pct: 40, state: 'awake' })}\n\n`)[0])
  assert.equal(en.data.kind, 'energy'); assert.equal(en.data.allowance, undefined)
})

// ── ③④⑤ 서버: 다리가 올린 값이 설정 목록·방 people[]에 뜬다 ──
const writeSession = (home, id) => { const f = path.join(home, 'pickle-sessions', id + '.json'); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify({ login_session_token: 'test-' + id }), { mode: 0o600 }) }

test('서버: /api/pickle/quota로 받은 한도를 설정 목록·방 people[]에 내보내고, 모르면 null이며, 다시 띄워도 남는다', { timeout: 120000 }, async () => {
  const H = tmp(), PORT = 48970, bin = path.join(H, 'bin')
  fs.mkdirSync(bin)
  fs.writeFileSync(path.join(bin, 'python3'), `#!/bin/sh\ncat >/dev/null; echo '[{"sessionId":"crew1","name":"크루 - 집","status":"idle"}]'\n`, { mode: 0o755 })
  const env = { ...process.env, PATH: bin + ':' + process.env.PATH, AGENTTALK_HOME: H, AGENTTALK_NO_OFFICE: '1', AGENTTALK_NO_AUTOUPDATE: '1', AGENTTALK_LOCAL_PEERS: 'python', AGENTTALK_PORT: String(PORT) }
  let sv = spawn(NODE, [path.join(D, 'server.mjs')], { env, stdio: 'ignore' })
  const up = async () => { for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${PORT}/api/hello`); return true } catch { await nap(100) } } return false }
  try {
    assert.equal(await up(), true)
    const own = fs.readFileSync(path.join(H, 'owner.token'), 'utf8').trim()
    const call = async (m, p, b, key = own) => { const x = await fetch(`http://127.0.0.1:${PORT}/api/${p}`, { method: m, headers: key ? { 'x-agenttalk': key } : {}, body: b === undefined ? undefined : JSON.stringify(b) }); return { status: x.status, j: await x.json().catch(() => ({})) } }
    const api = async (m, p, b) => (await call(m, p, b)).j
    const A = await api('POST', 'setup/pickle/add', { name: '금콩', avatar: PNG.toString('base64') })
    const B = await api('POST', 'setup/pickle/add', { name: '태콩' })
    writeSession(H, A.id); writeSession(H, B.id)

    // 1) 한 번도 받지 않은 피클은 null(가짜 0%를 만들지 않는다)
    let list = await api('GET', 'setup/pickle')
    for (const p of list.pickles) assert.deepEqual([p.quota, p.quotaRemainingPct], [null, null])
    assert.ok((await api('GET', 'setup')).pickles.every((p) => p.quota === null && p.quotaRemainingPct === null), '설정 화면 목록도 null')

    // 2) 다리가 올린 값(72%)이 그 피클에만 붙는다
    const q = quotaOf(CREDIT)
    assert.equal(q.remainingPct, 72)
    const got = await call('POST', 'pickle/quota', { id: A.id, quota: q })
    assert.equal(got.status, 200); assert.equal(got.j.quotaRemainingPct, 72)
    list = await api('GET', 'setup/pickle')
    const pa = list.pickles.find((p) => p.id === A.id), pb = list.pickles.find((p) => p.id === B.id)
    assert.equal(pa.quotaRemainingPct, 72)
    assert.deepEqual([pa.quota.remaining, pa.quota.allowance, pa.quota.used, pa.quota.exhausted], [144, 200, 56, false])
    assert.deepEqual([pb.quota, pb.quotaRemainingPct], [null, null])
    // 설정 화면이 쓰는 GET /api/setup 에도 같은 값
    const set = await api('GET', 'setup')
    assert.equal(set.pickles.find((p) => p.id === A.id).quotaRemainingPct, 72)

    // 3) 방 people[]에도 그 피클의 한도가 붙고, 피클이 아닌 참가자는 null
    const room = await api('POST', 'rooms', { kind: 'chat', who: [{ machine: 'pickle', key: 'pickle:' + A.id }, { machine: 'local', key: 'crew1' }] })
    assert.ok(room.id)
    let rv = await api('GET', `rooms/${room.id}`)
    const pk = rv.people.find((p) => p.pickleId === A.id), crew = rv.people.find((p) => p.machine === 'local')
    assert.equal(pk.quotaRemainingPct, 72)
    assert.equal(pk.quota.allowance, 200)
    assert.deepEqual([crew.quota, crew.quotaRemainingPct], [null, null])
    assert.ok(!('token' in pk), '응답에 참가자 열쇠는 넣지 않는다')

    // 4) 소진(0%)도 그대로 전한다
    assert.equal((await call('POST', 'pickle/quota', { id: A.id, quota: quotaOf({ ...CREDIT, used: 200, remaining: 0, exhausted: true }) })).status, 200)
    rv = await api('GET', `rooms/${room.id}`)
    assert.deepEqual([rv.people.find((p) => p.pickleId === A.id).quotaRemainingPct, rv.people.find((p) => p.pickleId === A.id).quota.exhausted], [0, true])

    // 5) 잘못된 값·권한 없는 요청은 받지 않는다(가짜 숫자를 저장하지 않는다)
    assert.equal((await call('POST', 'pickle/quota', { id: A.id, quota: { remainingPct: 'abc' } })).status, 400)
    assert.equal((await call('POST', 'pickle/quota', { id: 'Bad Id!', quota: q })).status, 400)
    assert.equal((await call('POST', 'pickle/quota', { id: A.id, quota: q }, '')).status, 403)

    // 6) 저장 파일에는 숫자만 있고 토큰·세션 값은 없다
    const raw = fs.readFileSync(path.join(H, 'pickle-quota.json'), 'utf8')
    assert.match(raw, /"remainingPct":0/)
    assert.doesNotMatch(raw, /test-|login_session_token|token/)
    assert.equal(fs.statSync(path.join(H, 'pickle-quota.json')).mode & 0o777, 0o600)

    // 7) 서버를 다시 띄워도 마지막 값이 남는다(파일에서 읽는다)
    await stop(sv)
    sv = spawn(NODE, [path.join(D, 'server.mjs')], { env, stdio: 'ignore' })
    assert.equal(await up(), true)
    const again = await api('GET', 'setup/pickle')
    assert.equal(again.pickles.find((p) => p.id === A.id).quotaRemainingPct, 0)

    // 8) 피클을 빼면 그 한도도 지운다
    assert.equal((await call('POST', 'setup/pickle/remove', { id: A.id })).status, 200)
    assert.ok(!fs.readFileSync(path.join(H, 'pickle-quota.json'), 'utf8').includes(`"${A.id}"`))
  } finally { await stop(sv); await nap(200); fs.rmSync(H, { recursive: true, force: true }) }
})

// ── ④-2 링콩 연동: 초대 목록 GET /api/peers?v=2 의 피클 항목에도 같은 한도가 붙는다 ──
test('초대 목록: GET /api/peers?v=2 의 피클 항목에 quotaRemainingPct·quota·usedPct가 붙고, 모르면 null', { timeout: 120000 }, async () => {
  const H = tmp(), PORT = 48968, bin = path.join(H, 'bin')
  fs.mkdirSync(bin)
  fs.writeFileSync(path.join(bin, 'python3'), `#!/bin/sh\ncat >/dev/null; echo '[{"sessionId":"crew1","name":"크루 - 집","status":"idle"}]'\n`, { mode: 0o755 })
  const env = { ...process.env, PATH: bin + ':' + process.env.PATH, AGENTTALK_HOME: H, AGENTTALK_NO_OFFICE: '1', AGENTTALK_NO_AUTOUPDATE: '1', AGENTTALK_LOCAL_PEERS: 'python', AGENTTALK_PORT: String(PORT) }
  const sv = spawn(NODE, [path.join(D, 'server.mjs')], { env, stdio: 'ignore' })
  const up = async () => { for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${PORT}/api/hello`); return true } catch { await nap(100) } } return false }
  try {
    assert.equal(await up(), true)
    const own = fs.readFileSync(path.join(H, 'owner.token'), 'utf8').trim()
    const call = async (m, p, b) => { const x = await fetch(`http://127.0.0.1:${PORT}/api/${p}`, { method: m, headers: { 'x-agenttalk': own }, body: b === undefined ? undefined : JSON.stringify(b) }); return { status: x.status, j: await x.json().catch(() => ({})) } }
    const api = async (m, p, b) => (await call(m, p, b)).j
    const A = await api('POST', 'setup/pickle/add', { name: '금콩' })
    const B = await api('POST', 'setup/pickle/add', { name: '태콩' })
    writeSession(H, A.id); writeSession(H, B.id)
    const q = quotaOf({ ...CREDIT, tickets: 3, ticket_credits: 60 })
    assert.equal((await call('POST', 'pickle/quota', { id: A.id, quota: q })).status, 200)

    const peers = await api('GET', 'peers?v=2')
    const sess = peers.machines.flatMap((m) => m.sessions)
    const pkA = sess.find((s) => s.key === 'pickle:' + A.id), pkB = sess.find((s) => s.key === 'pickle:' + B.id)
    assert.ok(pkA, '초대 목록에 피클 항목이 있다')
    assert.equal(pkA.quotaRemainingPct, 72)
    assert.deepEqual([pkA.quota.remainingPct, pkA.quota.usedPct, pkA.quota.exhausted], [72, 28, false])
    assert.deepEqual([pkA.quota.remaining, pkA.quota.allowance, pkA.quota.used], [144, 200, 56])
    assert.deepEqual([pkA.quota.tickets, pkA.quota.ticketCredits], [3, 60])
    assert.ok('resetAt' in pkA.quota && 'updatedAt' in pkA.quota, '리셋 시각·받은 시각도 함께')
    assert.ok(!('token' in pkA), '초대 목록은 그대로(비밀 값 없음)')
    assert.deepEqual([pkB.quota, pkB.quotaRemainingPct], [null, null], '받은 적 없는 피클은 null(가짜 숫자 없음)')
    const crewSess = sess.find((s) => s.sessionId === 'crew1' || s.key === 'crew1')
    assert.ok(crewSess && crewSess.machine === 'local', '피클이 아닌 세션도 그대로 온다')
    assert.ok(!('quotaRemainingPct' in crewSess), '피클이 아닌 세션에는 한도를 붙이지 않는다')
    // 열쇠 없이는 초대 목록을 주지 않는다(기존 규칙 그대로)
    const noKey = await fetch(`http://127.0.0.1:${PORT}/api/peers?v=2`)
    assert.equal(noKey.status, 403)
  } finally { await stop(sv); await nap(200); fs.rmSync(H, { recursive: true, force: true }) }
})

// ── ③ 다리: 피클 이벤트 줄기의 usage를 받아 서버로 올린다(피클 서버는 가짜) ──
test('다리: usage(credits) 이벤트를 받으면 남은 한도·티켓을 대화방 서버에 올린다', { timeout: 90000 }, async () => {
  const H = tmp(), PORT = 48969, bin = path.join(H, 'bin')
  fs.mkdirSync(bin)
  fs.writeFileSync(path.join(bin, 'python3'), `#!/bin/sh\ncat >/dev/null; echo '[]'\n`, { mode: 0o755 })
  const env = { ...process.env, PATH: bin + ':' + process.env.PATH, AGENTTALK_HOME: H, AGENTTALK_NO_OFFICE: '1', AGENTTALK_NO_AUTOUPDATE: '1', AGENTTALK_LOCAL_PEERS: 'python', AGENTTALK_PORT: String(PORT), PICKLE_FAKE: '1', PICKLE_FAKE_USAGE: JSON.stringify({ ...CREDIT, tickets: 2, ticket_credits: 40 }), PICKLE_FAKE_SESSION_LOG: path.join(H, 'session-calls.log') }
  const sv = spawn(NODE, [path.join(D, 'server.mjs')], { env, stdio: 'ignore' })
  let br = null
  try {
    for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${PORT}/api/hello`); break } catch { await nap(100) } }
    const own = fs.readFileSync(path.join(H, 'owner.token'), 'utf8').trim()
    const api = async (m, p, b) => { const x = await fetch(`http://127.0.0.1:${PORT}/api/${p}`, { method: m, headers: { 'x-agenttalk': own }, body: b === undefined ? undefined : JSON.stringify(b) }); return x.json() }
    const A = await api('POST', 'setup/pickle/add', { name: '금콩' })
    writeSession(H, A.id)
    br = spawn(NODE, [path.join(D, 'pickle-bridge.mjs'), 'run', '--id', A.id], { env, stdio: 'ignore' })
    let p = null
    for (let i = 0; i < 60; i++) { await nap(400); p = (await api('GET', 'setup/pickle')).pickles.find((x) => x.id === A.id); if (p && p.quotaRemainingPct != null) break }
    assert.equal(p?.quotaRemainingPct, 72, '다리가 올린 한도가 설정 목록에 뜬다')
    assert.deepEqual([p.quota.remaining, p.quota.allowance, p.quota.exhausted], [144, 200, false])
    assert.deepEqual([p.quota.remainingPct, p.quota.usedPct], [72, 28], 'usedPct = 100 - remainingPct')
    assert.deepEqual([p.quota.tickets, p.quota.ticketCredits], [2, 40], 'CreditUsage의 tickets / ticket_credits도 함께 올린다')
    const logText = fs.readFileSync(path.join(H, 'pickle-sessions', A.id + '.log'), 'utf8')
    assert.match(logText, /피클 한도 72%/, '다리 로그에 남은 한도가 남는다')
    assert.doesNotMatch(logText, /test-|login_session_token/, '로그에 세션 값을 남기지 않는다')
    // usage 이벤트와 별개로, 다리는 시작할 때 세션을 한 번 열어 credits를 확인한다(통화 자리는 잡지 않는다)
    const sess = fs.readFileSync(path.join(H, 'session-calls.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    assert.equal(sess.length, 1, '시작할 때 세션 조회 1회')
    assert.equal(sess[0].room_demand, 'none')
  } finally { if (br) br.kill('SIGTERM'); await stop(sv); await nap(300); fs.rmSync(H, { recursive: true, force: true }) }
})

// 같은 준비(서버·피클 하나·다리)를 쓰는 시험 도우미: 피클을 하나 만들고, start()로 다리를 띄운다
async function withBridge(PORT, extraEnv, body) {
  const H = tmp(), bin = path.join(H, 'bin'), calls = path.join(H, 'session-calls.log')
  fs.mkdirSync(bin)
  fs.writeFileSync(path.join(bin, 'python3'), `#!/bin/sh\ncat >/dev/null; echo '[]'\n`, { mode: 0o755 })
  const env = { ...process.env, PATH: bin + ':' + process.env.PATH, AGENTTALK_HOME: H, AGENTTALK_NO_OFFICE: '1', AGENTTALK_NO_AUTOUPDATE: '1', AGENTTALK_LOCAL_PEERS: 'python', AGENTTALK_PORT: String(PORT), PICKLE_FAKE: '1', PICKLE_FAKE_SESSION_LOG: calls, ...extraEnv }
  const sv = spawn(NODE, [path.join(D, 'server.mjs')], { env, stdio: 'ignore' })
  let br = null
  try {
    let up = false
    for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${PORT}/api/hello`); up = true; break } catch { await nap(100) } }
    assert.equal(up, true, '대화방 서버가 떴다')
    const own = fs.readFileSync(path.join(H, 'owner.token'), 'utf8').trim()
    const api = async (m, p, b) => { const x = await fetch(`http://127.0.0.1:${PORT}/api/${p}`, { method: m, headers: { 'x-agenttalk': own }, body: b === undefined ? undefined : JSON.stringify(b) }); return x.json() }
    const P = await api('POST', 'setup/pickle/add', { name: '태콩' })
    writeSession(H, P.id)
    const start = () => (br = spawn(NODE, [path.join(D, 'pickle-bridge.mjs'), 'run', '--id', P.id], { env, stdio: 'ignore' }))
    const got = async () => { let p = null; for (let i = 0; i < 60; i++) { await nap(400); p = (await api('GET', 'setup/pickle')).pickles.find((x) => x.id === P.id); if (p && p.quotaRemainingPct != null) break } return p }
    const logText = () => fs.readFileSync(path.join(H, 'pickle-sessions', P.id + '.log'), 'utf8')
    const callList = () => (fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim() : '').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    return await body({ H, env, api, P, start, got, logText, callList, bridge: () => br })
  } finally { if (br) br.kill('SIGTERM'); await stop(sv); await nap(300); fs.rmSync(H, { recursive: true, force: true }) }
}

// ── ③-2 다리: 시작 직후 startSession의 credits로 한도를 올리고, 세션 값(토큰·LiveKit 주소)은 버린다 ──
test('다리: 시작하자마자 startSession({room_demand:none})으로 한도를 올리고(초기 1회), 세션 값은 남기지 않는다', { timeout: 90000 }, async () => {
  const SESSION_CREDIT = { ...CREDIT, used: 100, remaining: 100, tickets: 1, ticket_credits: 20, bonus: 0 }
  await withBridge(48971, { PICKLE_FAKE_SESSION_CREDITS: JSON.stringify(SESSION_CREDIT) }, async ({ H, api, P, start, got, logText, callList }) => {
    start()
    const p = await got()
    assert.equal(p?.quotaRemainingPct, 50, 'usage 이벤트가 없어도 시작 직후 세션 조회로 한도가 올라간다')
    assert.deepEqual([p.quota.allowance, p.quota.remaining, p.quota.usedPct, p.quota.bonus], [200, 100, 50, 0])
    assert.deepEqual([p.quota.tickets, p.quota.ticketCredits], [1, 20])
    const calls = callList()
    assert.equal(calls.length, 1, '다리를 켜면 세션 조회는 한 번')
    assert.equal(calls[0].room_demand, 'none', '통화 자리를 잡지 않는 세션(room_demand: none)으로 부른다')
    const lt = logText()
    assert.match(lt, /피클 한도 50%/)
    assert.doesNotMatch(lt, /sk-session-secret|live\.secret|login_session_token|test-/, '토큰·LiveKit 주소는 로그에 남기지 않는다')
    assert.doesNotMatch(fs.readFileSync(path.join(H, 'pickle-quota.json'), 'utf8'), /sk-session-secret|live\.secret|token/i, '저장 파일에도 없다')
    await nap(1500)
    assert.equal(callList().length, 1, '2분 간격이 돌기 전에는 다시 부르지 않는다')
  })
})

// ── ③-3 다리: 세션 조회가 429로 실패해도 멈추지 않고 다음 주기에 다시 부른다 ──
test('다리: 한도 조회가 429로 실패해도 다리는 살아 있고, 다음 주기에 다시 불러 한도를 올린다', { timeout: 90000 }, async () => {
  await withBridge(48972, { PICKLE_FAKE_SESSION_CREDITS: JSON.stringify({ ...CREDIT }), PICKLE_FAKE_SESSION_FAIL: '1', PICKLE_QUOTA_MS: '1200' }, async ({ start, got, logText, callList, bridge }) => {
    start()
    const p = await got()
    assert.equal(p?.quotaRemainingPct, 72, '실패 뒤 다음 주기에 받은 한도가 올라간다')
    assert.ok(callList().length >= 2, '첫 호출은 실패하고 다시 부른다')
    assert.match(logText(), /한도 조회 실패/, '실패는 로그로만 남긴다')
    assert.equal(bridge().exitCode, null, '다리는 멈추지 않았다')
  })
})

// ── ⑥ 화면: 참여자 목록·피클 설정 목록에 「한도 72%」배지, 소진은 강조, 값이 없으면 숨김 ──
const HTML = fs.readFileSync(path.join(D, 'ui-chat.html'), 'utf8')
const SRC = HTML.match(/<script>([\s\S]*)<\/script>/)[1]
const CSS = HTML.slice(HTML.indexOf('<style>'), HTML.indexOf('</style>'))
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)) }
function matchSel(el, sel) {
  const nots = [...sel.matchAll(/:not\(([^)]*)\)/g)].map((m) => m[1])
  const base = sel.replace(/:not\([^)]*\)/g, '')
  const tag = (base.match(/^[a-zA-Z][a-zA-Z0-9-]*/) || [])[0]
  if (tag && el.tagName !== tag.toUpperCase()) return false
  for (const m of base.matchAll(/\.([A-Za-z0-9_-]+)/g)) if (!el._cls.has(m[1])) return false
  if (base.includes(':checked') && !el.checked) return false
  if (base.includes(':disabled') && !el.disabled) return false
  for (const n of nots) if (matchSel(el, n)) return false
  return true
}
class Style { constructor() { this._p = {} } setProperty(k, v) { this._p[k] = v } removeProperty(k) { delete this._p[k] } }
function makeDom(ids) {
  const REG = []
  class El {
    constructor(tag) {
      this.tagName = String(tag || 'div').toUpperCase(); this.children = []; this.attrs = {}; this.dataset = {}; this._cls = new Set()
      this._text = ''; this.style = new Style(); this.listeners = {}; this.hidden = false; this.parent = null; this.open = false
      this.classList = { add: (...c) => c.forEach((x) => this._cls.add(x)), remove: (...c) => c.forEach((x) => this._cls.delete(x)),
        contains: (c) => this._cls.has(c), toggle: (c) => (this._cls.has(c) ? this._cls.delete(c) : this._cls.add(c)) }
      REG.push(this)
    }
    get className() { return [...this._cls].join(' ') }
    set className(v) { this._cls = new Set(String(v || '').split(/\s+/).filter(Boolean)) }
    get id() { return this.attrs.id || '' }
    set id(v) { this.attrs.id = String(v) }
    get textContent() { return this._text + this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join('') }
    set textContent(v) { this._text = v == null ? '' : String(v); this.children = [] }
    get innerText() { return this.textContent }
    set innerText(v) { this.textContent = v }
    get innerHTML() { return this._html || '' }
    set innerHTML(v) { this._html = String(v); this._text = ''; this.children = [] }
    get childNodes() { return this.children }
    get firstChild() { return this.children[0] }
    get value() { if (this.tagName === 'SELECT') { const o = this.children.find((c) => c && c.tagName === 'OPTION' && c.selected) || this.children.find((c) => c && c.tagName === 'OPTION'); return o ? o.value : '' } return this._val == null ? '' : this._val }
    set value(v) { if (this.tagName === 'SELECT') { this._val = String(v); for (const c of this.children) if (c && c.tagName === 'OPTION') c.selected = c.value === String(v); return } this._val = String(v) }
    get clientHeight() { return 100 } get scrollHeight() { return 100 } get scrollTop() { return 0 }
    get offsetWidth() { return 100 } get offsetHeight() { return 20 }
    append(...n) { for (const x of n) { if (x == null || x === false) continue; if (typeof x === 'string') { this.children.push(x); continue } x.parent = this; this.children.push(x) } return this }
    appendChild(n) { this.append(n); return n }
    prepend(...n) { this.children.unshift(...n); return this }
    replaceChildren(...n) { this.children = []; this._text = ''; return this.append(...n) }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this) }
    replaceWith(n) { const p = this.parent; if (!p) return; p.children = p.children.map((c) => (c === this ? n : c)); if (n) n.parent = p }
    contains(o) { if (o === this) return true; return this.children.some((c) => typeof c !== 'string' && c.contains && c.contains(o)) }
    setAttribute(k, v) { this.attrs[k] = String(v) }
    getAttribute(k) { return this.attrs[k] == null ? null : this.attrs[k] }
    removeAttribute(k) { delete this.attrs[k] }
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f) }
    removeEventListener() {}
    focus() { this.focused = true } select() {} scrollIntoView() {}
    cloneNode() { const e = new El(this.tagName); e._cls = new Set(this._cls); e._text = this._text; e.attrs = { ...this.attrs }; return e }
    showModal() { this.open = true } close() { this.open = false; (this.listeners.close || []).forEach((f) => f()) }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null }
    querySelectorAll(sel) { const out = []; const walk = (n) => { for (const c of n.children) { if (typeof c === 'string') continue; if (matchSel(c, sel)) out.push(c); walk(c) } }; walk(this); return out }
    getBoundingClientRect() { return { top: 0, left: 0, right: 100, bottom: 20, width: 100, height: 20 } }
  }
  const doc = {
    createElement: (t) => new El(t), createTextNode: (t) => ({ textContent: String(t) }),
    getElementById: (id) => { for (let i = REG.length - 1; i >= 0; i--) if (REG[i].id === id) return REG[i]; return null },
    querySelector: (s) => REG.find((e) => matchSel(e, s)) || null,
    querySelectorAll: (s) => REG.filter((e) => matchSel(e, s)),
    head: new El('head'), body: new El('body'), documentElement: new El('html'), hidden: false, title: '', addEventListener() {},
  }
  for (const id of ids) { const e = new El('div'); e.id = id }
  return doc
}
function bootUI(pickles) {
  const calls = []
  const base = {
    'rooms': () => ({ desk: false, profiles: {}, rooms: [] }),
    'peers?v=2': () => ({ machines: [] }),
    'setup/star': () => ({}),
    'setup': () => ({ server: { up: true, autostart: true, dir: '/tmp/aigit', version: '0.6.5' }, pickles, gemini: { keySet: false, model: null, models: [] }, agents: { pickle: { label: '피클', connected: false, running: false, ready: false, need: 'login' } }, tools: {}, node: '22.18.0', platform: 'linux', config: '/tmp/aigit/config.json' }),
    'setup/tailscale': () => ({ installed: false, running: false, serve: null, peers: [] }),
    'setup/web': () => ({ on: false, guests: [], presets: [], maxGuests: 200, funnel: null }),
    'setup/update': () => ({ pinned: true }),
    'auth/status': () => ({ hasPass: false, sessions: 0 }),
  }
  const fetchStub = async (url, opt = {}) => {
    const u = String(url)
    if (u.includes('/assets/')) return { ok: false, status: 404, json: async () => ({}), text: async () => '' }
    const p = u.replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\//, '')
    calls.push({ path: p, method: opt.method || 'GET' })
    const fn = base[p]
    return { ok: true, status: 200, json: async () => (fn ? fn() : {}) }
  }
  const store = new Map()
  const ids = [...HTML.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])
  const document = makeDom(ids)
  const sandbox = {
    document, fetch: fetchStub, console,
    location: { search: '', hash: '', href: 'http://127.0.0.1:48610/', protocol: 'http:', hostname: '127.0.0.1', pathname: '/' },
    navigator: { language: 'ko' }, history: { replaceState() {} },
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    addEventListener() {}, alert() {}, confirm: () => true,
    setTimeout: (fn, ms) => { if (!ms) queueMicrotask(() => { try { fn() } catch {} }); return 0 }, clearTimeout() {},
    setInterval: () => 0, clearInterval() {}, innerWidth: 1280, innerHeight: 800,
    URL, URLSearchParams, crypto: globalThis.crypto, btoa, atob, Event: class { constructor(t) { this.type = t } },
    window: { addEventListener() {} },
  }
  sandbox.globalThis = sandbox
  const ctx = vm.createContext(sandbox)
  vm.runInContext(SRC, ctx, { filename: 'ui-chat.html' })
  const run = (code) => vm.runInContext(code, ctx)
  return { run, calls, document }
}

test('화면: 피클 설정 목록·참여자 목록에 남은 한도 배지가 뜨고, 소진은 붉게 강조하며, 값이 없으면 그리지 않는다', async () => {
  const pickles = [
    { id: 'pa', name: '금콩', avatar: null, connected: true, running: true, installed: true, default: true, quota: quotaOf(CREDIT), quotaRemainingPct: 72 },
    { id: 'pb', name: '태콩', avatar: null, connected: true, running: false, installed: true, default: false, quota: quotaOf({ ...CREDIT, used: 200, remaining: 0, exhausted: true }), quotaRemainingPct: 0 },
    { id: 'pc', name: '귤콩', avatar: null, connected: true, running: false, installed: true, default: false, quota: null, quotaRemainingPct: null },
  ]
  const app = bootUI(pickles)
  await app.run('openSet()')
  await settle()
  const rows = app.run("document.getElementById('set').querySelectorAll('.srow')")
  const text = (n) => rows.find((r) => r.textContent.includes(n))?.textContent || ''
  assert.match(text('금콩'), /한도 72%/, '설정 목록에 남은 한도가 뜬다')
  assert.match(text('태콩'), /한도 소진/, '소진은 「한도 소진」')
  assert.doesNotMatch(text('귤콩'), /한도/, '받은 값이 없으면 배지를 그리지 않는다')
  const qb = app.run("document.getElementById('set').querySelectorAll('.qb')")
  assert.equal(qb.length, 2, '값이 있는 피클에만 배지가 붙는다')
  const out = qb.find((b) => b.textContent === '한도 소진')
  assert.ok(out && out._cls.has('out'), '소진 배지는 강조 클래스(out)를 쓴다')
  assert.match(qb.find((b) => b.textContent === '한도 72%').title, /144 \/ 200/, '마우스를 올리면 남은/전체를 보여 준다')
  assert.match(CSS, /\.qb\.out\{background:var\(--bad\)/, '소진 배지 색 규칙이 있다')
  // 참여자 목록(방 머리의 인원 단추)에도 같은 배지
  const people = [
    { id: '1', name: '금콩', machine: 'pickle', pickleId: 'pa', state: 'joined', quota: quotaOf(CREDIT), quotaRemainingPct: 72 },
    { id: '2', name: '태콩', machine: 'pickle', pickleId: 'pb', state: 'joined', quota: quotaOf({ ...CREDIT, exhausted: true }), quotaRemainingPct: 0 },
    { id: '3', name: '귤콩', machine: 'pickle', pickleId: 'pc', state: 'joined', quota: null, quotaRemainingPct: null },
    { id: '4', name: '크루 - 집', machine: 'local', state: 'joined', quota: null, quotaRemainingPct: null },
  ]
  app.run(`R={id:'r1',kind:'chat',status:'active',people:${JSON.stringify(people)},messages:[],turn:null,typing:[]};whoPop()`)
  await settle()
  const pop = app.run("document.getElementById('pop').textContent")
  assert.match(pop, /한도 72%/, '참여자 목록에 피클 한도가 뜬다')
  assert.match(pop, /한도 소진/)
  assert.equal((pop.match(/한도/g) || []).length, 2, '값이 없는 피클·크루에게는 배지가 없다')
})
