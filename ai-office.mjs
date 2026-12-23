// AI 오피스: 방마다 프로젝트 파이프라인과 7명 멤버(GPT·제미나이·금콩·태콩·귤콩·콩·쿵)의 현재 상태를 보관·추론한다.
// 상태 파일은 HOME/office/<roomId>.json(0600)에 방별로 따로 둔다 — 방 JSON(rooms/<id>.json)과 섞지 않는다.
// 화면(ui-office.html)은 GET /api/rooms/:id/office 로 이 모델을 받아 오피스 장면·흐름도를 그린다.
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'

export const MEMBER_STATUSES = ['working', 'meeting', 'delivering', 'presenting', 'waiting', 'resting', 'off_work']
export const STAGE_STATUSES = ['pending', 'in_progress', 'done', 'revision']
export const WORKER_STATUSES = ['pending', 'in_progress', 'done', 'revision']
export const SUBSTEP_KEYS = ['design', 'build', 'test']
export const SUBSTEP_LABELS = { design: '설계', build: '제작', test: '시험' }
export const SCENES = { working: 'desk', meeting: 'meeting', delivering: 'walk', presenting: 'board', waiting: 'chair', resting: 'sofa', off_work: 'away' }
export const MEMBER_STATUS_LABELS = { working: '작업 중', meeting: '회의 중', delivering: '결과 전달', presenting: '분배·발표', waiting: '대기', resting: '휴식', off_work: '퇴근' }
// 자동 퇴근(12-22 대표님 확정): 활동 중(working·meeting·presenting·delivering)이 아닌 직원이 마지막 활동 뒤 8시간 이상 쉬면 자동으로 off_work(퇴근).
// 퇴근은 저장하지 않고 화면 모델을 만들 때마다 계산한다 — 다시 불리거나 메시지·작업이 시작되면(활동 시각 갱신) 바로 출근한다.
// 사장님(태경)은 대표 책상 상주라 자동 퇴근 대상에서 뺀다.
export const AUTO_OFFWORK_MS = 8 * 60 * 60 * 1000
export const AUTO_OFFWORK_REASON = 'idle_8h'
export const ACTIVE_MEMBER_STATUSES = ['working', 'meeting', 'delivering', 'presenting']
const ACTIVE_STATUS_SET = new Set(ACTIVE_MEMBER_STATUSES)
export function isBossMember(m) {
  if (!m) return false
  const id = String(typeof m === 'object' ? (m.id ?? m.member ?? '') : m).normalize('NFKC').trim().toLowerCase()
  const name = String(typeof m === 'object' ? (m.name ?? m.member ?? '') : '').normalize('NFKC').trim()
  return id === 'taekyeong' || name.split(' - ')[0].trim() === '태경'
}
/** 8시간 이상 미활동으로 자동 퇴근할지 판정한다. 활동 중 상태·사장(태경)은 null.
 * 활동 기록이 없거나(null·0·undefined) 한 번도 시작하지 않은 직원도 '오래 쉬는 직원'으로 보고 자동 퇴근시킨다(12-23).
 * 예전에는 기록이 없으면 계속 null을 돌려줘 콩·쿵이 영원히 휴식(ZZZ)으로 남았다. */
export function autoOffworkReason(meta, status, lastActiveAt, now, { idleMs = AUTO_OFFWORK_MS } = {}) {
  if (isBossMember(meta)) return null
  if (ACTIVE_STATUS_SET.has(String(status || ''))) return null
  if (!Number.isFinite(now)) return null
  if (Number.isFinite(lastActiveAt) && lastActiveAt > 0 && now - lastActiveAt < idleMs) return null
  return AUTO_OFFWORK_REASON
}
// 오피스 방 크기 4단계(12-22): 회사원(대표 사장 태경 제외) 인원에 맞춰 배경을 고른다.
// t1 3~4명(소형) · t2 5~6명(중소형) · t3 7~8명(중형) · t4 9~10명 이상(대형)
export const OFFICE_TIER_MAX = { t1: 4, t2: 6, t3: 8 }
export const OFFICE_TIER_ALIASES = { small: 't1', medium: 't3', large: 't4' }
export function officeTier(count) {
  const n = Number.isFinite(Number(count)) ? Math.max(0, Math.floor(Number(count))) : 0
  return n <= OFFICE_TIER_MAX.t1 ? 't1' : n <= OFFICE_TIER_MAX.t2 ? 't2' : n <= OFFICE_TIER_MAX.t3 ? 't3' : 't4'
}
export const STAGE_LABELS = { instruction: '지시', leader: '팀장 분배', review: '검토', final: '최종본' }

// 사용자가 고른 7명 체제 — 순서(GPT, 제미나이, 금콩, 태콩, 귤콩, 콩, 쿵)를 화면·API 모두에서 유지한다.
export const MEMBERS = [
  { id: 'gpt', name: 'GPT', role: '작업자', color: '#10a37f', aliases: ['gpt', '챗gpt', 'chatgpt', 'chat gpt', 'codex'] },
  { id: 'gemini', name: '제미나이', role: '조사', color: '#6ea8fe', aliases: ['제미나이', '제미니', 'gemini', '젬미니'] },
  { id: 'geumkong', name: '금콩', role: '팀장', color: '#f5b301', aliases: ['금콩', '금콩 팀장', '팀장'] },
  { id: 'taekong', name: '태콩', role: '검토', color: '#ff8a3d', aliases: ['태콩'] },
  { id: 'gyulkong', name: '귤콩', role: '개발', color: '#ff9f1c', aliases: ['귤콩'] },
  { id: 'kong', name: '콩', role: '작업자', color: '#7bc96f', aliases: ['콩'] },
  { id: 'kung', name: '쿵', role: '작업자', color: '#c084fc', aliases: ['쿵'] },
]
export const MEMBER_BY_ID = Object.fromEntries(MEMBERS.map((m) => [m.id, m]))
const ALIASES = MEMBERS.flatMap((m) => [m.id, m.name, ...m.aliases].map((a) => [String(a).normalize('NFKC').toLowerCase(), m]))
  .sort((a, b) => b[0].length - a[0].length)

export const DEFAULT_WORKERS = [
  { member: 'gemini', role: '조사', task: '경쟁 제품 5개 비교' },
  { member: 'gpt', role: '그림', task: '대표 이미지 제작' },
  { member: 'gyulkong', role: '개발', task: '첫 화면 만들기' },
]

const MAX_PROJECTS = 20
const MAX_WORKERS = 10
const RID = /^[0-9a-f]{1,32}$/i

// ── 공통 도우미 ──────────────────────────────────────────────────────────────
const pick = (v, max = 200, fallback = '') => {
  const s = String(v ?? fallback).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
  return s.slice(0, max)
}
const shortText = (v, max = 64) => {
  const s = pick(v, 500)
  return s.length > max ? `${s.slice(0, Math.max(1, max - 1))}…` : s
}
const clone = (v) => JSON.parse(JSON.stringify(v))

export const publicMember = ({ id, name, role, color }) => ({ id, name, role, color })

/** 이름·id·별칭으로 멤버를 찾는다. '금콩 - 팀장', '제미나이(조사)', 'gpt' 모두 같은 멤버. 없으면 null */
export function resolveMember(input) {
  let raw = input
  if (raw && typeof raw === 'object') raw = raw.id ?? raw.member ?? raw.memberId ?? raw.name ?? ''
  const k = String(raw ?? '').normalize('NFKC').trim().toLowerCase()
  if (!k) return null
  for (const [alias, m] of ALIASES) {
    if (k === alias) return m
    if (k.startsWith(alias)) {
      const next = k.slice(alias.length)
      // '팀장' 별칭이 '팀장님'처럼 붙는 것은 받되, '콩나물'처럼 다른 낱말은 멤버로 보지 않는다
      if (/^[\s\-_(:/·,님아이야은는가도의를에게한테]+$/u.test(next)) return m
      if (/^[\s\-_(:/·,님아이야은는가도의를에게한테]/u.test(next)) return m
    }
  }
  return null
}
export const MEMBER_BY_NAME = (name) => resolveMember(name)

function participantMember(p) {
  const short = String(p?.name || '').split(' - ')[0].normalize('NFKC').trim()
  const m = resolveMember(short)
  if (m) return m
  const h = String(p?.harness || p?.machine || '').toLowerCase()
  if (h === 'gemini' || h === 'gemini-api') return MEMBER_BY_ID.gemini
  if (h === 'codex' || h === 'gpt' || h === 'openai') return MEMBER_BY_ID.gpt
  return null
}

const WORKER_STATUS_MAP = {
  pending: 'pending', todo: 'pending', wait: 'pending', waiting: 'pending', 대기: 'pending', 대기중: 'pending',
  in_progress: 'in_progress', progress: 'in_progress', working: 'in_progress', doing: 'in_progress', 진행: 'in_progress',
  진행중: 'in_progress', '진행 중': 'in_progress', 작업중: 'in_progress', '작업 중': 'in_progress', 시작: 'in_progress',
  done: 'done', complete: 'done', completed: 'done', finished: 'done', 완료: 'done', 끝: 'done', 끝남: 'done',
  revision: 'revision', revise: 'revision', fixing: 'revision', fix: 'revision', 수정: 'revision', 수정중: 'revision', '수정 중': 'revision',
}
const MEMBER_STATUS_MAP = {
  working: 'working', work: 'working', busy: 'working', 작업: 'working', 작업중: 'working', '작업 중': 'working',
  delivering: 'delivering', deliver: 'delivering', 전달: 'delivering', 전달중: 'delivering', 전달중: 'delivering', 가져옴: 'delivering',
  presenting: 'presenting', present: 'presenting', 발표: 'presenting', 분배: 'presenting', 칠판: 'presenting',
  waiting: 'waiting', wait: 'waiting', 대기: 'waiting', 기다림: 'waiting', 기다리는중: 'waiting',
  resting: 'resting', rest: 'resting', idle: 'resting', off: 'resting', sleep: 'resting', 자는중: 'resting', 수면: 'resting', 휴식: 'resting', 쉬는중: 'resting', '쉬는 중': 'resting',
  meeting: 'meeting', meet: 'meeting', discuss: 'meeting', discussing: 'meeting', 회의: 'meeting', 회의중: 'meeting', '회의 중': 'meeting', 협의: 'meeting', 논의: 'meeting',
  off_work: 'off_work', offwork: 'off_work', 'off-work': 'off_work', offline: 'off_work', away: 'off_work', out: 'off_work', 퇴근: 'off_work', 퇴근함: 'off_work', 부재: 'off_work', 자리비움: 'off_work',
}
const normKey = (v) => String(v ?? '').normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ')
export const normWorkerStatus = (v) => WORKER_STATUS_MAP[normKey(v)] || null
export const normMemberStatus = (v) => MEMBER_STATUS_MAP[normKey(v)] || null
const normSubStatus = (v) => { const s = normWorkerStatus(v); return s === 'revision' ? 'in_progress' : s }

const STAGE_ALIASES = { instruction: 'instruction', 지시: 'instruction', leader: 'leader', 팀장: 'leader', '팀장 분배': 'leader', distribute: 'leader', review: 'review', 검토: 'review', final: 'final', 최종본: 'final', 최종: 'final' }
const stageKey = (v) => STAGE_ALIASES[normKey(v)] || null
const SUBSTEP_ALIASES = { design: 'design', 설계: 'design', build: 'build', 제작: 'build', test: 'test', 시험: 'test' }
const substepKey = (v) => SUBSTEP_ALIASES[normKey(v)] || null

export function defaultSubsteps() { return { design: 'pending', build: 'pending', test: 'pending' } }
/** 하위 단계(설계/제작/시험)를 기존 값 위에 덮는다. {design:'done'} · ['done','in_progress','pending'] · {설계:{status:'done'}} 모두 받는다 */
export function mergeSubsteps(cur, input) {
  const out = { ...defaultSubsteps(), ...(cur || {}) }
  if (input == null) return out
  if (Array.isArray(input)) {
    SUBSTEP_KEYS.forEach((k, i) => { const s = normSubStatus(input[i]); if (s) out[k] = s })
    return out
  }
  if (typeof input === 'object') {
    for (const [k, v] of Object.entries(input)) {
      const key = substepKey(k); if (!key) continue
      const s = normSubStatus(v && typeof v === 'object' ? (v.status ?? v.state) : v)
      if (s) out[key] = s
    }
  }
  return out
}

function makeWorker(spec, now) {
  const s = spec && typeof spec === 'object' ? spec : { member: spec }
  const info = resolveMember(s.member ?? s.id ?? s.name)
  const name = pick(s.name, 40) || info?.name || '작업자'
  return {
    member: info ? info.id : null,
    name,
    role: pick(s.role, 20) || info?.role || '작업자',
    task: pick(s.task, 200) || '',
    status: normWorkerStatus(s.status) || 'pending',
    substeps: mergeSubsteps(null, s.substeps),
    speech: shortText(s.speech, 80),
    updatedAt: now,
  }
}

// ── 상태 파일 ────────────────────────────────────────────────────────────────
export function emptyState(roomId) {
  return { version: 1, roomId: String(roomId || ''), activeProjectId: null, projects: [], members: {}, updatedAt: null }
}
export function officeFile(home, roomId) {
  const id = String(roomId || '')
  if (!RID.test(id)) throw new Error('방 id가 올바르지 않습니다')
  return path.join(home, 'office', `${id.toLowerCase()}.json`)
}
export function loadState(home, roomId) {
  try {
    const j = JSON.parse(fs.readFileSync(officeFile(home, roomId), 'utf8'))
    if (j && typeof j === 'object' && Array.isArray(j.projects)) {
      j.roomId = String(roomId || '')
      j.members = j.members && typeof j.members === 'object' ? j.members : {}
      j.projects = j.projects.filter((p) => p && typeof p === 'object' && p.id && p.stages)
      return j
    }
  } catch {}
  return emptyState(roomId)
}
export function saveState(home, roomId, state) {
  const file = officeFile(home, roomId), dir = path.dirname(file)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const out = { ...state, version: 1, roomId: String(roomId || '').toLowerCase() }
  fs.writeFileSync(file + '.tmp', JSON.stringify(out), { mode: 0o600 })
  fs.renameSync(file + '.tmp', file)
  return file
}
export function removeState(home, roomId) {
  try { fs.unlinkSync(officeFile(home, roomId)) } catch {}
}

// ── 프로젝트 ─────────────────────────────────────────────────────────────────
export function deriveTitle(text) {
  const t = pick(String(text || '').replace(/@\S+/g, ' '), 80)
  return (t.length > 24 ? `${t.slice(0, 23)}…` : t) || '새 프로젝트'
}
export const statusOfProject = (p) => (p?.stages?.final?.status === 'done' ? 'done' : 'active')

export function createProject({ title, text, workers, now = Date.now(), id } = {}) {
  const instruction = pick(text, 2000)
  const w = Array.isArray(workers) && workers.length ? workers.slice(0, MAX_WORKERS).map((x) => makeWorker(x, now)) : DEFAULT_WORKERS.map((x) => makeWorker(x, now))
  return {
    id: id || `p${randomBytes(4).toString('hex')}`,
    title: pick(title, 60) || deriveTitle(instruction),
    instruction,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
    stages: {
      instruction: { id: 'instruction', label: STAGE_LABELS.instruction, owner: '대표님', detail: instruction, status: 'done', at: now },
      leader: { id: 'leader', label: STAGE_LABELS.leader, owner: '금콩', detail: '일 나누기와 일정', status: 'in_progress', at: now },
      workers: w,
      review: { id: 'review', label: STAGE_LABELS.review, owner: '태콩', detail: '글과 화면 확인', status: 'pending', at: now },
      final: { id: 'final', label: STAGE_LABELS.final, owner: '', detail: '대기', status: 'pending', at: now },
    },
    revision: { active: false, from: 'review', to: null, note: '수정', count: 0 },
  }
}

/** 지시 → 프로젝트 생성/갱신. projectId 또는 같은 제목의 프로젝트가 있으면 그 프로젝트를 새 지시로 다시 시작한다 */
export function applyCommand(state, input = {}, { now = Date.now() } = {}) {
  const text = pick(input.text, 2000)
  if (!text) throw new Error('지시 내용을 입력해 주세요')
  const wantId = pick(input.projectId, 40)
  const wantTitle = pick(input.projectTitle, 60)
  let p = wantId ? state.projects.find((x) => x.id === wantId) : null
  if (!p && wantTitle) {
    const k = wantTitle.toLowerCase()
    p = state.projects.find((x) => String(x.title || '').trim().toLowerCase() === k)
  }
  let created = false
  if (p) {
    if (wantTitle) p.title = wantTitle
    p.instruction = text
    p.updatedAt = now
    p.completedAt = null
    p.stages.instruction = { ...p.stages.instruction, owner: '대표님', detail: text, status: 'done', at: now }
    p.stages.leader = { ...p.stages.leader, owner: '금콩', detail: '일 나누기와 일정', status: 'in_progress', at: now }
    p.stages.workers = Array.isArray(input.workers) && input.workers.length
      ? input.workers.slice(0, MAX_WORKERS).map((w) => makeWorker(w, now))
      : (p.stages.workers?.length ? p.stages.workers.map((w) => ({ ...w, status: 'pending', substeps: defaultSubsteps(), speech: '', updatedAt: now })) : DEFAULT_WORKERS.map((w) => makeWorker(w, now)))
    p.stages.review = { ...p.stages.review, status: 'pending', at: now }
    p.stages.final = { ...p.stages.final, status: 'pending', detail: '대기', at: now }
    p.revision = { ...(p.revision || {}), active: false, from: 'review', to: null, note: '수정', count: p.revision?.count || 0 }
  } else {
    p = createProject({ title: wantTitle || deriveTitle(text), text, workers: input.workers, now })
    state.projects.unshift(p)
    if (state.projects.length > MAX_PROJECTS) state.projects.length = MAX_PROJECTS
    created = true
  }
  state.activeProjectId = p.id
  state.members = {}   // 새 지시·다시 시작이면 이전 프로젝트의 명시 상태(말풍선·작업)는 지운다 — 방 활동·새 단계로 다시 추론
  state.updatedAt = now
  return { state, project: p, created }
}

function findWorker(p, ref) {
  const info = resolveMember(ref)
  const name = pick(typeof ref === 'string' ? ref : (ref?.name ?? ''), 40)
  return p.stages.workers.find((w) => (info && w.member === info.id) || (name && w.name === name) || (info && resolveMember(w.name)?.id === info.id)) || null
}

function activateRevision(p, rev, now) {
  const targetRef = (rev && typeof rev === 'object' ? (rev.to ?? rev.worker ?? rev.member) : null) ?? null
  let w = null
  if (targetRef != null) {
    w = findWorker(p, targetRef)
    if (!w) {
      if (p.stages.workers.length >= MAX_WORKERS) throw new Error(`작업자는 ${MAX_WORKERS}명까지입니다`)
      const info = resolveMember(targetRef)
      w = makeWorker({ member: info?.id ?? targetRef, name: info?.name || String(targetRef) }, now)
      p.stages.workers.push(w)
    }
  } else {
    w = p.stages.workers.find((x) => x.status === 'in_progress') || p.stages.workers.find((x) => x.status === 'revision') || p.stages.workers[0] || null
  }
  if (!w) throw new Error('수정을 맡을 작업자가 없습니다')
  const note = pick(typeof rev === 'object' ? rev.note : null, 40) || '수정'
  p.revision = { active: true, from: 'review', to: w.member || w.name, note, count: (p.revision?.count || 0) + 1 }
  p.stages.review.status = 'revision'
  p.stages.review.at = now
  w.status = 'revision'
  w.updatedAt = now
  return w
}

/** 파이프라인 단계·작업자·수정 루프·멤버 상태를 갱신한다. 모르는 값은 throw(400) */
export function applyUpdate(state, body = {}, { now = Date.now() } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('잘못된 요청')
  const byId = body.projectId ? state.projects.find((x) => x.id === String(body.projectId)) : null
  if (body.projectId && !byId) throw new Error('없는 프로젝트입니다')
  const byTitle = body.projectTitle ? state.projects.find((x) => String(x.title || '').trim().toLowerCase() === String(body.projectTitle).trim().toLowerCase()) : null
  const p = byId || byTitle || state.projects.find((x) => x.id === state.activeProjectId) || state.projects[0] || null
  const needsProject = body.stage !== undefined || body.worker !== undefined || body.revision !== undefined || body.action === 'revise'
    || body.title !== undefined || body.substep !== undefined || (body.action === 'select' && body.projectId !== undefined)
  if (needsProject && !p) throw new Error('활성 프로젝트가 없습니다. 먼저 지시를 보내 주세요')

  if (body.action === 'select') {
    if (!p) throw new Error('없는 프로젝트입니다')
    state.activeProjectId = p.id; state.updatedAt = now
    return state
  }
  if (p && body.title !== undefined) {
    const t = pick(body.title, 60)
    if (!t) throw new Error('프로젝트 이름을 적어 주세요')
    p.title = t; p.updatedAt = now
  }

  // 단계 상태 (instruction / leader / review / final)
  let revFromStage = null
  if (p && body.stage !== undefined) {
    const key = stageKey(body.stage)
    if (!key) throw new Error('단계는 instruction·leader·review·final 중 하나입니다')
    const st = p.stages[key]
    if (!st) throw new Error(`없는 단계입니다: ${body.stage}`)
    if (body.status !== undefined) {
      const status = normWorkerStatus(body.status)
      if (!status) throw new Error('단계 상태가 올바르지 않습니다(pending/in_progress/done/revision)')
      if (key === 'review' && status === 'revision') revFromStage = { active: true, to: body.worker ?? body.to ?? body.revisionTo, note: body.note }
      else st.status = status
    }
    if (body.detail !== undefined) st.detail = pick(body.detail, 300)
    if (body.owner !== undefined) st.owner = pick(body.owner, 40)
    st.at = now
    p.updatedAt = now
  }

  // 작업자 카드 (worker)
  let touchedWorker = null
  if (p && body.worker !== undefined) {
    const spec = typeof body.worker === 'string' ? { member: body.worker } : (body.worker && typeof body.worker === 'object' ? body.worker : null)
    if (!spec) throw new Error('작업자를 지정해 주세요')
    const ref = spec.member ?? spec.id ?? spec.name ?? (typeof body.worker === 'string' ? body.worker : '')
    const info = resolveMember(ref)
    const name = pick(spec.name, 40) || info?.name || pick(typeof body.worker === 'string' ? body.worker : '', 40)
    let w = findWorker(p, ref) || (name ? findWorker(p, name) : null)
    if (!w) {
      if (p.stages.workers.length >= MAX_WORKERS) throw new Error(`작업자는 ${MAX_WORKERS}명까지입니다`)
      w = makeWorker({ ...spec, member: info ? info.id : ref, name }, now)
      p.stages.workers.push(w)
    }
    const statusIn = body.status !== undefined ? body.status : spec.status
    if (statusIn !== undefined) {
      const s = normWorkerStatus(statusIn)
      if (!s) throw new Error('작업 상태가 올바르지 않습니다(pending/in_progress/done/revision)')
      w.status = s
    }
    const taskIn = body.task !== undefined ? body.task : spec.task
    if (taskIn !== undefined) w.task = pick(taskIn, 200)
    const roleIn = body.role !== undefined ? body.role : spec.role
    if (roleIn !== undefined) w.role = pick(roleIn, 20) || w.role
    const speechIn = body.speech !== undefined ? body.speech : spec.speech
    if (speechIn !== undefined) w.speech = shortText(speechIn, 80)
    const subIn = body.substeps !== undefined ? body.substeps : spec.substeps
    if (subIn !== undefined) w.substeps = mergeSubsteps(w.substeps, subIn)
    if (body.substep !== undefined || spec.substep !== undefined) {
      const sk = substepKey(body.substep ?? spec.substep)
      if (!sk) throw new Error('하위 단계는 design·build·test(설계·제작·시험) 중 하나입니다')
      const sv = normSubStatus(body.substepStatus ?? spec.substepStatus ?? body.status ?? spec.status)
      if (!sv) throw new Error('하위 단계 상태가 올바르지 않습니다(pending/in_progress/done)')
      w.substeps[sk] = sv
    }
    w.updatedAt = now
    p.updatedAt = now
    touchedWorker = w
  }

  // 검토 → 작업자 수정 루프
  let revIn = null
  if (body.revision !== undefined) revIn = body.revision
  else if (body.action === 'revise') revIn = { active: true, to: body.worker ?? body.to ?? body.revisionTo, note: body.note }
  else if (revFromStage) revIn = revFromStage
  if (p && revIn !== null) {
    const active = typeof revIn === 'boolean' ? revIn : revIn?.active !== false
    if (active) {
      if (revIn && typeof revIn === 'object' && revIn.to == null && body.to != null) revIn = { ...revIn, to: body.to }
      activateRevision(p, revIn, now)
      if (body.revisionDetail !== undefined) p.stages.review.detail = pick(body.revisionDetail, 300)
    } else {
      const prevTo = p.revision?.to
      p.revision = { ...(p.revision || { from: 'review', count: 0 }), active: false, to: null, note: p.revision?.note || '수정' }
      if (p.stages.review.status === 'revision') { p.stages.review.status = 'in_progress'; p.stages.review.at = now }
      const w = prevTo ? findWorker(p, prevTo) : null
      if (w && w.status === 'revision') {
        const s = normWorkerStatus(body.workerStatus ?? 'in_progress') || 'in_progress'
        w.status = s === 'revision' ? 'in_progress' : s
        w.updatedAt = now
      }
    }
    p.updatedAt = now
  }
  // 수정 맡은 작업자가 완료를 보고하면 수정 루프를 닫고 검토로 돌린다
  if (p && touchedWorker && p.revision?.active && touchedWorker.status === 'done') {
    const isTarget = (touchedWorker.member && touchedWorker.member === p.revision.to) || touchedWorker.name === p.revision.to
    if (isTarget) {
      p.revision = { ...p.revision, active: false, to: null }
      p.stages.review.status = 'in_progress'; p.stages.review.at = now
      p.updatedAt = now
    }
  }
  if (p) p.completedAt = p.stages.final.status === 'done' ? (p.completedAt || now) : null

  // 멤버 현재 상태 (명시) — member / members[] / { member:{...} }
  const mlist = []
  if (body.member !== undefined) {
    if (Array.isArray(body.member)) mlist.push(...body.member)
    else if (body.member && typeof body.member === 'object') mlist.push(body.member)
    else mlist.push({ member: body.member, status: body.status, speech: body.speech, task: body.task })
  }
  if (Array.isArray(body.members)) mlist.push(...body.members)
  for (const item of mlist) {
    const ref = typeof item === 'string' ? item : (item.member ?? item.id ?? item.name)
    const info = resolveMember(ref)
    if (!info) throw new Error(`모르는 멤버입니다: ${String(ref ?? '')}`)
    const stRaw = typeof item === 'string' ? 'auto' : item.status
    if (stRaw === null || stRaw === '' || /^(auto|infer|clear|자동)$/i.test(String(stRaw ?? '').trim())) { delete state.members[info.id]; continue }
    const status = normMemberStatus(stRaw)
    if (!status) throw new Error(`멤버 상태가 올바르지 않습니다(working/meeting/delivering/presenting/waiting/resting/off_work): ${stRaw}`)
    const rec = state.members[info.id] || {}
    state.members[info.id] = {
      status,
      speech: item.speech !== undefined ? shortText(item.speech, 80) : (rec.speech || ''),
      task: item.task !== undefined ? pick(item.task, 120) : (rec.task || ''),
      at: now,
    }
  }
  if (state.projects.length > MAX_PROJECTS) state.projects.length = MAX_PROJECTS
  state.updatedAt = now
  return state
}

// ── 화면용 모델(+ 최근 방 활동으로 멤버 상태 추론) ──────────────────────────
function cleanSpeech(text) {
  return String(text || '').replace(/[`*_#>\[\]()]/g, ' ').replace(/\s+/g, ' ').trim()
}

function inferMember(meta, project, room, now) {
  const out = (status, task = '', speech = '', source = 'inferred') => ({ status, scene: SCENES[status], speech, task, source, updatedAt: null })
  // 방 참가자 중 이 멤버에 해당하는 사람(이름의 「 - 」 앞부분 또는 하네스로)
  const p = (room?.people || []).find((x) => x.state !== 'left' && participantMember(x)?.id === meta.id) || null
  if (p) {
    const act = room.active?.[p.id]
    if (act && now - act < 300000) {
      let task = ''
      if (project) {
        const w = project.stages.workers.find((x) => x.member === meta.id || resolveMember(x.name)?.id === meta.id)
        if (w && (w.status === 'in_progress' || w.status === 'revision')) task = w.task
        else if (project.stages.leader.status === 'in_progress' && resolveMember(project.stages.leader.owner)?.id === meta.id) task = project.stages.leader.detail
        else if (project.stages.review.status === 'in_progress' && resolveMember(project.stages.review.owner)?.id === meta.id) task = project.stages.review.detail
      }
      return out('working', task || '답변 작성 중')
    }
    const short = String(p.name || '').split(' - ')[0].trim()
    const tail = (room.messages || []).filter((m) => m.kind === 'talk' || m.kind === 'summary' || m.kind === 'owner').slice(-3)
    for (let i = tail.length - 1; i >= 0; i--) {
      const m = tail[i]
      const mine = m.by === p.id || (m.from && String(m.from).split(' - ')[0].trim() === short)
      if (mine && m.kind !== 'owner' && now - (m.at || 0) <= 120000) return out('delivering', '결과 전달', shortText(cleanSpeech(m.text), 48))
    }
  }
  if (project) {
    const st = project.stages
    // 팀장이 일을 나누는 중 → 칠판 앞 발표
    const leader = resolveMember(st.leader?.owner || '금콩') || MEMBER_BY_ID.geumkong
    if (leader.id === meta.id && (st.leader.status === 'in_progress' || st.leader.status === 'revision')) return out('presenting', st.leader.detail || '팀 분배', '', 'project')
    // 작업자 카드
    const ws = (st.workers || []).filter((w) => w.member === meta.id || resolveMember(w.name)?.id === meta.id)
    if (ws.length) {
      const w = ws.find((x) => x.status === 'in_progress' || x.status === 'revision') || ws.find((x) => x.status === 'pending') || ws[0]
      if (w.status === 'in_progress' || w.status === 'revision') return out('working', w.task || `${w.role} 작업`, w.speech || '', 'project')
      if (w.status === 'pending') return out('waiting', w.task || '분배 대기', '', 'project')
      // 완료한 작업자는 결과를 전한 뒤 쉰다
    }
    // 검토자
    const rev = resolveMember(st.review?.owner || '태콩') || MEMBER_BY_ID.taekong
    if (rev.id === meta.id) {
      if (st.review.status === 'in_progress' || st.review.status === 'revision') return out('working', st.review.detail || '결과 검토', '', 'project')
      if (st.review.status === 'pending') return out('waiting', '검토 대기', '', 'project')
    }
  }
  return out('resting', '', '', 'default')
}

/** 멤버의 마지막 활동 시각(ms): 명시 상태·답하는 중(active)·멤버가 남긴 메시지·작업 카드/단계 시각 중 가장 최신값. 기록이 없으면 null */
export function memberLastActiveAt(meta, state, projects, room) {
  let last = 0
  const ex = state?.members?.[meta.id]
  if (ex && Number.isFinite(ex.at)) last = Math.max(last, ex.at)
  const myPeople = new Set((room?.people || []).filter((p) => participantMember(p)?.id === meta.id).map((p) => p.id))
  for (const pid of myPeople) {
    const act = room?.active?.[pid]
    if (Number.isFinite(act)) last = Math.max(last, act)
  }
  for (const m of room?.messages || []) {
    if (!Number.isFinite(m?.at) || m.kind === 'owner' || m.kind === 'note' || m.kind === 'card') continue
    if (m.by && myPeople.has(m.by)) { last = Math.max(last, m.at); continue }
    if (resolveMember(String(m.from || '').split(' - ')[0])?.id === meta.id) last = Math.max(last, m.at)
  }
  for (const project of Array.isArray(projects) ? projects : (projects ? [projects] : [])) {
    for (const w of project?.stages?.workers || []) {
      if ((w.member === meta.id || resolveMember(w.name)?.id === meta.id) && Number.isFinite(w.updatedAt)) last = Math.max(last, w.updatedAt)
    }
    for (const key of ['leader', 'review', 'final']) {
      const stg = project?.stages?.[key]
      if (stg && Number.isFinite(stg.at) && resolveMember(stg.owner)?.id === meta.id) last = Math.max(last, stg.at)
    }
  }
  return last || null
}

function memberView(meta, state, project, room, now, projects = project ? [project] : []) {
  const base = publicMember(meta)
  const ex = state.members?.[meta.id]
  const lastActiveAt = memberLastActiveAt(meta, state, projects, room)
  const inferred = inferMember(meta, project, room, now)
  let view
  if (ex && MEMBER_STATUSES.includes(ex.status)) {
    // 다시 호출·메시지·작업 시작이 명시 상태보다 뒤(더 최신 활동)라면 명시 상태는 낡은 것 — 그 활동(추론)을 따른다(자동 퇴근 뒤 출근)
    const woken = lastActiveAt != null && Number.isFinite(ex.at) && lastActiveAt > ex.at && !ACTIVE_STATUS_SET.has(ex.status) && ACTIVE_STATUS_SET.has(inferred.status)
    view = woken
      ? { ...base, ...inferred }
      : { ...base, status: ex.status, scene: SCENES[ex.status], speech: ex.speech || '', task: ex.task || '', source: 'explicit', updatedAt: ex.at || null }
  } else {
    view = { ...base, ...inferred }
  }
  view.lastActiveAt = lastActiveAt
  // 8시간 이상 미활동이면 자동 퇴근(off_work) — 기존 퇴근 빈 자리 표시를 그대로 쓴다
  const why = view.status === 'off_work' ? null : autoOffworkReason(meta, view.status, lastActiveAt, now)
  if (why) view = { ...view, status: 'off_work', scene: SCENES.off_work, speech: '', task: '', reason: why }
  return view
}

/** GET /api/rooms/:id/office 응답 모델. projectId를 주면 그 프로젝트를 pipeline으로 골라 준다 */
export function buildOfficeView(state, room, { projectId = null, now = Date.now() } = {}) {
  const st = state && Array.isArray(state.projects) ? state : emptyState(room?.id || '')
  const projects = st.projects.map((p) => ({
    id: p.id, title: p.title, instruction: p.instruction, status: statusOfProject(p),
    active: p.id === st.activeProjectId, createdAt: p.createdAt, updatedAt: p.updatedAt,
    workers: p.stages.workers?.length || 0, doneWorkers: (p.stages.workers || []).filter((w) => w.status === 'done').length,
    revision: !!p.revision?.active,
  }))
  const chosen = (projectId && st.projects.find((x) => x.id === projectId)) || st.projects.find((x) => x.id === st.activeProjectId) || st.projects[0] || null
  const pipeline = chosen ? clone({
    id: chosen.id, title: chosen.title, instruction: chosen.instruction, status: statusOfProject(chosen),
    createdAt: chosen.createdAt, updatedAt: chosen.updatedAt, completedAt: chosen.completedAt || null,
    stages: chosen.stages, revision: chosen.revision || { active: false, from: 'review', to: null, note: '수정', count: 0 },
  }) : null
  const members = MEMBERS.map((m) => memberView(m, st, chosen, room, now, st.projects))
  const activePeople = room && Array.isArray(room.people) ? room.people.filter((p) => p.state !== 'left').length : 0
  return {
    ok: true,
    room: room ? { id: room.id, title: room.title || room.topic || room.id, archived: !!room.archived, people: activePeople, tier: officeTier(activePeople) } : null,
    roster: MEMBERS.map(publicMember),
    projects,
    activeProjectId: chosen?.id || st.activeProjectId || null,
    stateActiveProjectId: st.activeProjectId || null,
    pipeline,
    members,
    updatedAt: st.updatedAt || null,
    now,
  }
}
