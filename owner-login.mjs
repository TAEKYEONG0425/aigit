// 방 주인 로그인(12-09): Tailscale 없이 공개 HTTPS 도메인(오라클 클라우드 + 리버스 프록시)으로 대화방에 들어올 때 쓰는 방 주인 인증.
// - 지금까지 바깥에서 들어오는 길은 ① Tailscale serve(tailnet 안) ② SSH 역방향 통로(127.0.0.1) ③ `?k=` 열쇠 링크뿐이었다.
//   여기에 ④ 비밀번호 로그인 세션 쿠키 ⑤ 다른 컴퓨터용 QR 로그인을 더한다.
// - 지키는 것:
//    · 비밀번호는 scrypt 해시만 저장한다(평문·복호화 가능한 값 없음). 방 주인 열쇠(48자 hex)를 비밀번호 자리에 넣어도 된다.
//    · 세션은 무작위 256비트 값의 sha256 해시만 저장하고, 쿠키는 HttpOnly·Secure·SameSite=Lax.
//      (Lax여야 카메라 앱으로 QR 링크를 열 때(다른 사이트에서 온 최상위 이동) 로그인된 폰의 쿠키가 실려 온다. Strict면 매번 비밀번호를 물어야 한다)
//    · QR 챌린지는 3분 만료·1회용. 승인은 이미 로그인된 기기(세션 쿠키)나 비밀번호로만 된다. QR을 본 사람만 승인할 수 있게 비밀 조각을 링크에 넣는다.
//    · 세션·챌린지 값은 응답 본문·로그에 남기지 않는다(챌린지 비밀 조각은 만든 브라우저에만 돌려준다).
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomBytes, scrypt, scryptSync, timingSafeEqual } from 'node:crypto'
import { createRequire } from 'node:module'

export const OWNER_COOKIE = 'ag_owner_s'
const SESSION_MS = 30 * 86400e3   // 30일
const MAX_SESSIONS = 10
const MIN_PASS = 8
const sha = (s) => createHash('sha256').update(String(s)).digest('hex')
const eq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y) }
const scryptAsync = (pass, salt) => new Promise((ok, no) => scrypt(String(pass).slice(0, 200), salt, 32, (e, k) => (e ? no(e) : ok(k))))

// QR 그림(설정 화면·손님 화면과 같은 vendor qrcode-generator)
export function qrSvg(text) {
  const qrcode = createRequire(import.meta.url)('./vendor/qrcode-generator/qrcode.cjs')
  const q = qrcode(0, 'M'); q.addData(text); q.make()
  return q.createSvgTag({ cellSize: 5, margin: 2, scalable: true })
}

export const cookieOf = (header) => { const m = /(?:^|;\s*)ag_owner_s=([A-Za-z0-9_-]{20,120})/.exec(String(header || '')); return m ? m[1] : '' }
export const cookieSet = (token) => `${OWNER_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${Math.floor(SESSION_MS / 1000)}`
export const cookieClear = () => `${OWNER_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`

export function ownerAuth({ HOME, OWNER, now = Date.now, ttlSecs = Number(process.env.AGENTTALK_QR_TTL_SECS) || 180, maxChallenges = 40 } = {}) {
  const F = path.join(HOME, 'owner-login.json')
  const read = () => {
    try { const c = JSON.parse(fs.readFileSync(F, 'utf8')); return { v: 1, salt: '', hash: '', sessions: [], ...c, sessions: Array.isArray(c.sessions) ? c.sessions : [] } }
    catch { return { v: 1, salt: '', hash: '', sessions: [] } }
  }
  const write = (c) => { fs.mkdirSync(HOME, { recursive: true, mode: 0o700 }); fs.writeFileSync(F + '.tmp', JSON.stringify(c), { mode: 0o600 }); fs.renameSync(F + '.tmp', F) }
  const challenges = new Map()   // id -> { secret, at, exp, state, ua, ip }   값은 메모리에만 둔다(서버를 다시 띄우면 QR은 새로 만들어야 한다)

  // 만료된 챌린지는 잠시 남겨 둔다(화면이 「만료됨」을 알아보게). 1시간이 지나면 지운다
  const sweep = () => { const t = now(); for (const [id, c] of challenges) if (t - c.at > 3600e3) challenges.delete(id) }

  function state(id, secret) {
    sweep()
    const c = challenges.get(String(id || ''))
    if (!c) return { state: 'unknown' }
    if (!eq(sha(String(secret || '')), sha(c.secret))) return { state: 'unknown' }   // 비밀 조각이 다르면 있는지조차 알려 주지 않는다
    if (c.exp <= now()) return { state: 'expired' }
    return { state: c.state }
  }

  const login = (ua = '') => {
    const c = read(), t = randomBytes(32).toString('base64url'), at = now()
    c.sessions = [...c.sessions.filter((s) => s.exp > at), { h: sha(t), at, exp: at + SESSION_MS, ua: String(ua || '').slice(0, 120) }].slice(-MAX_SESSIONS)
    write(c); return t
  }
  const who = (tok) => { if (!tok) return null; const at = now(), s = read().sessions.find((x) => x.h === sha(tok) && x.exp > at); return s ? { at: s.at, exp: s.exp } : null }
  const logout = (tok) => { if (!tok) return; const c = read(), h = sha(tok); c.sessions = c.sessions.filter((s) => s.h !== h); write(c) }

  return {
    cookieOf, cookieSet, cookieClear, login, who, logout,
    status() { const c = read(); return { hasPass: !!(c.hash && c.salt), sessions: c.sessions.filter((s) => s.exp > now()).length, updatedAt: c.updatedAt || null } },
    // 비밀번호 정하기·바꾸기: 해시만 남기고, 정한 시각을 적는다. 기존 기기 세션은 그대로 둔다(모두 끊으려면 logoutAll)
    setPass(pass) {
      const p = String(pass || '')
      if (p.length < MIN_PASS) throw Object.assign(new Error(`비밀번호는 ${MIN_PASS}자 이상으로 정해 주세요`), { c: 400 })
      if (p.length > 200) throw Object.assign(new Error('비밀번호가 너무 깁니다'), { c: 400 })
      if (/^[0-9a-f]{48}$/.test(p)) throw Object.assign(new Error('방 주인 열쇠와 같은 값은 비밀번호로 쓸 수 없습니다'), { c: 400 })
      const c = read(); c.salt = randomBytes(16).toString('hex'); c.hash = scryptSync(p, c.salt, 32).toString('hex'); c.updatedAt = now(); write(c)
      return { hasPass: true }
    },
    // 비밀번호 또는 방 주인 열쇠. 비밀번호가 없어도 대조 시간이 같도록 빈 해시로 계산한다
    async checkSecret(secret) {
      const s = String(secret || '').trim()
      if (!s) return false
      if (OWNER && eq(s, OWNER)) return true
      const c = read()
      const salt = c.salt || '00'.repeat(16)
      const h = await scryptAsync(s, salt)
      return !!(c.hash && c.salt) && eq(h.toString('hex'), c.hash)
    },
    logoutAll() { const c = read(); c.sessions = []; write(c) },

    // 앱 내장 WebView(금콩 앱 등)용 세션(12-22). 방 주인 열쇠 헤더로 요청한 앱에만 발급한다.
    // 같은 기기 표식(client)의 옛 세션은 지워 10개 세션 한도를 잡아먹지 않게 한다.
    // 쿠키에 넣을 세션 값 그 자체이므로 응답 본문 밖(로그·파일)에는 남기지 않는다.
    appSession(client = '') {
      const clean = String(client || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32)
      const ua = 'app-webview:' + (clean || 'unknown')
      const c = read(), t = randomBytes(32).toString('base64url'), at = now()
      c.sessions = [...c.sessions.filter((s) => s.exp > at && s.ua !== ua), { h: sha(t), at, exp: at + SESSION_MS, ua }].slice(-MAX_SESSIONS)
      write(c)
      return { token: t, maxAge: Math.floor(SESSION_MS / 1000), expiresAt: at + SESSION_MS }
    },

    // ── QR 로그인 ─────────────────────────────────────────────
    // 만든 브라우저에만 id·secret을 돌려준다. QR에는 승인 주소(비밀 조각 포함)를 넣는다
    newQr({ origin, ua = '', ip = '' } = {}) {
      sweep()
      const base = String(origin || '').replace(/\/+$/, '')
      if (!/^https?:\/\/[^\s/]+$/.test(base)) throw new Error('승인 주소를 만들 수 없습니다')
      if (challenges.size >= maxChallenges) { const oldest = [...challenges.entries()].sort((a, b) => a[1].at - b[1].at)[0]; if (oldest) challenges.delete(oldest[0]) }
      const id = randomBytes(9).toString('hex'), secret = randomBytes(32).toString('base64url'), at = now(), exp = at + ttlSecs * 1000
      challenges.set(id, { secret, at, exp, state: 'pending', ua: String(ua || '').slice(0, 120), ip: String(ip || '').slice(0, 60) })
      const url = `${base}/login/approve?id=${id}&s=${secret}`
      return { id, secret, url, svg: qrSvg(url), ttl: Math.max(1, Math.round((exp - at) / 1000)), at, exp }
    },
    // 승인 화면에 보여 줄 것: 만료·사용 여부와, 누가 요청했는지(브라우저·IP·시각)
    inspect(id, secret) {
      const st = state(id, secret)
      if (st.state !== 'pending' && st.state !== 'approved') return st
      const c = challenges.get(String(id))
      return { state: st.state, ua: c.ua, ip: c.ip, at: c.at, exp: c.exp }
    },
    approve(id, secret) {
      const st = state(id, secret); if (st.state !== 'pending') return false
      const c = challenges.get(String(id)); c.state = 'approved'; c.approvedAt = now(); return true
    },
    cancel(id, secret) { const st = state(id, secret); if (st.state === 'unknown') return false; challenges.delete(String(id)); return true },
    // 승인된 챌린지를 세션으로 바꾼다. 한 번만: 바꾸는 즉시 챌린지를 지운다
    take(id, secret) {
      const st = state(id, secret); if (st.state !== 'approved') return { state: st.state }
      challenges.delete(String(id))
      return { state: 'approved', token: login('QR 로그인') }
    },
    state,
  }
}
