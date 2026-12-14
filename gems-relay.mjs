// GEMS 현황 중계(12-15): 집 PC가 돌리는 GEMS의 현황 JSON을 오라클 서버(1GB)에 잠깐 담아 두고,
// 링콩 앱과 태콩이 「보기만」 하도록 내준다. 판단·검색·주문은 집 PC가 하고, 여기서는 보관·전달만 한다.
//
// 지키는 것
//  ① 열쇠(GEMS_RELAY_TOKEN)가 없으면 중계 전체가 꺼진다 — 설정을 잊었다고 현황이 인터넷에 열리지 않게.
//  ② 메모리 상한: 스냅샷 4MB · 섹션 2MB · AI 점수 256KB. 1GB 오라클에서 DB·크로미움 없이 돌아야 한다.
//  ③ 받은 본문의 뜻을 바꾸지 않는다(모르는 필드를 지어내거나 이름을 바꾸지 않는다). 크기·깊이·위험한 키만 본다.
//  ④ 계좌번호·키·토큰 같은 비밀값은 올리지 않는 것이 약속이다. 중계는 그것을 가려내지 않는다 — 문서가 금지한다.
// 저장: <AGENTTALK_HOME>/gems-snapshot.json · gems-ai-scores.json (0600, 임시 파일 → rename)
import fs from 'node:fs'
import path from 'node:path'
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
  const snapshotFile = path.join(dir, 'gems-snapshot.json'), scoreFile = path.join(dir, 'gems-ai-scores.json')
  const maxSnapshot = Math.max(64 * 1024, Math.min(8 * 1024 * 1024, Number(maxBytes) || MAX_BYTES))
  const maxSection = Math.min(MAX_SECTION_BYTES, maxSnapshot)
  const maxScores = Math.min(MAX_SCORE_BYTES, maxSnapshot)

  let sections = {}            // name → { data, bytes, updatedAt(ms) }
  let source = null
  let updatedAt = 0            // 마지막으로 스냅샷을 받은 때
  let scores = new Map()       // `${participant}|${date}|${symbol}` → entry
  let scoresAt = 0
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
  }

  const on = !!key
  const auth = (headers = {}) => {
    if (!key) return false
    const h = headers || {}
    const bearer = (/^Bearer\s+(\S+)$/i.exec(String(h.authorization || h.Authorization || '').trim()) || [])[1] || ''
    const direct = String(h['x-gems-token'] || h['X-Gems-Token'] || h['x-gems-relay-token'] || '').trim()
    return [bearer, direct].some((t) => !!t && safeEqual(t, key))
  }

  // 스냅샷 올리기: 섹션 단위로 합친다(units만 올리면 그전 system·capital은 남는다)
  function push(body) {
    const { picked, ignored } = splitSections(body)
    const names = Object.keys(picked)
    if (!names.length) throw err('올릴 섹션이 없습니다(모르는 키: ' + (ignored.slice(0, 5).join(', ') || '없음') + ')', 400, 'gems_empty')
    const t = now()
    const next = { ...sections }
    for (const name of names) {
      const value = copySafe(picked[name])
      if (value === undefined) throw err(`${name}: 값이 없습니다`, 400, 'gems_invalid')
      if (depthOver(value)) throw err(`${name}: 구조가 너무 깊습니다`, 413, 'gems_too_deep')
      const merged = plain(value) && plain(sections[name]?.data) ? { ...sections[name].data, ...value } : value
      const b = bytes(merged)
      if (b > maxSection) throw err(`${name}: 섹션이 너무 큽니다(${b}바이트, 상한 ${maxSection})`, 413, 'gems_section_too_large')
      next[name] = { data: merged, bytes: b, updatedAt: t }
    }
    const total = Object.values(next).reduce((n, s) => n + s.bytes, 0)
    if (total > maxSnapshot) throw err(`스냅샷이 너무 큽니다(${total}바이트, 상한 ${maxSnapshot})`, 413, 'gems_too_large')
    sections = next
    source = cleanSource(body) || source
    updatedAt = t
    saveSoon()
    return {
      ok: true, relayVersion: RELAY_VERSION, updatedAt: iso(t), received: names, ignored,
      bytes: total, missing: SECTIONS.filter((n) => !sections[n]),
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
      meta: { sections: sectionMeta(), missing: SECTIONS.filter((n) => !sections[n]) },
      ai_scores: { updatedAt: scoresAt ? iso(scoresAt) : null, count: scores.size, consensus: consensus.slice(0, 50) },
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
      meta: { sections: sectionMeta(), missing: SECTIONS.filter((n) => !sections[n]) },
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
  return { get on() { return on }, auth, load, push, snapshot, section, status, pushScores, getScores, consensus: consensusFor, saveNow, keys: { snapshotFile, scoreFile }, limits: { maxSnapshot, maxSection, maxScores: MAX_SCORE_BYTES, maxEntries: MAX_SCORE_ENTRIES } }
}
