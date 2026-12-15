// GEMS 현황 중계(12-15): 집 PC가 돌리는 GEMS의 현황 JSON을 오라클 서버(1GB)에 잠깐 담아 두고,
// 링콩 앱과 태콩이 「보기만」 하도록 내준다. 판단·검색·주문은 집 PC가 하고, 여기서는 보관·전달만 한다.
//
// 지키는 것
//  ① 열쇠(GEMS_RELAY_TOKEN)가 없으면 중계 전체가 꺼진다 — 설정을 잊었다고 현황이 인터넷에 열리지 않게.
//  ② 메모리 상한: 스냅샷 4MB · 섹션 2MB · AI 점수 256KB. 1GB 오라클에서 DB·크로미움 없이 돌아야 한다.
//  ③ 받은 본문의 뜻을 바꾸지 않는다(모르는 필드를 지어내거나 이름을 바꾸지 않는다). 크기·깊이·위험한 키만 본다.
//  ④ 계좌번호·키·토큰 같은 비밀값은 올리지 않는 것이 약속이다. 중계는 그것을 가려내지 않는다 — 문서가 금지한다.
//  ⑤ 큰 목록(zlib+base64)은 서버가 풀어서 보관하고, 풀지 못한 블록은 그 블록만 「자료 확인 필요」로 표시한다.
//  ⑥ 날짜별 검색 이력은 조회 전용으로 최근 10일·12MB만 보관한다(주문·취소로 이어지는 길을 만들지 않는다).
// 저장: <AGENTTALK_HOME>/gems-snapshot.json · gems-ai-scores.json (0600, 임시 파일 → rename)
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { timingSafeEqual } from 'node:crypto'

export const RELAY_VERSION = 'gems-relay-1'
// 화면(메뉴)과 같은 순서. 운용 현황은 system·units·capital, 계좌·체결은 account·orders·fills·positions를 한 섹션에 담는다.
// 장중 검색(intraday_candidates)은 12-15에 새로 생긴 장중 검색기가 잡은 종목 — 종가 검색(closing_candidates)과 같은 모양.
export const SECTIONS = ['system', 'intraday_candidates', 'closing_candidates', 'search_history', 'journal', 'performance', 'searchers', 'account', 'connections', 'news']
// 집 PC가 섹션을 나누지 않고 낱개로 올릴 때 어느 섹션에 담을지(예: { units: [...] } → system.units)
const ALIASES = { units: 'system', capital: 'system', orders: 'account', fills: 'account', positions: 'account' }
const DANGER = new Set(['__proto__', 'constructor', 'prototype'])
const META_KEYS = new Set(['schema', 'at', 'sentAt', 'pcTime', 'source'])
const MAX_DEPTH = 24

export const MAX_BYTES = 4 * 1024 * 1024
export const MAX_SECTION_BYTES = 2 * 1024 * 1024
export const MAX_SCORE_BYTES = 256 * 1024
const MAX_SCORE_ENTRIES = 2000

export const RELAY_FEATURES = ['searchers.closing_scan', 'search_history.session', 'system.system.live_scan', 'system.system.funnel', 'zlib+base64', 'scan-days', 'scan-log']
// 날짜별 검색 이력 보관 상한(오라클 1GB: 날짜 수와 파일 크기 둘 다 막는다)
export const MAX_SCAN_DAYS = 10
export const MAX_SCAN_DAYS_BYTES = 12 * 1024 * 1024
// 집 PC 사설 게이트웨이(`GET /api/v1/swing/scan-log/<날짜>/<묶음>`)와 같은 묶음 이름·같은 순서
// current=지금 포착, hits=장중 누적, close=종가 스캔, news=6호 단독 뉴스, reviews=개별 의견, shortlist=종가 순위
const iso = (t = Date.now()) => new Date(t).toISOString()
const plain = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const err = (message, status, code) => Object.assign(new Error(message), { c: status, code })
const bytes = (v) => Buffer.byteLength(JSON.stringify(v === undefined ? null : v))
const str = (v, n) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null)
const num = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v === 'string' && v.trim() !== '') { const n = Number(v); return Number.isFinite(n) ? n : null }
  return null
}
const round2 = (n) => Math.round(n * 100) / 100
// 위험한 키(__proto__ 등)는 버리고, 깊이만 본다(받은 값 자체는 그대로 둔다)
const copySafe = (v) => Array.isArray(v) ? v.map(copySafe)
  : plain(v) ? Object.fromEntries(Object.entries(v).filter(([k]) => !DANGER.has(k)).map(([k, x]) => [k, copySafe(x)]))
    : v
function depthOver(v, max = MAX_DEPTH) {
  const stack = [[v, 1]]
  while (stack.length) {
    const [x, d] = stack.pop()
    if (!x || typeof x !== 'object') continue
    if (d > max) return true
    for (const k of Object.keys(x)) if (!DANGER.has(k)) stack.push([x[k], d + 1])
  }
  return false
}
const safeEqual = (a, b) => {
  const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''))
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y)
}
// 오늘(KST) YYYY-MM-DD — 집 PC가 날짜를 안 보내면 3인 합의 점수의 날짜로 쓴다
export const kstDate = (t = Date.now()) => new Date(t + 9 * 3600e3).toISOString().slice(0, 10)
const dateOf = (v, fallback) => {
  const s = typeof v === 'string' ? v.trim() : ''
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s
  if (s && !Number.isNaN(Date.parse(s))) return new Date(Date.parse(s) + 9 * 3600e3).toISOString().slice(0, 10)
  return fallback
}

// ── 큰 목록 압축(zlib+base64)과 새 블록(12-15) ──────────────────────────────
// 집 PC는 큰 목록을 `{ "encoding": "zlib+base64", "bytes": <푼 크기>, "data": "<base64>" }`로 올린다.
// 중계는 Base64 → zlib 해제 → bytes 길이 대조 → UTF-8 JSON 파싱 순서로 풀고, 하나라도 어긋나면
// 그 블록만 「자료 확인 필요」(needs_check)로 표시한다 — 다른 섹션·그전 값은 그대로 둔다.
export const SCAN_GROUPS = ['current', 'hits', 'close', 'news', 'reviews', 'shortlist']
// 새로 지원하는 4개 블록. 섹션을 늘리지 않고 기존 10섹션 안쪽에 담긴다(docs/GEMS_SEARCH_LOG_KO.md).
export const BLOCKS = [
  { path: 'searchers.closing_scan', section: 'searchers', key: 'closing_scan', day: 'day', keys: ['day', 'names', 'close', 'scanned', 'failed', 'coverage', 'overlap', 'shortlist'] },
  { path: 'search_history.session', section: 'search_history', key: 'session', day: 'day', keys: ['day', 'names', 'hits', 'news', 'reviews', 'excluded'] },
  { path: 'system.system.live_scan', section: 'system', key: 'live_scan', nested: 'system', day: 'day', keys: ['day', 'rows', 'ttl', 'authority'] },
  { path: 'system.system.funnel', section: 'system', key: 'funnel', nested: 'system', day: 'closing_day', keys: ['closing_day', 'matched', 'overlap', 'daily_hits', 'recent', 'errors', 'dispatched', 'analysis_limit', 'status', 'updated', 'rejected'] },
]
const PACKED = 'zlib+base64'
const B64 = /^[A-Za-z0-9+/]+={0,2}$/
// 압축 블록인가: encoding·bytes·data 세 필드가 모두 있어야 압축으로 본다(그 밖은 그냥 객체로 보관)
const isPacked = (v) => plain(v) && typeof v.encoding === 'string' && 'bytes' in v && (typeof v.data === 'string' || v.data === null)

// 풀지 못한 블록 자리. data는 남기지 않고(그대로 두면 base64가 메모리·디스크를 두 배로 먹는다) 이유만 남긴다.
const blockSentinel = (v, r) => ({
  encoding: typeof v.encoding === 'string' ? v.encoding.slice(0, 40) : null,
  bytes: num(v.bytes),
  data: null,
  needs_check: true,
  code: r.code || 'gems_block_unverified',
  error: String(r.error || '').slice(0, 240),
})

// 압축 한 덩이 풀기. max = 푼 뒤 허용하는 크기(섹션 상한). 실패는 던지지 않고 이유를 돌려준다.
function unpackBlock(v, max) {
  const enc = String(v.encoding || '').trim().toLowerCase()
  if (enc !== PACKED) return { ok: false, code: 'gems_block_encoding_unknown', error: `모르는 압축 형식입니다: ${String(v.encoding).slice(0, 40) || '(없음)'}` }
  const claim = num(v.bytes)
  if (claim === null || !Number.isInteger(claim) || claim < 0) return { ok: false, code: 'gems_block_size', error: 'bytes(푼 크기)가 없거나 올바르지 않습니다' }
  if (claim > max) return { ok: false, code: 'gems_block_too_large', error: `푼 크기가 상한을 넘습니다(${claim}바이트, 상한 ${max})` }
  const data = typeof v.data === 'string' ? v.data.trim() : ''
  if (!data) return { ok: false, code: 'gems_block_empty', error: 'data가 비었습니다' }
  if (data.length > Math.ceil(max * 4 / 3) + 4096) return { ok: false, code: 'gems_block_too_large', error: `압축 문자열이 상한을 넘습니다(${data.length}자)` }
  if (!B64.test(data) || data.length % 4 !== 0) return { ok: false, code: 'gems_block_base64', error: 'data가 올바른 Base64가 아닙니다' }
  let raw
  try {
    // maxOutputLength: 압축 폭탄이 메모리를 밀어내기 전에 zlib이 먼저 끊는다
    raw = zlib.inflateSync(Buffer.from(data, 'base64'), { maxOutputLength: Math.max(claim, 1) })
  } catch (e) {
    const tooBig = e && (e.code === 'ERR_BUFFER_TOO_LARGE' || /maxOutputLength/i.test(String(e.message || '')))
    return { ok: false, code: tooBig ? 'gems_block_too_large' : 'gems_block_inflate', error: `zlib 해제 실패: ${(e && (e.code || e.message)) || 'unknown'}` }
  }
  if (raw.length !== claim) return { ok: false, code: 'gems_block_size_mismatch', error: `bytes(${claim})와 푼 크기(${raw.length})가 다릅니다` }
  let value
  try { value = JSON.parse(raw.toString('utf8')) } catch { return { ok: false, code: 'gems_block_json', error: '푼 자료가 JSON이 아닙니다' } }
  if (value === undefined || typeof value === 'number' || typeof value === 'string') return { ok: false, code: 'gems_block_json', error: '푼 자료가 목록·객체가 아닙니다' }
  if (depthOver(value)) return { ok: false, code: 'gems_block_too_deep', error: `푼 자료의 깊이가 ${MAX_DEPTH}단계를 넘습니다` }
  return { ok: true, value: copySafe(value), bytes: claim }
}

// 섹션 안 어디에 있든 압축 블록은 풀어서 보관한다(집 PC가 담는 자리: searchers.closing_scan·search_history.session 등)
function unpackDeep(root, max) {
  const blocks = []
  const walk = (v, trail) => {
    if (Array.isArray(v)) return v.map((x) => walk(x, trail))
    if (!plain(v)) return v
    if (isPacked(v)) {
      const r = unpackBlock(v, max)
      const block = trail.join('.')
      if (r.ok) { blocks.push({ block, packed: true, ok: true, bytes: r.bytes }); return r.value }
      blocks.push({ block, packed: true, ok: false, code: r.code, error: r.error })
      return blockSentinel(v, r)
    }
    const out = {}
    for (const [k, x] of Object.entries(v)) if (!DANGER.has(k)) out[k] = walk(x, [...trail, k])
    return out
  }
  return { value: walk(root, []), blocks }
}

// 저장된 섹션에서 새 블록을 꺼낸다(경로: system.system.live_scan처럼 한 단계 들어가는 것도 있다)
export function blockOf(sections, b) {
  let v = sections && sections[b.section] ? sections[b.section].data : null
  if (b.nested) v = plain(v) ? v[b.nested] : null
  v = plain(v) ? v[b.key] : null
  return plain(v) ? v : null
}

// 모양이 어긋나면 알리기만 한다(값은 바꾸지 않는다). 앱이 「자료 확인 필요」를 그릴 수 있게.
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/
const dayStr = (v) => {
  if (typeof v !== 'string' || !DAY_RE.test(v)) return null
  const t = Date.parse(v + 'T00:00:00+09:00')   // 2026-13-01·2026-02-30 같은 날짜는 여기서 걸러진다
  return Number.isNaN(t) || new Date(t + 9 * 3600e3).toISOString().slice(0, 10) !== v ? null : v
}
const rowsBad = (rows, n) => Array.isArray(rows) && rows.slice(0, 200).some((r) => !Array.isArray(r) || r.length !== n || typeof r[0] !== 'string')
export function blockWarnings(sections = {}) {
  const out = []
  const warn = (block, code, detail) => { if (out.length < 24) out.push({ block, code, detail }) }
  for (const b of BLOCKS) {
    const v = blockOf(sections, b)
    if (!v) continue
    if (v.needs_check) { warn(b.path, v.code || 'gems_block_unverified', '자료 확인 필요(압축 블록을 풀지 못했습니다)'); continue }
    if (b.day && !dayStr(v[b.day])) warn(b.path, 'gems_block_day_invalid', `${b.day} 값이 거래일(YYYY-MM-DD)이 아닙니다: ${String(v[b.day]).slice(0, 24)}`)
    const missing = b.keys.filter((k) => !(k in v))
    if (missing.length) warn(b.path, 'gems_block_keys_missing', `빠진 칸: ${missing.join(', ')}`)
    if (v.authority !== undefined && v.authority !== 'NONE') warn(b.path, 'gems_block_authority', `authority가 읽기 전용이 아닙니다: ${String(v.authority).slice(0, 24)}`)
    if (v.overlap !== undefined && !(Array.isArray(v.overlap) && v.overlap.length >= 5 && v.overlap.every((x) => typeof x === 'number' && Number.isFinite(x)))) warn(b.path, 'gems_block_overlap', 'overlap이 5개 이상의 숫자 배열이 아닙니다')
    if (v.ttl !== undefined && num(v.ttl) === null) warn(b.path, 'gems_block_ttl', `ttl이 숫자가 아닙니다: ${String(v.ttl).slice(0, 24)}`)
    if (rowsBad(v.close, 7)) warn(b.path, 'gems_block_close_row', 'close 행은 [코드, 종가, 거래량, 대금, 비트, 관측 시각, 이유] 7칸입니다')
    if (rowsBad(v.hits, 10)) warn(b.path, 'gems_block_hits_row', 'hits 행은 10칸입니다')
    if (rowsBad(v.rows, 7)) warn(b.path, 'gems_block_live_row', 'live_scan.rows 행은 [코드, 거래소, 체결 시각, 가격, 대금, 비트, 관측 시각] 7칸입니다')
  }
  // 후보 목록은 유효 후보만: 검색 전체 행이 후보에 섞이면 알린다(버리지는 않는다 — 판단은 앱·사람 몫)
  for (const name of ['intraday_candidates', 'closing_candidates']) {
    const list = sections[name] && sections[name].data ? sections[name].data.candidates : null
    if (!Array.isArray(list)) continue
    const bad = list.filter((x) => !plain(x) || !str(x.symbol ?? x.code, 40)).length
    if (bad) warn(name, 'gems_candidates_mixed', `후보가 아닌 행 ${bad}개 — 전체 검색 결과는 searchers.closing_scan·search_history로 보냅니다`)
  }
  return out
}

// ── 스냅샷 본문 → 섹션 묶음 ───────────────────────────────────────────────
// 두 모양을 모두 받는다: ①{ sections: { system: {…}, account: {…} } } ②{ system: {…}, units: […], capital: {…} }
function splitSections(body) {
  if (!plain(body)) throw err('스냅샷은 JSON 객체여야 합니다', 400, 'gems_invalid')
  const picked = {}, ignored = []
  if (plain(body.sections)) {
    for (const [name, value] of Object.entries(body.sections)) {
      if (!SECTIONS.includes(name)) throw err(`모르는 섹션입니다: ${name}`, 400, 'gems_section_unknown')
      picked[name] = value
    }
    return { picked, ignored }
  }
  for (const [key, value] of Object.entries(body)) {
    if (META_KEYS.has(key) || DANGER.has(key)) continue
    const target = SECTIONS.includes(key) ? key : ALIASES[key]
    if (!target) { ignored.push(key); continue }
    // 섹션 이름 그대로면 통째로, 낱개 키(units·orders…)면 그 섹션 안에 담아 합친다
    picked[target] = SECTIONS.includes(key) ? value
      : plain(picked[target]) ? { ...picked[target], [key]: value } : { [key]: value }
  }
  return { picked, ignored }
}

// 섹션 합치기: 섹션 안의 객체는 한 단계 합친다(units만 올려도 system·capital은 남는다).
// system.system은 live_scan·funnel이 서로를 지우지 않게, 그 둘은 다시 안쪽 한 단계를 더 합친다
// (집 PC가 funnel 한 칸만 올려도 나머지 칸과 모르는 하위 필드가 남게).
function mergeSection(name, old, value) {
  if (!plain(old) || !plain(value)) return value
  const out = { ...old, ...value }
  if (name === 'system' && plain(old.system) && plain(value.system)) {
    const sys = { ...old.system, ...value.system }
    for (const k of ['live_scan', 'funnel']) if (plain(old.system[k]) && plain(value.system[k])) sys[k] = { ...old.system[k], ...value.system[k] }
    out.system = sys
  }
  return out
}

function cleanSource(body) {
  const src = plain(body.source) ? body.source : plain(body.meta) ? body.meta : null
  if (!src) return null
  const out = {}
  for (const [k, v] of Object.entries(src)) {
    if (DANGER.has(k) || Object.keys(out).length >= 16) continue
    if (typeof v === 'string') out[k] = v.slice(0, 120)
    else if (typeof v === 'number' && Number.isFinite(v)) out[k] = v
    else if (typeof v === 'boolean') out[k] = v
  }
  return Object.keys(out).length ? out : null
}

// ── 3인 합의 점수 정리 ────────────────────────────────────────────────────
// 참가자마다 종목·날짜 하나에 한 줄. 같은 참가자가 다시 올리면 덮어쓴다(합의 점수는 최신 한 표).
function scoreEntries(body) {
  const list = []
  if (Array.isArray(body.scores)) {
    for (const e of body.scores) if (plain(e)) list.push(e)
  } else if (plain(body.scores)) {
    for (const [symbol, v] of Object.entries(body.scores)) list.push(plain(v) ? { symbol, ...v } : { symbol, score: v })
  } else if (body.symbol || body.code || body.name) {
    list.push(body)
  }
  const out = []
  for (const e of list) {
    if (!plain(e)) continue
    const symbol = str(e.symbol ?? e.code ?? e.ticker ?? e.stock ?? e.name, 40)
    const score = num(e.score ?? e.total ?? e.value)
    if (!symbol || score === null) continue
    const conf = num(e.confidence ?? e.conf)
    const basisRaw = e.basis ?? e.reason ?? e.note ?? e.rationale
    const basis = Array.isArray(basisRaw)
      ? basisRaw.filter((x) => typeof x === 'string' && x.trim()).slice(0, 10).map((x) => x.trim().slice(0, 200))
      : str(basisRaw, 600)
    out.push({
      symbol,
      score: Math.max(-100000, Math.min(100000, round2(score))),
      verdict: str(e.verdict ?? e.grade ?? e.decision ?? e.action, 24),
      confidence: conf === null ? null : round2(conf > 1 ? conf / 100 : conf),
      basis: basis && basis.length ? basis : null,
      at: typeof e.at === 'string' && !Number.isNaN(Date.parse(e.at)) ? iso(Date.parse(e.at)) : iso(),
    })
  }
  return out
}

// ── 중계 본체 ────────────────────────────────────────────────────────────
export function createGemsRelay({ home, token, now = () => Date.now(), maxBytes = MAX_BYTES } = {}) {
  const key = String(token || '').trim()
  const dir = home || '.'
  const snapshotFile = path.join(dir, 'gems-snapshot.json'), scoreFile = path.join(dir, 'gems-ai-scores.json'), daysFile = path.join(dir, 'gems-scan-days.json')
  const maxSnapshot = Math.max(64 * 1024, Math.min(8 * 1024 * 1024, Number(maxBytes) || MAX_BYTES))
  const maxSection = Math.min(MAX_SECTION_BYTES, maxSnapshot)
  const maxScores = Math.min(MAX_SCORE_BYTES, maxSnapshot)

  let sections = {}            // name → { data, bytes, updatedAt(ms) }
  let source = null
  let updatedAt = 0            // 마지막으로 스냅샷을 받은 때
  let scores = new Map()       // `${participant}|${date}|${symbol}` → entry
  let scoresAt = 0
  let days = new Map()         // 'YYYY-MM-DD' → { day, groups, names, excluded, checks, … } 날짜별 검색 이력(조회 전용)
  let dayBytes = new Map()     // 'YYYY-MM-DD' → 보관 크기(매번 JSON.stringify하지 않게)
  let daysDirty = false
  let timer = null

  const state = () => ({
    version: RELAY_VERSION,
    updatedAt: updatedAt ? iso(updatedAt) : null,
    source,
    sections: Object.fromEntries(Object.entries(sections).map(([k, v]) => [k, { ...v, updatedAt: iso(v.updatedAt) }])),
  })
  const saveNow = () => {
    if (timer) { clearTimeout(timer); timer = null }
    try {
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      fs.writeFileSync(snapshotFile + '.tmp', JSON.stringify(state()), { mode: 0o600 })
      fs.renameSync(snapshotFile + '.tmp', snapshotFile)
    } catch (e) { console.error('GEMS 스냅샷 저장', e.message) }
    try {
      fs.writeFileSync(scoreFile + '.tmp', JSON.stringify({ version: RELAY_VERSION, updatedAt: scoresAt ? iso(scoresAt) : null, entries: [...scores.values()] }), { mode: 0o600 })
      fs.renameSync(scoreFile + '.tmp', scoreFile)
    } catch (e) { console.error('GEMS 점수 저장', e.message) }
    try {
      if (daysDirty) {
        const list = [...days.values()].sort((a, b) => String(b.day).localeCompare(String(a.day)))
        fs.writeFileSync(daysFile + '.tmp', JSON.stringify({ version: RELAY_VERSION, days: list }), { mode: 0o600 })
        fs.renameSync(daysFile + '.tmp', daysFile)
        daysDirty = false
      }
    } catch (e) { console.error('GEMS 검색 이력 저장', e.message) }
  }
  // 집 PC가 몇 초마다 올려도 디스크를 계속 긁지 않는다(1.2초 뒤 한 번)
  const saveSoon = () => { if (!timer) { timer = setTimeout(() => { timer = null; saveNow() }, 1200); timer.unref?.() } }

  function load() {
    try {
      const raw = fs.readFileSync(snapshotFile, 'utf8')
      const j = JSON.parse(raw)
      if (plain(j) && plain(j.sections)) {
        for (const [name, v] of Object.entries(j.sections)) {
          if (!SECTIONS.includes(name) || !plain(v) || v.data === undefined) continue
          const b = bytes(v.data)
          if (b > maxSection) continue
          const at = typeof v.updatedAt === 'string' && !Number.isNaN(Date.parse(v.updatedAt)) ? Date.parse(v.updatedAt) : now()
          if (depthOver(v.data)) continue
          sections[name] = { data: copySafe(v.data), bytes: b, updatedAt: at }
        }
        source = plain(j.source) ? j.source : null
        updatedAt = typeof j.updatedAt === 'string' && !Number.isNaN(Date.parse(j.updatedAt)) ? Date.parse(j.updatedAt) : 0
      }
    } catch {}
    try {
      const j = JSON.parse(fs.readFileSync(scoreFile, 'utf8'))
      for (const e of Array.isArray(j && j.entries) ? j.entries : []) {
        if (!plain(e) || !e.participant_id || !e.symbol || num(e.score) === null) continue
        const x = cleanEntry(e)
        scores.set(scoreKey(x.participant_id, x.date, x.symbol), x)
      }
      scoresAt = typeof j.updatedAt === 'string' && !Number.isNaN(Date.parse(j.updatedAt)) ? Date.parse(j.updatedAt) : 0
    } catch {}
    try {
      const j = JSON.parse(fs.readFileSync(daysFile, 'utf8'))
      for (const d of Array.isArray(j && j.days) ? j.days : []) {
        if (!plain(d) || !dayStr(d.day)) continue
        days.set(d.day, { ...d, groups: plain(d.groups) ? d.groups : {}, names: plain(d.names) ? d.names : {}, excluded: plain(d.excluded) ? d.excluded : {}, checks: plain(d.checks) ? d.checks : {} })
        dayBytes.set(d.day, bytes(days.get(d.day)))
      }
      trimDays()
    } catch {}
  }

  const on = !!key
  const auth = (headers = {}) => {
    if (!key) return false
    const h = headers || {}
    const bearer = (/^Bearer\s+(\S+)$/i.exec(String(h.authorization || h.Authorization || '').trim()) || [])[1] || ''
    const direct = String(h['x-gems-token'] || h['X-Gems-Token'] || h['x-gems-relay-token'] || '').trim()
    return [bearer, direct].some((t) => !!t && safeEqual(t, key))
  }

  // ── 날짜별 검색 이력(12-15) ────────────────────────────────────────────────
  // 집 PC가 올린 블록에서 그날 자료만 뽑아 날짜마다 한 벌 보관한다(과거 기록은 늘 조회 전용).
  // 오라클 1GB를 지키려고 날짜 수·합계 크기를 막고, 오래된 날짜부터 버린다.
  const compactObj = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined))
  const arrOf = (v) => (Array.isArray(v) ? v : undefined)
  // 깊이 상관없이 키 순서를 맞춰 비교한다(같은 내용이면 파일을 다시 쓰지 않는다)
  const canon = (v) => JSON.stringify(v, function (k, x) { return plain(x) ? Object.fromEntries(Object.keys(x).sort().map((n) => [n, x[n]])) : x })

  function trimDays() {
    const keys = [...days.keys()].sort().reverse()
    let total = 0, dropped = false
    for (const [i, k] of keys.entries()) {
      const b = dayBytes.get(k) ?? bytes(days.get(k))
      if (i >= MAX_SCAN_DAYS || total + b > MAX_SCAN_DAYS_BYTES) { days.delete(k); dayBytes.delete(k); dropped = true } else total += b
    }
    return dropped
  }

  function archiveDays() {
    const closing = blockOf(sections, BLOCKS[0])
    const session = blockOf(sections, BLOCKS[1])
    const live = blockOf(sections, BLOCKS[2])
    const funnel = blockOf(sections, BLOCKS[3])
    let changed = false
    const apply = (day, patch) => {
      const d = dayStr(day)
      if (!d) return   // 날짜를 모르면 날짜별 이력에 넣지 않는다(지어내지 않는다)
      const before = days.get(d) || { day: d, groups: {}, names: {}, excluded: {}, checks: {}, updatedAt: null }
      const next = { ...before }
      next.groups = { ...before.groups, ...compactObj(patch.groups || {}) }
      next.names = { ...before.names, ...(plain(patch.names) ? patch.names : {}) }
      next.excluded = { ...before.excluded, ...(plain(patch.excluded) ? patch.excluded : {}) }
      next.checks = { ...before.checks }
      for (const [k, v] of Object.entries(patch.checks || {})) { if (v === null) delete next.checks[k]; else if (v) next.checks[k] = v }
      for (const k of ['scanned', 'failed', 'coverage', 'overlap', 'authority', 'funnel', 'live']) if (patch[k] !== undefined) next[k] = patch[k]
      if (before.updatedAt && canon(before) === canon({ ...next, updatedAt: before.updatedAt })) return
      const rec = { ...next, updatedAt: iso(now()) }
      days.set(d, rec)
      dayBytes.set(d, bytes(rec))
      daysDirty = true; changed = true
    }
    if (closing) apply(closing.day, {
      groups: compactObj({ close: arrOf(closing.close), shortlist: arrOf(closing.shortlist) }),
      names: closing.names, scanned: closing.scanned, failed: closing.failed,
      coverage: closing.coverage, overlap: closing.overlap, authority: closing.authority,
      checks: { close: closing.needs_check ? { block: 'searchers.closing_scan', code: closing.code || 'gems_block_unverified', error: closing.error || null } : null },
    })
    if (session) apply(session.day, {
      groups: compactObj({ hits: arrOf(session.hits), news: arrOf(session.news), reviews: arrOf(session.reviews) }),
      names: session.names, excluded: session.excluded,
      checks: { session: session.needs_check ? { block: 'search_history.session', code: session.code || 'gems_block_unverified', error: session.error || null } : null },
    })
    if (live) apply(live.day, {
      groups: compactObj({ current: arrOf(live.rows) }),
      live: compactObj({ ttl: live.ttl === undefined ? undefined : num(live.ttl), authority: live.authority === undefined ? undefined : live.authority }),
      checks: { live: live.needs_check ? { block: 'system.system.live_scan', code: live.code || 'gems_block_unverified', error: live.error || null } : null },
    })
    if (funnel && dayStr(funnel.closing_day)) apply(funnel.closing_day, {
      funnel,
      checks: { funnel: funnel.needs_check ? { block: 'system.system.funnel', code: funnel.code || 'gems_block_unverified', error: funnel.error || null } : null },
    })
    if (trimDays()) { daysDirty = true; changed = true }
    return changed
  }

  // 날짜 하나의 요약 — 어느 묶음이 몇 행인가, 그리고 「자료 확인 필요」가 있는가
  function scanSummary(day) {
    const d = days.get(day)
    if (!d) return null
    const n = (k) => (Array.isArray(d.groups?.[k]) ? d.groups[k].length : 0)
    return {
      day, updatedAt: d.updatedAt || null,
      groups: { current: n('current'), hits: n('hits'), close: n('close'), news: n('news'), reviews: n('reviews'), shortlist: n('shortlist') },
      names: Object.keys(d.names || {}).length,
      scanned: d.scanned ?? null, failed: d.failed ?? null, coverage: d.coverage ?? null,
      overlap: d.overlap ?? null, authority: d.authority ?? 'NONE',
      status: plain(d.funnel) ? d.funnel.status ?? null : null,
      checks: Object.keys(d.checks || {}),
    }
  }
  function scanDays() {
    const keys = [...days.keys()].sort().reverse()
    return {
      ok: true, relayVersion: RELAY_VERSION, authority: 'NONE',
      days: keys, updatedAt: keys.length ? days.get(keys[0]).updatedAt || null : null,
      meta: Object.fromEntries(keys.map((k) => [k, scanSummary(k)])),
    }
  }
  // 날짜 하나의 검색 이력: 묶음 하나를 offset·limit로 나눠 준다(집 PC 사설 게이트웨이와 같은 모양)
  function scanLog(day, group = '', query = {}) {
    const d = dayStr(day)
    if (!d) throw err(`날짜가 올바르지 않습니다: ${String(day).slice(0, 24) || '(없음)'}`, 400, 'gems_day_invalid')
    const rec = days.get(d)
    if (!rec) throw err(`보관하지 않은 날짜입니다: ${d}`, 404, 'gems_day_unknown')
    if (!group) return { ok: true, relayVersion: RELAY_VERSION, ...scanSummary(d), checks: rec.checks || {}, funnel: plain(rec.funnel) ? rec.funnel : null }
    if (!SCAN_GROUPS.includes(group)) throw err(`모르는 묶음입니다: ${group}(current·hits·close·news·reviews·shortlist)`, 404, 'gems_group_unknown')
    const all = Array.isArray(rec.groups?.[group]) ? rec.groups[group] : []
    const offset = Math.max(0, Math.trunc(num(query.offset) ?? 0)) || 0
    const limit = Math.max(1, Math.min(250, Math.trunc(num(query.limit) ?? 100) || 100))
    const items = all.slice(offset, offset + limit)
    const ids = items.map((x) => (Array.isArray(x) ? str(x[0], 40) : plain(x) ? str(x.symbol ?? x.code, 40) : null)).filter(Boolean)
    const pick = (m) => Object.fromEntries(ids.filter((k) => plain(m) && m[k] != null).map((k) => [k, m[k]]))
    const checkKey = group === 'close' || group === 'shortlist' ? 'close' : group === 'current' ? 'live' : 'session'
    return {
      ok: true, relayVersion: RELAY_VERSION, day: d, group, authority: 'NONE',
      total: all.length, offset, limit, items,
      names: pick(rec.names), excluded: pick(rec.excluded),
      overlap: rec.overlap ?? null, coverage: rec.coverage ?? null, failed: rec.failed ?? null,
      updatedAt: rec.updatedAt || null,
      check: plain(rec.checks) ? rec.checks[checkKey] ?? null : null,
    }
  }

  // 스냅샷 올리기: 섹션 단위로 합친다(units만 올리면 그전 system·capital은 남는다)
  function push(body) {
    const { picked, ignored } = splitSections(body)
    const names = Object.keys(picked)
    if (!names.length) throw err('올릴 섹션이 없습니다(모르는 키: ' + (ignored.slice(0, 5).join(', ') || '없음') + ')', 400, 'gems_empty')
    const t = now()
    const next = { ...sections }
    const blocks = []
    for (const name of names) {
      const raw = copySafe(picked[name])
      if (raw === undefined) throw err(`${name}: 값이 없습니다`, 400, 'gems_invalid')
      if (depthOver(raw)) throw err(`${name}: 구조가 너무 깊습니다`, 413, 'gems_too_deep')
      // 압축 블록(zlib+base64)은 여기서 풀어서 보관한다 — 앱은 압축을 몰라도 된다
      const unpacked = unpackDeep(raw, maxSection)
      for (const x of unpacked.blocks) blocks.push({ ...x, block: x.block ? `${name}.${x.block}` : name, section: name })
      const value = unpacked.value
      const merged = mergeSection(name, sections[name]?.data, value)
      const b = bytes(merged)
      if (b > maxSection) throw err(`${name}: 섹션이 너무 큽니다(${b}바이트, 상한 ${maxSection})`, 413, 'gems_section_too_large')
      next[name] = { data: merged, bytes: b, updatedAt: t }
    }
    const total = Object.values(next).reduce((n, s) => n + s.bytes, 0)
    if (total > maxSnapshot) throw err(`스냅샷이 너무 큽니다(${total}바이트, 상한 ${maxSnapshot})`, 413, 'gems_too_large')
    sections = next
    source = cleanSource(body) || source
    updatedAt = t
    const archived = archiveDays()   // 날짜별 검색 이력(바뀔 때만 디스크에 쓴다)
    saveSoon()
    return {
      ok: true, relayVersion: RELAY_VERSION, updatedAt: iso(t), received: names, ignored,
      bytes: total, missing: SECTIONS.filter((n) => !sections[n]),
      blocks, warnings: blockWarnings(sections), scan_days: [...days.keys()].sort().reverse().slice(0, 5), archived_days: archived ? true : undefined,
    }
  }

  const sectionMeta = () => Object.fromEntries(Object.entries(sections).map(([n, s]) => [n, { updatedAt: iso(s.updatedAt), bytes: s.bytes }]))
  function snapshot() {
    const consensus = allConsensus()
    return {
      ok: true,
      relayVersion: RELAY_VERSION,
      updatedAt: updatedAt ? iso(updatedAt) : null,
      source,
      sections: Object.fromEntries(Object.entries(sections).map(([n, s]) => [n, s.data])),
      meta: {
        sections: sectionMeta(), missing: SECTIONS.filter((n) => !sections[n]),
        features: RELAY_FEATURES, warnings: blockWarnings(sections),
        scan_days: [...days.keys()].sort().reverse().slice(0, MAX_SCAN_DAYS),
      },
      ai_scores: { updatedAt: scoresAt ? iso(scoresAt) : null, count: scores.size, consensus: consensus.slice(0, 50) },
      authority: 'NONE',
    }
  }
  function section(name) {
    if (!SECTIONS.includes(name)) throw err(`모르는 섹션입니다: ${name}`, 404, 'gems_section_unknown')
    const s = sections[name]
    return {
      ok: true, relayVersion: RELAY_VERSION, section: name,
      updatedAt: s ? iso(s.updatedAt) : null,
      data: s ? s.data : null,
      missing: !s,
    }
  }
  // 현황 요약(섹션 본문 없이) — 앱 설정 화면이 "무엇이 언제 들어왔나"만 볼 때
  function status() {
    return {
      ok: true, relayVersion: RELAY_VERSION, enabled: on,
      updatedAt: updatedAt ? iso(updatedAt) : null, source,
      meta: {
        sections: sectionMeta(), missing: SECTIONS.filter((n) => !sections[n]),
        features: RELAY_FEATURES, warnings: blockWarnings(sections),
        scan_days: [...days.keys()].sort().reverse().slice(0, MAX_SCAN_DAYS),
      },
      ai_scores: { updatedAt: scoresAt ? iso(scoresAt) : null, count: scores.size },
    }
  }

  const scoreKey = (pid, date, symbol) => `${pid}|${date || ''}|${String(symbol).toUpperCase()}`
  const cleanEntry = (e) => ({
    participant_id: str(e.participant_id, 32),
    symbol: str(e.symbol, 40),
    date: dateOf(e.date, kstDate()),
    score: num(e.score),
    verdict: str(e.verdict, 24),
    confidence: num(e.confidence),
    basis: Array.isArray(e.basis) ? e.basis.filter((x) => typeof x === 'string').slice(0, 10) : str(e.basis, 600),
    model: str(e.model, 60),
    at: typeof e.at === 'string' && !Number.isNaN(Date.parse(e.at)) ? iso(Date.parse(e.at)) : iso(),
    receivedAt: typeof e.receivedAt === 'string' && !Number.isNaN(Date.parse(e.receivedAt)) ? iso(Date.parse(e.receivedAt)) : iso(),
  })

  // 참가자(GPT·Gemini·태콩…)가 3인 합의 점수를 올린다
  function pushScores(body) {
    if (!plain(body)) throw err('점수는 JSON 객체여야 합니다', 400, 'gems_invalid')
    const pid = str(body.participant_id ?? body.participant ?? body.from ?? body.member, 32)
    if (!pid) throw err('participant_id가 필요합니다(예: taekong·gpt·gemini)', 400, 'gems_participant_required')
    const date = dateOf(body.date ?? body.trade_date, kstDate(now()))
    const entries = scoreEntries(body, date)
    if (!entries.length) throw err('점수가 없습니다(scores: [{ symbol, score }])', 400, 'gems_scores_empty')
    const t = now(), receivedAt = iso(t)
    const saved = []
    for (const e of entries) {
      const entry = {
        participant_id: pid, symbol: e.symbol, date,
        score: e.score, verdict: e.verdict, confidence: e.confidence, basis: e.basis,
        model: str(body.model ?? e.model, 60), at: e.at, receivedAt,
      }
      scores.set(scoreKey(pid, date, e.symbol), entry)
      saved.push(entry)
    }
    // 오래된 것부터 잘라 상한을 지킨다(1GB 오라클 보호)
    if (scores.size > MAX_SCORE_ENTRIES) {
      const old = [...scores.entries()].sort((a, b) => Date.parse(a[1].receivedAt) - Date.parse(b[1].receivedAt))
      for (const [k] of old.slice(0, scores.size - MAX_SCORE_ENTRIES)) scores.delete(k)
    }
    scoresAt = t
    saveNow()
    return { ok: true, relayVersion: RELAY_VERSION, updatedAt: iso(t), participant_id: pid, date, saved: saved.length, count: scores.size, consensus: consensusFor({ symbol: saved[0]?.symbol, date }) }
  }

  function consensusFor({ symbol = '', date = '' } = {}) {
    const groups = new Map()
    for (const e of scores.values()) {
      if (symbol && String(e.symbol).toUpperCase() !== String(symbol).toUpperCase()) continue
      if (date && e.date !== date) continue
      const k = `${e.date}|${String(e.symbol).toUpperCase()}`
      const g = groups.get(k) || { symbol: e.symbol, date: e.date, members: [] }
      g.members.push({ participant_id: e.participant_id, score: e.score, verdict: e.verdict, confidence: e.confidence, at: e.at })
      groups.set(k, g)
    }
    return [...groups.values()].map((g) => {
      const vals = g.members.map((m) => m.score)
      return {
        symbol: g.symbol, date: g.date, count: g.members.length,
        avg: round2(vals.reduce((a, b) => a + b, 0) / vals.length),
        min: Math.min(...vals), max: Math.max(...vals),
        members: g.members.sort((a, b) => String(a.participant_id).localeCompare(String(b.participant_id))),
      }
    }).sort((a, b) => (b.date.localeCompare(a.date)) || (b.count - a.count) || (b.avg - a.avg))
  }
  const allConsensus = () => consensusFor({})

  function getScores(query = {}) {
    const pid = str(query.participant_id || query.participant, 32)
    const symbol = str(query.symbol, 40)
    const date = str(query.date, 10)
    const since = typeof query.since === 'string' && query.since.trim() ? (Number.isNaN(Date.parse(query.since)) ? num(query.since) : Date.parse(query.since)) : null
    const limit = Math.max(1, Math.min(500, num(query.limit) || 200))
    let list = [...scores.values()].filter((e) =>
      (!pid || e.participant_id === pid) && (!symbol || String(e.symbol).toUpperCase() === symbol.toUpperCase()) && (!date || e.date === date) &&
      (since === null || Date.parse(e.receivedAt) >= since))
    list.sort((a, b) => Date.parse(b.receivedAt) - Date.parse(a.receivedAt))
    if (query.latest === '1' || query.latest === 'true') {
      const seen = new Set()
      list = list.filter((e) => { const k = `${e.participant_id}|${String(e.symbol).toUpperCase()}`; if (seen.has(k)) return false; seen.add(k); return true })
    }
    return {
      ok: true, relayVersion: RELAY_VERSION, updatedAt: scoresAt ? iso(scoresAt) : null,
      count: list.length, entries: list.slice(0, limit),
      consensus: (query.consensus === '0' || query.consensus === 'false') ? [] : consensusFor({ symbol, date }).slice(0, limit),
    }
  }

  load()
  if (archiveDays()) saveSoon()   // 저장된 섹션에서도 날짜별 이력을 다시 맞춘다(이력 파일이 없거나 오래됐을 때)
  return {
    get on() { return on }, auth, load, push, snapshot, section, status, pushScores, getScores, consensus: consensusFor, saveNow,
    scanDays, scanLog, archiveDays,
    keys: { snapshotFile, scoreFile, daysFile },
    limits: { maxSnapshot, maxSection, maxScores: MAX_SCORE_BYTES, maxEntries: MAX_SCORE_ENTRIES, maxScanDays: MAX_SCAN_DAYS, maxScanDayBytes: MAX_SCAN_DAYS_BYTES, maxScanLimit: 250 },
  }
}
