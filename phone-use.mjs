// 원격 폰유즈 중계(12-27): 노르가 「폰이 할 일(steps)」을 잠깐 담아 두고, 폰 앱(금콩 v5.0.14)이
// 집어(claim) 가 실행한 결과만 보고하게 한다. 노르는 판단하지 않고 보관·전달만 한다.
// v2(12-28 · 금콩 v5.1.0): ① screen_read nodesOnly(노드만) ② WebSocket /api/phone-use/ws 실시간 Push
// ③ 허용 앱 화이트리스트(autoApprovePackages) 자동 통과 — 금융·결제·설정 denylist는 절대 차단. 기존 HTTP 폴링은 그대로.
//
// 지키는 것
//  ① 폰 몫(/next·/result)은 전용 열쇠(PHONE_USE_TOKEN)만 받는다 — 방 주인·세션·참가자·GEMS 열쇠로는 못 들어온다.
//  ② 방 주인 몫(/enqueue·/approve·/status)에는 폰 전용 열쇠가 못 들어온다(역할 분리).
//  ③ 열쇠가 없거나 다른 열쇠와 겹치면 통째로 503 (fail-closed).
//  ④ 동작은 화이트리스트 9종(screen_read·type_text·tap_text·tap_xy·scroll·wait·back·home·open_app)뿐이다.
//     스와이프·드래그·노드 클릭·오피스 메시지 조회는 하드 400.
//  ⑤ tap_text·tap_xy 는 반드시 주인 승인(awaiting_approval → approve)을 거쳐야 진행한다.
//  ⑥ 저장은 <HOME>/phone-use.json (0600, 임시 파일 → rename). 상한을 넘으면 오래된 이미지부터 정리한다. 열쇠는 파일에 쓰지 않는다.
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

export const PHONE_USE_VERSION = 'phone-use-1'
export const WS_PATH = '/api/phone-use/ws'
export const WS_PING_MS = 25000                  // 연결 뒤 ping 주기(25초)
export const MAX_WS_FRAME = 32 * 1024             // 앱 → 서버 WS 프레임 상한

// 절대 차단 denylist(금융·결제·보안·설정) — autoApprovePackages에 넣을 수 없고, 어떤 단계도 자동 통과하지 않는다.
// 끝 `.*`는 그 접두어의 하위 패키지, 항목 자체는 `.` 하위 패키지까지 막는다(앱 FinanceGuard와 같은 선).
export const DENY_PACKAGES = [
  'com.kakaopay.*', 'viva.republica.toss', 'com.kbstar.*', 'com.shinhan.*', 'com.hanabank.*', 'com.wooribank.*',
  'com.nh.*', 'com.ibk.*', 'com.kbbank.*', 'com.kakaobank.*', 'com.kbankwith.*', 'nh.smart', 'nh.smarthome',
  'com.samsung.android.spay', 'com.samsung.android.samsungpay', 'com.samsung.android.app.spay', 'com.samsung.android.spayfw',
  'com.samsung.android.samsungpass', 'com.samsung.android.monimo',
  'com.naverfin.*', 'com.nhn.android.pay', 'com.payco', 'com.tosspayments', 'com.kbcard.*', 'com.hyundaicard.*',
  'com.hmc.hyundaicard', 'com.wooricard.*', 'com.bccard.*', 'com.bccard.paybooc', 'com.shinhancard.*',
  'com.kbsec.*', 'com.miraeasset.*', 'com.nhqv.*', 'com.kiwoom.*', 'kr.co.banksalad', 'com.dunamu.exchange',
  'com.btckorea.bithumb', 'kr.co.coinone.android', 'com.epost.psf', 'com.skt.smartpay', 'com.kt.olleh.pay',
  'com.ssg.ssgpay', 'com.ktb.ktbank', 'com.google.android.apps.walletnfcrel', 'com.android.vending',
  'com.android.settings', 'com.samsung.android.settings', 'com.sec.android.app.samsungapps',
]
export const MAX_AUTO_APPROVE_PACKAGES = 50
export const MAX_BODY_BYTES = 1_048_576        // 요청 본문 상한 1MB
export const MAX_ACTIVE = 5                    // 대기 중(queued·claimed·awaiting_approval) 작업 상한
export const MAX_STEPS = 12                    // 한 작업의 최대 단계 수
export const MAX_FINISHED = 20                 // 보관하는 최근 최종 작업 수
export const MAX_TITLE = 80
export const MAX_TYPE_TEXT = 2000
export const MAX_TAP_TEXT = 60
export const MAX_IMAGE_BYTES = 400 * 1024      // 디코드 후 이미지 상한 400KB
export const MAX_IMAGE_B64 = Math.ceil(MAX_IMAGE_BYTES / 3) * 4   // b64 상한(~540KB)
export const MAX_FILE_BYTES = 8 * 1024 * 1024  // 저장 파일 전체 상한 8MB
export const DEFAULT_TTL_SEC = 600
export const MIN_TTL_SEC = 1
export const MAX_TTL_SEC = 3600
export const MIN_WAIT_SEC = 0.3
export const MAX_WAIT_SEC = 5
export const MAX_DATA_BYTES = 32 * 1024

export const ACTIONS = ['screen_read', 'type_text', 'tap_text', 'tap_xy', 'scroll', 'wait', 'back', 'home', 'open_app']
export const APPROVAL_ACTIONS = ['tap_text', 'tap_xy']
export const FORBIDDEN_ACTIONS = ['swipe', 'drag', 'click_node', 'fetch_office_messages']
export const MAX_COORD = 5000
export const PACKAGE_RE = /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/
export const IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/webp']

const ACTIVE = ['queued', 'claimed', 'awaiting_approval']
const TERMINAL = ['done', 'failed', 'denied', 'cancelled', 'expired']
const ALL_STATUS = [...ACTIVE, ...TERMINAL]
const RESULT_STATUS = ['step', 'awaiting_approval', 'done', 'failed', 'denied']
const DIRECTIONS = ['up', 'down', 'left', 'right']
const safeEqual = (a, b) => {
  const x = Buffer.from(String(a ?? '')), y = Buffer.from(String(b ?? ''))
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y)
}
const fail = (status, code, message) => Object.assign(new Error(message || code), { status, code })
const plain = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const iso = (ms) => new Date(ms).toISOString()
const ms = (v) => { const n = typeof v === 'number' ? v : Date.parse(v); return Number.isFinite(n) ? n : 0 }
const isInt = (v) => typeof v === 'number' && Number.isInteger(v)
const trimmed = (v, max) => typeof v === 'string' && v.trim().length > 0 && v.trim().length <= max ? v.trim() : null

// ── 단계 검증(화이트리스트 9종) ─────────────────────────────────────────────
export function validPackageName(v) {
  return typeof v === 'string' && v.length <= 128 && PACKAGE_RE.test(v)
}

/** 패키지 목록 항목(`com.coupang.mobile` 또는 `com.coupang.*`) → { base, wild, text } */
function packageEntry(raw) {
  if (typeof raw !== 'string') return null
  const s = raw.trim()
  if (s.endsWith('.*')) {
    const base = s.slice(0, -2)
    return validPackageName(base) ? { base, wild: true, text: base + '.*' } : null
  }
  return validPackageName(s) ? { base: s, wild: false, text: s } : null
}
const coversPackage = (entry, pkg) => {
  const b = entry.base.toLowerCase(), p = String(pkg || '').toLowerCase()
  return p === b || p.startsWith(b + '.')
}
/** 금융·결제·보안·설정 denylist에 걸리는 패키지인가 */
export function isDeniedPackage(pkg) {
  if (typeof pkg !== 'string' || !validPackageName(pkg)) return false
  return DENY_PACKAGES.some((raw) => { const e = packageEntry(raw); return !!e && coversPackage(e, pkg) })
}
/** autoApprovePackages에 들어 있는 패키지인가(denylist는 따로 확인) */
export function matchesAutoApprove(pkg, list) {
  if (typeof pkg !== 'string' || !validPackageName(pkg) || !Array.isArray(list)) return false
  return list.some((raw) => { const e = packageEntry(raw); return !!e && coversPackage(e, pkg) })
}
/** 두 패턴이 같은 패키지를 가리킬 수 있는가 — 화이트리스트가 denylist를 덮으면 거부한다 */
function patternsOverlap(a, b) {
  const x = a.base.toLowerCase(), y = b.base.toLowerCase()
  return x === y || x.startsWith(y + '.') || y.startsWith(x + '.')
}
const validAutoApproveList = (list) => {
  const out = []
  if (!Array.isArray(list)) return out
  for (const raw of list.slice(0, MAX_AUTO_APPROVE_PACKAGES)) {
    const e = packageEntry(raw)
    if (!e) continue
    if (DENY_PACKAGES.some((d) => { const de = packageEntry(d); return !!de && patternsOverlap(e, de) })) continue
    if (!out.includes(e.text)) out.push(e.text)
  }
  return out
}

/** 주인 승인을 거쳐야만 진행(step 보고)하는 동작 — tap_text·tap_xy */
export const needsApproval = (step) => !!step && APPROVAL_ACTIONS.includes(step.action)

// 승인 대상 단계의 선택 필드: autoApprove(요청), pkg(어느 앱 위에서 누르는지). 최종 autoApprove 판정은 enqueue가 한다.
function approvalExtras(raw) {
  const out = {}
  if (raw.autoApprove !== undefined) {
    if (typeof raw.autoApprove !== 'boolean') throw fail(400, 'phone_use_step_invalid', 'autoApprove는 true/false여야 합니다')
    if (raw.autoApprove) out.autoApprove = true
  }
  if (raw.pkg !== undefined) {
    if (!validPackageName(raw.pkg)) throw fail(400, 'phone_use_step_invalid', 'pkg가 올바른 패키지명이 아닙니다(예: com.coupang.mobile)')
    out.pkg = raw.pkg
  }
  return out
}

export function normalizeStep(raw) {
  if (!plain(raw)) throw fail(400, 'phone_use_step_invalid', '단계는 객체여야 합니다')
  const action = typeof raw.action === 'string' ? raw.action : ''
  if (FORBIDDEN_ACTIONS.includes(action)) throw fail(400, 'phone_use_action_forbidden', `허용되지 않는 동작입니다: ${action}`)
  if (!ACTIONS.includes(action)) throw fail(400, 'phone_use_step_invalid', `모르는 동작입니다: ${String(raw.action).slice(0, 40)}`)
  switch (action) {
    case 'screen_read': {
      if (raw.nodesOnly !== undefined && typeof raw.nodesOnly !== 'boolean') throw fail(400, 'phone_use_step_invalid', 'screen_read.nodesOnly는 true/false여야 합니다')
      return raw.nodesOnly === true ? { action, nodesOnly: true } : { action }
    }
    case 'back':
    case 'home':
      return { action }
    case 'type_text': {
      const nodeId = trimmed(raw.node_id, 120)
      if (!nodeId) throw fail(400, 'phone_use_step_invalid', 'type_text.node_id가 필요합니다(1~120자)')
      if (typeof raw.text !== 'string' || raw.text.length > MAX_TYPE_TEXT) throw fail(400, 'phone_use_step_invalid', `type_text.text는 문자열 ${MAX_TYPE_TEXT}자 이하여야 합니다`)
      return { action, node_id: nodeId, text: raw.text }
    }
    case 'tap_text': {
      const text = trimmed(raw.text, MAX_TAP_TEXT)
      if (!text) throw fail(400, 'phone_use_step_invalid', `tap_text.text가 필요합니다(1~${MAX_TAP_TEXT}자)`)
      if (raw.exact !== undefined && typeof raw.exact !== 'boolean') throw fail(400, 'phone_use_step_invalid', 'tap_text.exact는 true/false여야 합니다')
      return { action, text, ...(raw.exact !== undefined ? { exact: raw.exact } : {}), ...approvalExtras(raw) }
    }
    case 'tap_xy': {
      if (!isInt(raw.x) || raw.x < 0 || raw.x > MAX_COORD) throw fail(400, 'phone_use_step_invalid', `tap_xy.x는 0~${MAX_COORD} 사이의 정수여야 합니다`)
      if (!isInt(raw.y) || raw.y < 0 || raw.y > MAX_COORD) throw fail(400, 'phone_use_step_invalid', `tap_xy.y는 0~${MAX_COORD} 사이의 정수여야 합니다`)
      return { action, x: raw.x, y: raw.y, ...approvalExtras(raw) }
    }
    case 'scroll':
      if (!DIRECTIONS.includes(raw.direction)) throw fail(400, 'phone_use_step_invalid', 'scroll.direction은 up·down·left·right 중 하나여야 합니다')
      return { action, direction: raw.direction }
    case 'wait':
      if (typeof raw.seconds !== 'number' || !Number.isFinite(raw.seconds) || raw.seconds < MIN_WAIT_SEC || raw.seconds > MAX_WAIT_SEC) {
        throw fail(400, 'phone_use_step_invalid', `wait.seconds는 ${MIN_WAIT_SEC}~${MAX_WAIT_SEC} 사이의 숫자여야 합니다`)
      }
      return { action, seconds: raw.seconds }
    case 'open_app':
      if (!validPackageName(raw.package_name)) throw fail(400, 'phone_use_step_invalid', 'open_app.package_name이 올바른 패키지명이 아닙니다(예: com.kakao.talk)')
      return { action, package_name: raw.package_name }
    default:
      throw fail(400, 'phone_use_step_invalid', '모르는 동작입니다')
  }
}

function cleanImage(img) {
  if (!plain(img)) throw fail(400, 'phone_use_invalid', 'image는 {mime, b64, w, h} 객체여야 합니다')
  const mime = String(img.mime || '').trim().toLowerCase()
  if (!IMAGE_MIMES.includes(mime)) throw fail(400, 'phone_use_invalid', 'image.mime은 image/png·image/jpeg·image/webp만 됩니다')
  if (typeof img.b64 !== 'string') throw fail(400, 'phone_use_invalid', 'image.b64가 필요합니다')
  const b64 = img.b64.replace(/\s+/g, '')
  if (!b64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw fail(400, 'phone_use_invalid', 'image.b64가 올바른 Base64가 아닙니다')
  if (b64.length > MAX_IMAGE_B64) throw fail(413, 'phone_use_image_too_large', `이미지가 너무 큽니다(b64 상한 ${MAX_IMAGE_B64}자, 디코드 ${MAX_IMAGE_BYTES}바이트)`)
  const bytes = Buffer.from(b64, 'base64').length
  if (bytes > MAX_IMAGE_BYTES) throw fail(413, 'phone_use_image_too_large', `이미지가 너무 큽니다(상한 ${MAX_IMAGE_BYTES}바이트)`)
  const dim = (v) => (v === undefined || v === null ? null : (isInt(v) && v > 0 && v <= 10000 ? v : undefined))
  const w = dim(img.w), h = dim(img.h)
  if (w === undefined || h === undefined) throw fail(400, 'phone_use_invalid', 'image.w·h는 1~10000 사이의 정수여야 합니다')
  return { mime, b64, w, h, bytes }
}

export function createPhoneUseRelay({ home, token, otherTokens = [], now = () => Date.now(), wsPingMs = WS_PING_MS } = {}) {
  const key = String(token || '').trim()
  const dir = home || '.'
  const file = path.join(dir, 'phone-use.json')
  // 전용 열쇠가 비었거나 다른 열쇠(GEMS·방 주인·플러그인)와 같은 값이면 꺼진다(분리 실패를 열어 두지 않는다).
  const clash = !!key && otherTokens.some((t) => t && safeEqual(key, String(t).trim()))
  const offCode = !key ? 'phone_use_off' : clash ? 'phone_use_misconfigured' : null
  const on = !offCode
  const nowMs = () => { const n = Number(now()); return Number.isFinite(n) && n > 0 ? n : Date.now() }

  /** @type {Array<object>} */ // 생성 순서대로. 내부 시각은 모두 ISO 문자열
  const tasks = []
  /** 허용 앱 화이트리스트 — autoApprovePackages */
  let autoApprovePackages = []
  /** WebSocket 연결들 — 실시간 Push(task_ready·approval_updated·ping) */
  const wsClients = new Set()

  const offMessage = () => offCode === 'phone_use_misconfigured'
    ? '원격 폰유즈 중계가 꺼져 있습니다(PHONE_USE_TOKEN이 다른 열쇠와 같은 값)'
    : '원격 폰유즈 중계가 꺼져 있습니다(PHONE_USE_TOKEN 미설정)'
  const guard = () => { if (!on) throw fail(503, offCode, offMessage()) }
  const find = (id) => (typeof id === 'string' ? tasks.find((t) => t.id === id) : null)

  // ── 저장 ──────────────────────────────────────────────────────────────
  const serialize = () => JSON.stringify({ version: PHONE_USE_VERSION, config: { autoApprovePackages }, tasks })
  const trimFinished = () => {
    const fin = tasks.filter((t) => TERMINAL.includes(t.status)).sort((a, b) => ms(a.finishedAt || a.updatedAt) - ms(b.finishedAt || b.updatedAt))
    for (let i = 0; i < fin.length - MAX_FINISHED; i++) {
      const k = tasks.indexOf(fin[i]); if (k >= 0) tasks.splice(k, 1)
    }
  }
  function save() {
    try {
      trimFinished()
      let raw = serialize()
      if (Buffer.byteLength(raw) > MAX_FILE_BYTES) {
        // 파일 전체 상한을 넘으면 오래된 이미지부터 버린다(작업·단계 기록은 남긴다)
        const withImg = tasks.filter((t) => t.image).sort((a, b) => ms(a.image.at) - ms(b.image.at) || ms(a.createdAt) - ms(b.createdAt))
        for (const t of withImg) {
          if (Buffer.byteLength(raw) <= MAX_FILE_BYTES) break
          t.image = null; raw = serialize()
        }
      }
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      fs.writeFileSync(file + '.tmp', raw, { mode: 0o600 })
      fs.renameSync(file + '.tmp', file)
    } catch (e) { console.error('폰유즈 저장', e.message) }
  }
  function load() {
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (!plain(j)) return
      autoApprovePackages = validAutoApproveList(plain(j.config) ? j.config.autoApprovePackages : [])
      if (!Array.isArray(j.tasks)) return
      for (const t of j.tasks.slice(0, 100)) {
        if (!plain(t) || typeof t.id !== 'string' || !/^pu_[a-f0-9]{8,24}$/.test(t.id)) continue
        if (typeof t.title !== 'string' || !Array.isArray(t.steps) || !ALL_STATUS.includes(t.status)) continue
        if (!ms(t.createdAt) || !ms(t.expiresAt)) continue
        tasks.push({
          id: t.id, title: t.title.slice(0, MAX_TITLE), by: typeof t.by === 'string' ? t.by.slice(0, 40) : null,
          steps: t.steps.filter(plain).slice(0, MAX_STEPS), status: t.status,
          approval: ['pending', 'approved', 'denied'].includes(t.approval) ? t.approval : null,
          createdAt: t.createdAt, expiresAt: t.expiresAt, claimedAt: t.claimedAt || null,
          device: typeof t.device === 'string' ? t.device.slice(0, 40) : null,
          updatedAt: t.updatedAt || t.createdAt, finishedAt: t.finishedAt || null,
          stepIndex: isInt(t.stepIndex) ? t.stepIndex : null,
          progress: plain(t.progress) ? t.progress : null,
          results: Array.isArray(t.results) ? t.results.filter(plain).slice(0, MAX_STEPS) : [],
          image: plain(t.image) && typeof t.image.b64 === 'string' ? t.image : null,
          summary: typeof t.summary === 'string' ? t.summary.slice(0, 500) : null,
          error: typeof t.error === 'string' ? t.error.slice(0, 300) : null,
          note: typeof t.note === 'string' ? t.note.slice(0, 200) : null,
        })
      }
    } catch { /* 파일이 없거나 깨졌으면 빈 상태로 시작 */ }
  }
  load()

  // 만료: 대기 중이던 작업의 시간이 지나면 터미널(expired)로 내린다
  function sweep(nowAt) {
    let changed = false
    for (const t of tasks) {
      if (!ACTIVE.includes(t.status) || ms(t.expiresAt) > nowAt) continue
      t.status = 'expired'; t.approval = null; t.finishedAt = iso(nowAt); t.updatedAt = iso(nowAt)
      changed = true
    }
    return changed
  }

  // ── 인증: 폰 전용 열쇠만 (X-Phone-Use-Token 또는 Authorization: Bearer) ──
  function auth(headers = {}) {
    if (!on) return false
    const h = headers || {}
    const bearer = (/^Bearer\s+(\S+)$/i.exec(String(h.authorization || '').trim()) || [])[1] || ''
    const direct = String(h['x-phone-use-token'] || h['X-Phone-Use-Token'] || '').trim()
    return [bearer, direct].some((t) => !!t && safeEqual(t, key))
  }

  // ── WebSocket 실시간 Push(12-28 · 금콩 v5.1.0) ─────────────────────────
  //  표준 라이브러리만으로 RFC 6455 서버 쪽 최소 구현(외부 의존성 없음).
  //  서버 → 앱: task_ready · approval_updated · ping / 앱 → 서버: pong(JSON) · 프로토콜 pong·close.
  //  앱이 작업을 집는 길은 기존 HTTP(/next·/result) 그대로다 — WS는 "할 일 생겼다" 신호만 나른다.
  const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
  function wsEncode(opcode, payload) {
    const len = payload.length
    let head
    if (len < 126) head = Buffer.from([0x80 | opcode, len])
    else if (len < 65536) { head = Buffer.alloc(4); head[0] = 0x80 | opcode; head[1] = 126; head.writeUInt16BE(len, 2) }
    else { head = Buffer.alloc(10); head[0] = 0x80 | opcode; head[1] = 127; head.writeBigUInt64BE(BigInt(len), 2) }
    return Buffer.concat([head, payload])
  }
  function wsSend(client, opcode, data) {
    if (!client || client.closed || client.socket.destroyed) return false
    try { client.socket.write(wsEncode(opcode, Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8'))); return true } catch { wsCleanup(client); return false }
  }
  function wsCleanup(client) {
    if (!client || client.closed) return
    client.closed = true
    if (client.pingTimer) clearInterval(client.pingTimer)
    wsClients.delete(client)
  }
  function wsClose(client, code = 1000) {
    if (!client || client.closed) return
    try { const b = Buffer.alloc(2); b.writeUInt16BE(code, 0); client.socket.write(wsEncode(0x8, b)) } catch { /* already gone */ }
    const sock = client.socket
    wsCleanup(client)
    try { sock.end() } catch { /* already gone */ }
  }
  function broadcast(obj) {
    const text = JSON.stringify(obj)
    for (const c of [...wsClients]) wsSend(c, 0x1, text)
  }
  function wsOnText(client, text) {
    client.alive = Date.now()
    if (text.length > MAX_WS_FRAME) return
    let msg = null
    try { msg = JSON.parse(text) } catch { return }
    if (!plain(msg)) return
    if (msg.type === 'pong') return
    if (msg.type === 'ping') { wsSend(client, 0x1, JSON.stringify({ type: 'pong' })); return }
    // 그 밖의 앱 → 서버 메시지는 조용히 무시한다(작업은 HTTP로만 집는다).
  }
  function wsOnData(client, chunk) {
    if (client.closed) return
    client.alive = Date.now()
    client.buf = Buffer.concat([client.buf, chunk])
    while (!client.closed) {
      const b = client.buf
      if (b.length < 2) return
      const fin = (b[0] & 0x80) !== 0, opcode = b[0] & 0x0f, masked = (b[1] & 0x80) !== 0
      let len = b[1] & 0x7f, off = 2
      if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); off = 4 }
      else if (len === 127) { if (b.length < 10) return; const big = b.readBigUInt64BE(2); if (big > BigInt(MAX_WS_FRAME)) return void wsClose(client, 1009); len = Number(big); off = 10 }
      if (!masked) return void wsClose(client, 1002)   // RFC 6455: 클라이언트 → 서버 프레임은 반드시 마스킹
      if (len > MAX_WS_FRAME) return void wsClose(client, 1009)
      if (b.length < off + 4 + len) return
      const mask = b.subarray(off, off + 4)
      const payload = Buffer.alloc(len)
      for (let i = 0; i < len; i++) payload[i] = b[off + 4 + i] ^ mask[i & 3]
      client.buf = b.subarray(off + 4 + len)
      if (opcode === 0x8) return void wsClose(client, 1000)
      if (opcode === 0x9) { wsSend(client, 0xA, payload); continue }
      if (opcode === 0xA) { client.alive = Date.now(); continue }
      if (opcode === 0x1) {
        if (fin) wsOnText(client, payload.toString('utf8'))
        else client.frag = [payload]
        continue
      }
      if (opcode === 0x2) continue   // 바이너리는 쓰지 않는다
      if (opcode === 0x0 && client.frag) {
        client.frag.push(payload)
        const size = client.frag.reduce((n, x) => n + x.length, 0)
        if (size > MAX_WS_FRAME) { client.frag = null; return void wsClose(client, 1009) }
        if (fin) { const full = Buffer.concat(client.frag); client.frag = null; wsOnText(client, full.toString('utf8')) }
        continue
      }
      return void wsClose(client, 1002)
    }
  }
  /** HTTP 서버의 'upgrade' 이벤트에서 부른다 — /api/phone-use/ws 만 받고 나머지는 즉시 닫는다. */
  function handleUpgrade(req, socket, head) {
    const reject = (code, reason) => {
      try { socket.end(`HTTP/1.1 ${code} ${reason}\r\nConnection: close\r\nCache-Control: no-store\r\nContent-Length: 0\r\n\r\n`) } catch { try { socket.destroy() } catch { /* already gone */ } }
    }
    if (!on) return reject(503, 'Service Unavailable')
    let pathname = ''
    try { pathname = new URL(String(req.url || ''), 'http://x').pathname } catch { /* bad url */ }
    if (pathname !== WS_PATH) return reject(404, 'Not Found')
    if (String(req.method || '').toUpperCase() !== 'GET') return reject(405, 'Method Not Allowed')
    if (String(req.headers.upgrade || '').toLowerCase() !== 'websocket') return reject(400, 'Bad Request')
    // 열쇠는 헤더로만 받는다(Authorization: Bearer 또는 X-Phone-Use-Token) — 쿼리 문자열·쿠키로는 받지 않는다.
    if (!auth(req.headers || {})) return reject(401, 'Unauthorized')
    const wsKey = String(req.headers['sec-websocket-key'] || '').trim()
    if (!/^[A-Za-z0-9+/=]{16,64}$/.test(wsKey)) return reject(400, 'Bad Request')
    const accept = createHash('sha1').update(wsKey + WS_GUID).digest('base64')
    try {
      socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n')
    } catch { try { socket.destroy() } catch { /* already gone */ }; return }
    const client = { socket, alive: Date.now(), buf: Buffer.alloc(0), frag: null, closed: false, pingTimer: null }
    wsClients.add(client)
    socket.on('data', (d) => wsOnData(client, d))
    socket.on('close', () => wsCleanup(client))
    socket.on('end', () => wsCleanup(client))
    socket.on('error', () => wsCleanup(client))
    const pingMs = Number(wsPingMs) > 0 ? Number(wsPingMs) : WS_PING_MS
    const deadMs = pingMs * 3
    wsSend(client, 0x1, JSON.stringify({ type: 'ping' }))   // 연결 직후 한 번
    client.pingTimer = setInterval(() => {
      if (Date.now() - client.alive > deadMs) return void wsClose(client, 1001)
      wsSend(client, 0x1, JSON.stringify({ type: 'ping' }))
    }, pingMs)
    client.pingTimer.unref?.()
    if (head && head.length) wsOnData(client, head)
  }

  // ── 보기 ──────────────────────────────────────────────────────────────
  function publicTask(t, { image = true } = {}) {
    const img = t.image
      ? (image === false
        ? { mime: t.image.mime, w: t.image.w ?? null, h: t.image.h ?? null, bytes: t.image.bytes ?? null, at: t.image.at || null, stepIndex: t.image.stepIndex ?? null }
        : { mime: t.image.mime, b64: t.image.b64, w: t.image.w ?? null, h: t.image.h ?? null, bytes: t.image.bytes ?? null, at: t.image.at || null, stepIndex: t.image.stepIndex ?? null })
      : null
    return {
      id: t.id, title: t.title, by: t.by, steps: t.steps, status: t.status, approval: t.approval,
      createdAt: t.createdAt, expiresAt: t.expiresAt, claimedAt: t.claimedAt, device: t.device,
      updatedAt: t.updatedAt, finishedAt: t.finishedAt, stepIndex: t.stepIndex, progress: t.progress,
      results: t.results, summary: t.summary, error: t.error, note: t.note, image: img,
    }
  }

  // ── 1) 넣기 (방 주인) ─────────────────────────────────────────────────
  function enqueue(body) {
    guard()
    const nowAt = nowMs()
    const changed = sweep(nowAt)
    if (!plain(body)) throw fail(400, 'phone_use_invalid', '본문은 JSON 객체여야 합니다')
    const title = trimmed(body.title, MAX_TITLE)
    if (!title) throw fail(400, 'phone_use_invalid', `title은 1~${MAX_TITLE}자 문자열이어야 합니다`)
    if (body.by !== undefined && body.by !== null && (typeof body.by !== 'string' || body.by.trim().length > 40)) throw fail(400, 'phone_use_invalid', 'by는 40자 이하의 문자열이어야 합니다')
    let bodyPkg = null
    if (body.pkg !== undefined) {
      if (!validPackageName(body.pkg)) throw fail(400, 'phone_use_invalid', 'pkg가 올바른 패키지명이 아닙니다(예: com.coupang.mobile)')
      bodyPkg = body.pkg
    }
    if (!Array.isArray(body.steps) || body.steps.length < 1 || body.steps.length > MAX_STEPS) throw fail(400, 'phone_use_step_invalid', `steps는 1~${MAX_STEPS}개 배열이어야 합니다`)
    const steps = body.steps.map(normalizeStep)
    // 허용 앱 화이트리스트 자동 통과: tap_text·tap_xy 단계가 autoApprove:true 이고(또는 pkg가 autoApprovePackages에 포함),
    // 금융·결제·설정 denylist에 걸리지 않을 때만 step.autoApprove = true 를 내려 보낸다.
    for (const st of steps) {
      if (!APPROVAL_ACTIONS.includes(st.action)) continue
      const pkg = st.pkg || bodyPkg
      if (pkg && isDeniedPackage(pkg)) { delete st.autoApprove; continue }
      const white = !!pkg && matchesAutoApprove(pkg, autoApprovePackages)
      if (st.autoApprove === true || white) st.autoApprove = true
      else delete st.autoApprove
    }
    let ttlSec = DEFAULT_TTL_SEC
    if (body.ttlSec !== undefined && body.ttlSec !== null) {
      if (typeof body.ttlSec !== 'number' || !Number.isFinite(body.ttlSec) || body.ttlSec <= 0) throw fail(400, 'phone_use_invalid', 'ttlSec는 0보다 큰 숫자여야 합니다')
      ttlSec = Math.max(MIN_TTL_SEC, Math.min(MAX_TTL_SEC, body.ttlSec))
    }
    if (tasks.filter((t) => ACTIVE.includes(t.status)).length >= MAX_ACTIVE) {
      if (changed) save()
      throw fail(409, 'phone_use_queue_full', `대기 중인 작업이 ${MAX_ACTIVE}건이라 더 넣을 수 없습니다`)
    }
    let id = ''
    do { id = 'pu_' + randomBytes(6).toString('hex') } while (find(id))
    const t = {
      id, title, by: typeof body.by === 'string' && body.by.trim() ? body.by.trim() : null, steps,
      status: 'queued', approval: null, createdAt: iso(nowAt), expiresAt: iso(nowAt + ttlSec * 1000),
      claimedAt: null, device: null, updatedAt: iso(nowAt), finishedAt: null, stepIndex: null,
      progress: null, results: [], image: null, summary: null, error: null, note: null,
    }
    tasks.push(t); save()
    broadcast({ type: 'task_ready', taskId: t.id })
    return { ok: true, id: t.id, status: 'queued', expiresAt: t.expiresAt, serverAt: iso(nowAt), steps: t.steps }
  }

  // ── 2) 집기 (폰 전용 열쇠) ────────────────────────────────────────────
  function next({ device } = {}) {
    guard()
    const nowAt = nowMs()
    let changed = sweep(nowAt)
    const dev = typeof device === 'string' && device.trim() ? device.trim().slice(0, 40) : null
    const t = tasks.find((x) => x.status === 'queued' && ms(x.expiresAt) > nowAt)
    if (t) {
      t.status = 'claimed'; t.claimedAt = iso(nowAt); t.device = dev; t.approval = null; t.updatedAt = iso(nowAt)
      changed = true
    }
    if (changed) save()
    return { ok: true, task: t ? publicTask(t) : null, serverAt: iso(nowAt) }
  }

  // ── 3) 결과 보고 (폰 전용 열쇠) ───────────────────────────────────────
  function result(body) {
    guard()
    const nowAt = nowMs()
    const swept = sweep(nowAt)
    if (!plain(body)) { if (swept) save(); throw fail(400, 'phone_use_invalid', '본문은 JSON 객체여야 합니다') }
    const t = find(body.id)
    if (!t) { if (swept) save(); throw fail(404, 'phone_use_not_found', '없는 작업입니다') }
    const st = typeof body.status === 'string' ? body.status : ''
    if (!RESULT_STATUS.includes(st)) { if (swept) save(); throw fail(400, 'phone_use_invalid', 'status는 step·awaiting_approval·done·failed·denied 중 하나여야 합니다') }
    const at = iso(nowAt)

    const checkStepIndex = () => {
      if (!isInt(body.stepIndex) || body.stepIndex < 0 || body.stepIndex >= t.steps.length) throw fail(400, 'phone_use_step_invalid', `stepIndex는 0~${t.steps.length - 1} 사이의 정수여야 합니다`)
      return body.stepIndex
    }
    const cleanStr = (v, max, name) => {
      if (v === undefined || v === null) return null
      if (typeof v !== 'string') throw fail(400, 'phone_use_invalid', `${name}는 문자열이어야 합니다`)
      return v.slice(0, max)
    }
    const tool = cleanStr(body.tool, 40, 'tool'), short = cleanStr(body.short, 200, 'short')
    const error = cleanStr(body.error, 300, 'error'), summary = cleanStr(body.summary, 500, 'summary')
    if (body.ok !== undefined && typeof body.ok !== 'boolean') throw fail(400, 'phone_use_invalid', 'ok는 true/false여야 합니다')
    let data
    if (body.data !== undefined) {
      try { if (Buffer.byteLength(JSON.stringify(body.data)) > MAX_DATA_BYTES) throw 0 } catch { if (swept) save(); throw fail(413, 'phone_use_too_large', `data가 너무 큽니다(상한 ${MAX_DATA_BYTES}바이트)`) }
      data = body.data
    }
    let image = null
    if (body.image !== undefined && body.image !== null) image = cleanImage(body.image)

    const finish = (out) => { t.updatedAt = at; save(); return out }
    const noteResult = (stepIndex, resStatus) => {
      if (stepIndex !== null) t.stepIndex = stepIndex
      const auto = stepIndex !== null && stepIndex >= 0 && t.steps[stepIndex] && t.steps[stepIndex].autoApprove === true ? { autoApproved: true } : {}
      t.progress = { stepIndex, status: resStatus, ...(body.ok !== undefined ? { ok: body.ok } : {}), ...(tool ? { tool } : {}), ...(short ? { short } : {}), ...(error ? { error } : {}), ...(summary ? { summary } : {}), ...auto, at }
      if (stepIndex !== null) {
        const row = { stepIndex, status: resStatus, ...(body.ok !== undefined ? { ok: body.ok } : {}), ...(tool ? { tool } : {}), ...(short ? { short } : {}), ...(data !== undefined ? { data } : {}), ...(error ? { error } : {}), ...(summary ? { summary } : {}), ...auto, at }
        const k = t.results.findIndex((r) => r.stepIndex === stepIndex)
        if (k >= 0) t.results[k] = row; else t.results.push(row)
        if (t.results.length > MAX_STEPS) t.results.splice(0, t.results.length - MAX_STEPS)
      }
      if (image) t.image = { ...image, at, stepIndex: stepIndex ?? null }
    }

    // 승인 대기: 폰이 tap_text·tap_xy 단계에서 멈추고 주인 승인을 묻는다(같은 요청을 다시 보내면 현재 승인 상태를 돌려준다)
    if (st === 'awaiting_approval') {
      const si = checkStepIndex()
      if (!needsApproval(t.steps[si])) { if (swept) save(); throw fail(400, 'phone_use_step_invalid', 'awaiting_approval은 tap_text·tap_xy 단계에서만 됩니다') }
      if (t.approval === 'denied') { if (swept) save(); return { ok: true, id: t.id, status: 'awaiting_approval', approval: 'denied' } }
      if (t.approval === 'approved' && t.stepIndex === si) { if (swept) save(); return { ok: true, id: t.id, status: 'awaiting_approval', approval: 'approved' } }
      // 화이트리스트 자동 통과 단계(autoApprove:true): 구버전 앱이 아직 awaiting_approval을 물어도 바로 approved로 답한다.
      if (t.steps[si].autoApprove === true && t.status === 'claimed' && t.approval == null) {
        t.approval = 'approved'; noteResult(si, st)
        return finish({ ok: true, id: t.id, status: 'awaiting_approval', approval: 'approved' })
      }
      if (t.status === 'awaiting_approval' && t.stepIndex === si) { if (swept) save(); return { ok: true, id: t.id, status: 'awaiting_approval', approval: 'pending' } }
      if (t.status !== 'claimed') {
        if (swept) save()
        if (t.status === 'awaiting_approval') throw fail(409, 'phone_use_state', '이미 다른 단계에서 승인을 기다리는 중입니다')
        throw fail(409, t.status === 'expired' ? 'phone_use_expired' : 'phone_use_finished', `지금 상태(${t.status})에서는 승인을 기다릴 수 없습니다`)
      }
      t.status = 'awaiting_approval'; t.approval = 'pending'
      noteResult(si, st)
      return finish({ ok: true, id: t.id, status: 'awaiting_approval', approval: 'pending' })
    }

    // 이미 끝난 작업(만료 포함)
    if (t.status === 'expired') { if (swept) save(); throw fail(409, 'phone_use_expired', '만료된 작업입니다') }
    if (TERMINAL.includes(t.status)) {
      if (swept) save()
      if (t.status === st) return { ok: true, id: t.id, status: t.status }   // 같은 결과를 다시 보낸 중복 요청은 그대로 성공
      throw fail(409, 'phone_use_finished', `이미 끝난 작업입니다(${t.status})`)
    }
    if (t.status === 'queued') { if (swept) save(); throw fail(409, 'phone_use_state', '아직 폰이 집어가지 않은 작업입니다(queued)') }
    if (t.status === 'awaiting_approval' && t.approval === 'pending') { if (swept) save(); throw fail(409, 'phone_use_state', '주인 승인을 기다리는 중입니다') }
    if (t.approval === 'denied' && st !== 'denied') { if (swept) save(); throw fail(409, 'phone_use_state', '주인이 거부한 작업입니다') }

    // t.status === 'claimed'
    if (st === 'step') {
      const si = checkStepIndex()
      // tap_text·tap_xy 단계는 주인이 그 단계를 승인(approval: approved)했을 때만 실행 결과를 받는다.
      // 단 step.autoApprove === true(허용 앱 화이트리스트 자동 통과)인 단계는 승인 왕복 없이 받는다.
      const autoOK = needsApproval(t.steps[si]) && t.steps[si].autoApprove === true
      if (needsApproval(t.steps[si]) && !autoOK && !(t.approval === 'approved' && t.stepIndex === si)) {
        if (swept) save()
        throw fail(409, 'phone_use_approval_required', 'tap_text·tap_xy 단계는 주인 승인을 받아야 진행할 수 있습니다')
      }
      noteResult(si, st)
      t.status = 'claimed'; t.approval = null
      return finish({ ok: true, id: t.id, status: 'claimed' })
    }
    const si = body.stepIndex === undefined || body.stepIndex === null ? null : checkStepIndex()
    if (st === 'done') {
      t.status = 'done'; t.approval = null; t.finishedAt = at
      noteResult(si, st)
      if (summary !== null) t.summary = summary
      return finish({ ok: true, id: t.id, status: 'done' })
    }
    if (st === 'failed') {
      t.status = 'failed'; t.approval = null; t.finishedAt = at
      noteResult(si, st)
      if (error !== null) t.error = error
      return finish({ ok: true, id: t.id, status: 'failed' })
    }
    // denied (폰이 거부로 끝냄)
    t.status = 'denied'; t.approval = 'denied'; t.finishedAt = at
    noteResult(si, st)
    return finish({ ok: true, id: t.id, status: 'denied' })
  }

  // ── 4) 승인 (방 주인) ────────────────────────────────────────────────
  function approve(body) {
    guard()
    const nowAt = nowMs()
    const swept = sweep(nowAt)
    if (!plain(body)) { if (swept) save(); throw fail(400, 'phone_use_invalid', '본문은 JSON 객체여야 합니다') }
    const t = find(body.id)
    if (!t) { if (swept) save(); throw fail(404, 'phone_use_not_found', '없는 작업입니다') }
    if (typeof body.approve !== 'boolean') { if (swept) save(); throw fail(400, 'phone_use_invalid', 'approve는 true/false여야 합니다') }
    if (body.note !== undefined && body.note !== null && typeof body.note !== 'string') { if (swept) save(); throw fail(400, 'phone_use_invalid', 'note는 문자열이어야 합니다') }
    const note = typeof body.note === 'string' && body.note.trim() ? body.note.trim().slice(0, 200) : null
    const at = iso(nowAt)
    if (t.status === 'awaiting_approval') {
      if (body.approve) {
        t.status = 'claimed'; t.approval = 'approved'; if (note) t.note = note; t.updatedAt = at; save()
        broadcast({ type: 'approval_updated', taskId: t.id, decision: 'approved' })
        return { ok: true, id: t.id, status: 'claimed', approval: 'approved' }
      }
      t.status = 'denied'; t.approval = 'denied'; t.finishedAt = at; if (note) t.note = note; t.updatedAt = at; save()
      broadcast({ type: 'approval_updated', taskId: t.id, decision: 'denied' })
      return { ok: true, id: t.id, status: 'denied', approval: 'denied' }
    }
    if ((t.status === 'queued' || t.status === 'claimed') && body.approve === false) {
      t.status = 'cancelled'; t.approval = null; t.finishedAt = at; if (note) t.note = note; t.updatedAt = at; save()
      return { ok: true, id: t.id, status: 'cancelled' }
    }
    if (swept) save()
    throw fail(409, 'phone_use_not_waiting', `승인을 기다리는 작업이 아닙니다(${t.status})`)
  }

  // ── 5) 허용 앱 화이트리스트 설정 (방 주인) ────────────────────────────
  function config() {
    guard()
    return { ok: true, autoApprovePackages: [...autoApprovePackages], denyPatterns: [...DENY_PACKAGES] }
  }
  function setConfig(body) {
    guard()
    if (!plain(body)) throw fail(400, 'phone_use_invalid', '본문은 JSON 객체여야 합니다')
    if (!Array.isArray(body.autoApprovePackages)) throw fail(400, 'phone_use_invalid', 'autoApprovePackages는 문자열 배열이어야 합니다')
    if (body.autoApprovePackages.length > MAX_AUTO_APPROVE_PACKAGES) throw fail(400, 'phone_use_config_invalid', `autoApprovePackages는 ${MAX_AUTO_APPROVE_PACKAGES}개 이하여야 합니다`)
    const out = []
    for (const raw of body.autoApprovePackages) {
      const e = packageEntry(raw)
      if (!e) throw fail(400, 'phone_use_config_invalid', 'autoApprovePackages 항목은 패키지명(com.example.app) 또는 접두어(com.example.*)여야 합니다')
      if (DENY_PACKAGES.some((d) => { const de = packageEntry(d); return !!de && patternsOverlap(e, de) })) {
        throw fail(400, 'phone_use_autoapprove_denied', `금융·결제·설정 패키지는 허용 앱에 넣을 수 없습니다: ${e.text}`)
      }
      if (!out.includes(e.text)) out.push(e.text)
    }
    autoApprovePackages = out
    save()
    return { ok: true, autoApprovePackages: [...autoApprovePackages] }
  }

  // ── 6) 상태 보기 (방 주인 또는 폰 전용 열쇠) ─────────────────────────
  function status({ id, image = true } = {}) {
    guard()
    const nowAt = nowMs()
    const changed = sweep(nowAt)
    const at = iso(nowAt)
    if (id) {
      const t = find(id)
      if (!t) { if (changed) save(); throw fail(404, 'phone_use_not_found', '없는 작업입니다') }
      if (changed) save()
      return { ok: true, version: PHONE_USE_VERSION, serverAt: at, wsConnected: wsClients.size > 0, task: publicTask(t, { image: image !== false }) }
    }
    if (changed) save()
    const counts = Object.fromEntries(ALL_STATUS.map((s) => [s, 0]))
    for (const t of tasks) counts[t.status] = (counts[t.status] || 0) + 1
    counts.total = tasks.length
    // 진행 중 하나: 승인 대기 → 실행 중 → 대기 순(같은 상태면 오래된 것)
    const active = ['awaiting_approval', 'claimed', 'queued'].map((s) => tasks.find((t) => t.status === s)).find(Boolean) || null
    const last = tasks.filter((t) => TERMINAL.includes(t.status))
      .sort((a, b) => ms(b.finishedAt || b.updatedAt) - ms(a.finishedAt || a.updatedAt))[0] || null
    return {
      ok: true, version: PHONE_USE_VERSION, serverAt: at, wsConnected: wsClients.size > 0, counts,
      active: active ? { id: active.id, status: active.status, title: active.title } : null,
      last: last ? { id: last.id, status: last.status, title: last.title, summary: last.summary, error: last.error, finishedAt: last.finishedAt } : null,
    }
  }

  return {
    get on() { return on },
    get offCode() { return offCode },
    get wsConnected() { return wsClients.size > 0 },
    offMessage, auth, enqueue, next, result, approve, status, config, setConfig, handleUpgrade,
    version: PHONE_USE_VERSION,
    limits: {
      maxBody: MAX_BODY_BYTES, maxActive: MAX_ACTIVE, maxSteps: MAX_STEPS, maxFinished: MAX_FINISHED,
      maxImageBytes: MAX_IMAGE_BYTES, maxImageB64: MAX_IMAGE_B64, maxFileBytes: MAX_FILE_BYTES,
    },
    actions: ACTIONS, approvalActions: APPROVAL_ACTIONS, forbiddenActions: FORBIDDEN_ACTIONS,
  }
}
