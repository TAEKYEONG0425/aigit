// 피클 여러 개 직접 연결(2026-12-09): 설정 맨 위 「에이전트」에서 피클 계정마다 하나씩 붙인다.
// 계정(피클 ID)마다 세션·PID·로그 파일을 따로 두고, pickle-bridge.mjs도 ID마다 하나씩 돈다.
// 기존 단일 연결(~/.agenttalk/pickle-session.json)은 기본 ID 'pickle'로 그대로 인식한다(이미 연결된 피클이 끊기지 않게).
//   ~/.agenttalk/pickles.json                 연결 목록 [{id, name, avatar, named, customAvatar, at}]
//   ~/.agenttalk/pickle-session.json          기본 피클 세션(옛 파일, 그대로)
//   ~/.agenttalk/pickle-sessions/<id>.json    추가한 피클의 세션
//   ~/.agenttalk/pickle-sessions/<id>.pid     그 피클 다리의 PID
//   ~/.agenttalk/pickle-sessions/<id>.log     그 피클 다리의 로그
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'

export const DEFAULT_ID = 'pickle'
export const HOME = process.env.AGENTTALK_HOME || path.join(os.homedir(), '.agenttalk')
export const MAX_PICKLES = 50          // 한 방 정원(12명)보다 넉넉히. 화면에서는 「사실상 무제한」
export const ID_RE = /^[a-z0-9][a-z0-9_-]{2,31}$/
export const validId = (id) => ID_RE.test(String(id || ''))

// 피클 ID 하나의 파일 자리. 기본 ID는 옛 파일 이름을 그대로 쓴다(하위 호환)
export function paths(home = HOME, id = DEFAULT_ID) {
  const d = id === DEFAULT_ID
  return {
    session: d ? path.join(home, 'pickle-session.json') : path.join(home, 'pickle-sessions', id + '.json'),
    pid: d ? path.join(home, 'pickle-bridge.pid') : path.join(home, 'pickle-sessions', id + '.pid'),
    log: d ? path.join(home, 'pickle-bridge.log') : path.join(home, 'pickle-sessions', id + '.log'),
  }
}
export const sessionPath = (home, id) => paths(home, id).session
export const connected = (home = HOME, id = DEFAULT_ID) => fs.existsSync(paths(home, id).session)

// 존재 확인. 맥·리눅스는 EPERM, 윈도우는 EACCES(권한이 달라 핸들을 못 열어도 프로세스는 있음)도 「살아 있음」으로 본다
export const alive = (pid) => { try { process.kill(Number(pid), 0); return true } catch (e) { return e.code === 'EPERM' || e.code === 'EACCES' } }
export function running(home = HOME, id = DEFAULT_ID) {
  try { return alive(Number(fs.readFileSync(paths(home, id).pid, 'utf8').trim())) } catch { return false }
}

// ---- 이름 ----
// 방에서 @이름으로 부르므로 방 주인·안내 같은 이름은 쓰지 않고, 같은 이름(보이지 않는 글자·전각 차이 포함)도 받지 않는다
const RESERVED = /^(주최자|방\s*주인|안내|owner|host|system|시스템|나|전체|모두|all|피클|pickle)$/i
export const cleanName = (raw) => String(raw || '').normalize('NFKC').replace(/[\u200B-\u200D\uFEFF\u2060\u00AD]/g, '').replace(/\s+/g, ' ').trim().slice(0, 24)
export const nrm = (n) => cleanName(n).toLowerCase()
export function nameProblem(name, list = [], selfId = null) {
  const n = cleanName(name)
  if (!n) return '이름을 적어 주세요'
  if (/[ -]{2,}|^[-\s]|[-\s]$/.test(n)) return '쓸 수 없는 이름입니다'
  if (n.includes(' - ') || n.includes('@')) return '이름에 「 - 」나 @는 쓸 수 없습니다'
  if (RESERVED.test(n)) return '쓸 수 없는 이름입니다'
  if (list.some((p) => p.id !== selfId && nrm(p.name) === nrm(n))) return `이미 같은 이름의 피클이 있습니다: ${n}`
  return null
}

// ---- 목록 파일 ----
const regPath = (home) => path.join(home, 'pickles.json')
const cache = new Map()   // 파일을 매번 읽지 않는다(화면이 1.5초마다 방을 그린다). mtime·크기가 바뀌면 다시 읽는다
function readJson(f) {
  try {
    const st = fs.statSync(f)
    const hit = cache.get(f)
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.value
    const value = JSON.parse(fs.readFileSync(f, 'utf8'))
    cache.set(f, { mtimeMs: st.mtimeMs, size: st.size, value })
    return value
  } catch { return null }
}
function writeJson(f, value) {
  fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 })
  fs.writeFileSync(f + '.tmp', JSON.stringify(value, null, 2), { mode: 0o600 })
  fs.renameSync(f + '.tmp', f)
  cache.delete(f)
}
const asEntry = (raw) => {
  const id = String(raw?.id || '')
  if (!validId(id)) return null
  const name = cleanName(raw?.name) || null
  return {
    id,
    name,
    avatar: typeof raw?.avatar === 'string' && /^[0-9a-f]{24}\.(png|jpg)$/.test(raw.avatar) ? raw.avatar : null,
    named: !!raw?.named,             // 화면에서 정한 이름이면 피클 앱의 캐릭터 이름으로 덮지 않는다
    customAvatar: !!raw?.customAvatar, // 화면에서 고른 사진이면 피클 앱의 얼굴로 덮지 않는다
    at: Number(raw?.at) || 0,
  }
}
// 연결 목록. 옛 단일 세션 파일이 있으면 기본 피클로 넣고, 폴더에만 남은 세션도 목록에 보이게 한다(연결은 유지)
export function readPickles(home = HOME) {
  const j = readJson(regPath(home))
  const raw = Array.isArray(j) ? j : Array.isArray(j?.list) ? j.list : []
  const out = [], seen = new Set()
  for (const x of raw) {
    const e = asEntry(x)
    if (!e || seen.has(e.id)) continue
    seen.add(e.id); out.push(e)
  }
  if (!seen.has(DEFAULT_ID) && connected(home, DEFAULT_ID)) { seen.add(DEFAULT_ID); out.unshift(asEntry({ id: DEFAULT_ID }) ) }
  try {
    for (const f of fs.readdirSync(path.join(home, 'pickle-sessions'))) {
      if (!f.endsWith('.json')) continue
      const id = f.slice(0, -5)
      if (!validId(id) || seen.has(id)) continue
      seen.add(id); out.push(asEntry({ id }))
    }
  } catch {}
  return out
}
export const findPickle = (home, id) => readPickles(home).find((p) => p.id === id) || null

function writePickles(home, list) {
  writeJson(regPath(home), { version: 1, list: list.map(({ id, name, avatar, named, customAvatar, at }) => ({ id, name, avatar, named, customAvatar, at: at || Date.now() })) })
}
const newId = (list) => {
  for (let i = 0; i < 20; i++) {
    const id = 'p' + crypto.randomBytes(4).toString('hex')
    if (!list.some((p) => p.id === id)) return id
  }
  return 'p' + Date.now().toString(36)
}

export function addPickle(home = HOME, { id: wantId, name, avatar = null, customAvatar = false, named = true } = {}) {
  const list = readPickles(home)
  if (list.length >= MAX_PICKLES) throw new Error(`피클은 ${MAX_PICKLES}개까지 연결할 수 있습니다`)
  const problem = nameProblem(name, list)
  if (problem) throw new Error(problem)
  const id = wantId && validId(wantId) && !list.some((p) => p.id === wantId) ? wantId : newId(list)
  const e = { id, name: cleanName(name), avatar: avatar || null, named: !!named, customAvatar: !!customAvatar, at: Date.now() }
  writePickles(home, [...list, e])
  return e
}
export function updatePickle(home = HOME, id = DEFAULT_ID, { name, avatar, named = true, customAvatar = false } = {}) {
  const list = readPickles(home)
  let i = list.findIndex((p) => p.id === id)
  if (i < 0) {   // 옛 세션만 있고 목록 파일에는 없는 기본 피클도 고칠 수 있게
    if (!connected(home, id)) throw new Error('없는 피클입니다')
    i = list.push({ id, name: null, avatar: null, named: false, customAvatar: false, at: 0 }) - 1
  }
  const next = { ...list[i] }
  if (name !== undefined) {
    const problem = nameProblem(name, list, id)
    if (problem) throw new Error(problem)
    next.name = cleanName(name); next.named = !!named
  }
  if (avatar !== undefined) { next.avatar = avatar || null; next.customAvatar = !!customAvatar }
  next.at = Date.now()
  list[i] = next
  writePickles(home, list)
  return next
}
// 프로필(피클 앱의 캐릭터 이름·얼굴)을 반영한다. 화면에서 정한 이름·사진이 있으면 그대로 둔다
export function noteProfile(home = HOME, id = DEFAULT_ID, { name, avatar } = {}) {
  const list = readPickles(home)
  const i = list.findIndex((p) => p.id === id)
  const cur = i >= 0 ? { ...list[i] } : { id, name: null, avatar: null, named: false, customAvatar: false, at: Date.now() }
  const clean = cleanName(name)
  if (clean && !cur.named) cur.name = clean
  if (avatar && !cur.customAvatar) cur.avatar = avatar
  cur.at = Date.now()
  if (i >= 0) list[i] = cur; else list.push(cur)
  writePickles(home, list)
  return cur
}
export function removePickle(home = HOME, id = DEFAULT_ID) {
  const list = readPickles(home)
  writePickles(home, list.filter((p) => p.id !== id))
  const p = paths(home, id)
  for (const f of [p.session, p.session + '.tmp', p.pid, p.pid + '.tmp', p.log]) { try { fs.unlinkSync(f) } catch {} }
  return true
}
// 표시 이름: 화면에서 정한 이름 → 피클 앱 캐릭터 이름 → 기본값
export const displayName = (p, profiles = {}, lang = 'ko') => p?.name || profiles?.[`pickle:${p?.id}`]?.name || (p?.id === DEFAULT_ID ? profiles?.pickle?.name : null) || (p?.id === DEFAULT_ID ? (lang === 'ko' ? '피클' : 'Pickle') : p?.id || '피클')
