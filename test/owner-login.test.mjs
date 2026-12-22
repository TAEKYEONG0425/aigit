// 방 주인 로그인·QR 로그인(12-09) 시험.
// 1) 단위: 비밀번호 해시·세션·QR 챌린지(만료·1회용·비밀 조각)
// 2) 통합: 실제 서버를 띄워 ①공개 HTTPS 도메인(Host 헤더)에서 미인증 접근 차단·로그인 화면 ②열쇠·?k= 하위 호환
//    ③비밀번호 로그인 세션 쿠키 ④QR 승인 흐름 ⑤설정 API
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { spawn } from 'node:child_process'
import { ownerAuth } from '../owner-login.mjs'

const D = path.resolve(import.meta.dirname, '..')
const nap = (ms) => new Promise((k) => setTimeout(k, ms))
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aigit-o-'))

// ── 단위: 비밀번호·세션 ─────────────────────────────────────────────
test('방 주인 로그인: 비밀번호는 해시만, 세션은 해시만 저장하고 쿠키 값은 다시 못 읽는다', async () => {
  const H = tmp(), OWNER = 'a'.repeat(48), OA = ownerAuth({ HOME: H, OWNER })
  assert.equal(OA.status().hasPass, false)
  assert.equal((await OA.checkSecret(OWNER)), true)          // 열쇠는 언제나 통한다
  assert.equal((await OA.checkSecret('')), false)
  OA.setPass('귤콩-비밀번호-1234')
  assert.equal(OA.status().hasPass, true)
  assert.equal(await OA.checkSecret('귤콩-비밀번호-1234'), true)
  assert.equal(await OA.checkSecret('귤콩-비밀번호-123'), false)
  const file = fs.readFileSync(path.join(H, 'owner-login.json'), 'utf8')
  assert.ok(!file.includes('귤콩-비밀번호-1234'), '평문 비밀번호가 파일에 없다')
  assert.equal(fs.statSync(path.join(H, 'owner-login.json')).mode & 0o777, 0o600)
  assert.throws(() => OA.setPass('짧음'), /8자/)
  assert.throws(() => OA.setPass(OWNER), /열쇠/)

  const t = OA.login('UA-1')
  assert.match(t, /^[A-Za-z0-9_-]{40,}$/)
  assert.ok(OA.who(t))
  assert.ok(!fs.readFileSync(path.join(H, 'owner-login.json'), 'utf8').includes(t), '세션 값도 해시만 남는다')
  assert.equal(OA.who(t + 'x'), null)
  OA.logout(t); assert.equal(OA.who(t), null)
  const t2 = OA.login(); OA.logoutAll(); assert.equal(OA.who(t2), null)
})

test('방 주인 로그인: 세션은 30일이 지나면 만료된다', () => {
  const H = tmp(), t0 = 1_700_000_000_000
  let clock = t0
  const OA = ownerAuth({ HOME: H, OWNER: 'b'.repeat(48), now: () => clock })
  const t = OA.login()
  assert.ok(OA.who(t))
  clock = t0 + 29 * 86400e3; assert.ok(OA.who(t))
  clock = t0 + 31 * 86400e3; assert.equal(OA.who(t), null)
})

test('앱 WebView 세션(12-22): 같은 기기 표식은 하나만 남기고 브라우저 세션은 건드리지 않는다', () => {
  const H = tmp(), OA = ownerAuth({ HOME: H, OWNER: 'd'.repeat(48) })
  const a = OA.appSession('phoneA')
  assert.match(a.token, /^[A-Za-z0-9_-]{40,}$/)
  assert.ok(OA.who(a.token))
  assert.equal(a.maxAge, 30 * 86400)
  const other = OA.login('iPhone Safari')
  const a2 = OA.appSession('phoneA')            // 같은 기기의 새 세션 → 옛 세션(a)은 정리
  assert.equal(OA.who(a.token), null)
  assert.ok(OA.who(a2.token)); assert.ok(OA.who(other))
  assert.equal(OA.status().sessions, 2)         // phoneA 하나 + 브라우저 하나
  const b = OA.appSession('phoneB')
  assert.ok(OA.who(b.token)); assert.ok(OA.who(a2.token)); assert.equal(OA.status().sessions, 3)
  assert.ok(!fs.readFileSync(path.join(H, 'owner-login.json'), 'utf8').includes(a2.token), '세션 값은 해시만 남는다')
})

// ── 단위: QR 챌린지 ────────────────────────────────────────────────
test('QR 챌린지: 3분 만료·1회용·비밀 조각이 맞아야 승인·수령', () => {
  const H = tmp(), t0 = 1_700_000_000_000
  let clock = t0
  const OA = ownerAuth({ HOME: H, OWNER: 'c'.repeat(48), ttlSecs: 180, now: () => clock })
  const c = OA.newQr({ origin: 'https://aigit.example.com', ua: 'iPhone Safari', ip: '1.2.3.4' })
  assert.match(c.id, /^[0-9a-f]{18}$/)
  assert.match(c.url, /^https:\/\/aigit\.example\.com\/login\/approve\?id=[0-9a-f]{18}&s=[A-Za-z0-9_-]{40,}$/)
  assert.match(c.svg, /^<svg/)
  assert.equal(OA.inspect(c.id, c.secret).state, 'pending')
  assert.equal(OA.inspect(c.id, 'x').state, 'unknown')        // 비밀 조각이 틀리면 있는지도 알려 주지 않는다
  assert.deepEqual(OA.take(c.id, c.secret), { state: 'pending' })   // 승인 전에는 세션이 안 나온다
  assert.equal(OA.approve(c.id, 'x'), false)
  assert.equal(OA.approve(c.id, c.secret), true)
  const got = OA.take(c.id, c.secret)
  assert.equal(got.state, 'approved'); assert.match(got.token, /^[A-Za-z0-9_-]{40,}$/)
  assert.ok(OA.who(got.token))
  assert.deepEqual(OA.take(c.id, c.secret), { state: 'unknown' })   // 한 번만: 두 번째는 없다
  const c2 = OA.newQr({ origin: 'https://aigit.example.com' })
  assert.equal(OA.cancel(c2.id, c2.secret), true)
  assert.equal(OA.inspect(c2.id, c2.secret).state, 'unknown')
  const c3 = OA.newQr({ origin: 'https://aigit.example.com' })
  clock = t0 + 181e3
  assert.equal(OA.inspect(c3.id, c3.secret).state, 'expired')
  assert.equal(OA.approve(c3.id, c3.secret), false)
  assert.throws(() => OA.newQr({ origin: 'javascript:alert(1)' }), /승인 주소/)
})

// ── 통합: 서버 ─────────────────────────────────────────────────────
// Host 헤더를 바꿔야 해서 fetch 대신 http.request를 쓴다(undici는 Host를 무시한다)
function req(port, { method = 'GET', path: p = '/', host, headers = {}, body } = {}) {
  return new Promise((ok, no) => {
    const h = { ...headers }; if (host) h.host = host
    const r = http.request({ port, host: '127.0.0.1', method, path: p, headers: h }, (s) => {
      let t = ''; s.setEncoding('utf8'); s.on('data', (d) => (t += d)); s.on('end', () => ok({ status: s.statusCode, headers: s.headers, text: t, json: (() => { try { return JSON.parse(t) } catch { return null } })() }))
    })
    r.on('error', no); if (body != null) r.write(body); r.end()
  })
}
const form = (o) => new URLSearchParams(o).toString()
const cookieFrom = (r) => String((r.headers['set-cookie'] || [])[0] || '').split(';')[0]

test('방 주인 로그인: 공개 도메인에서 미인증 차단·로그인 화면·열쇠 하위 호환·비밀번호 쿠키·QR 승인', { timeout: 120000 }, async () => {
  const H = tmp(), PORT = Number(process.env.AIGIT_T_PORT || 48993), EXT = 'aigit.example.com'
  const sv = spawn('node', [path.join(D, 'server.mjs')], { env: { ...process.env, AGENTTALK_HOME: H, AGENTTALK_NO_OFFICE: '1', AGENTTALK_NO_AUTOUPDATE: '1', AGENTTALK_LOCAL_PEERS: 'python', AGENTTALK_PORT: String(PORT), AGENTTALK_QR_TTL_SECS: '180' }, stdio: 'ignore' })
  try {
    for (let i = 0; i < 100; i++) { try { await req(PORT, { path: '/api/hello' }); break } catch { await nap(100) } }
    const OWN = fs.readFileSync(path.join(H, 'owner.token'), 'utf8').trim()
    const ext = (o = {}) => req(PORT, { ...o, host: EXT })

    // 1) 공개 도메인 + 미인증: 대화방 화면·API는 막고, 로그인 화면으로 보낸다
    let r = await ext({ path: '/' }); assert.equal(r.status, 303); assert.equal(r.headers.location, '/login')
    r = await ext({ path: '/login' }); assert.equal(r.status, 200)
    assert.match(r.text, /NORR/); assert.match(r.text, /비밀번호/); assert.match(r.text, /QR/)
    assert.equal((await ext({ path: '/api/rooms' })).status, 401)
    assert.equal((await ext({ path: '/api/setup' })).status, 401)
    assert.equal((await ext({ path: '/api/hello' })).status, 401)
    assert.equal((await ext({ path: '/assets/aigit.svg' })).status, 401)
    assert.equal((await ext({ method: 'POST', path: '/api/rooms', body: '{}', headers: { 'content-type': 'application/json' } })).status, 401)

    // 2) 127.0.0.1은 지금 그대로(하위 호환): 화면·hello
    r = await req(PORT, { path: '/' }); assert.equal(r.status, 200); assert.match(r.text, /<html|<!doctype/i)
    assert.equal((await req(PORT, { path: '/api/hello' })).json.app, 'agenttalk')

    // 3) 열쇠 헤더는 공개 도메인에서도 그대로 통한다(플러그인·링콩 앱·스크립트)
    r = await ext({ path: '/api/rooms', headers: { 'x-agenttalk': OWN } }); assert.equal(r.status, 200); assert.ok(Array.isArray(r.json.rooms))
    assert.equal((await ext({ path: '/api/rooms', headers: { 'x-mailbox-key': OWN } })).status, 200)

    // 4) ?k= 열쇠 링크: 세션 쿠키로 바꿔 주고 주소에서 지운다
    r = await ext({ path: `/?k=${OWN}` }); assert.equal(r.status, 303); assert.equal(r.headers.location, '/')
    const ck = cookieFrom(r); assert.match(ck, /^ag_owner_s=[A-Za-z0-9_-]{40,}$/)
    assert.match(String(r.headers['set-cookie']), /HttpOnly/); assert.match(String(r.headers['set-cookie']), /Secure/); assert.match(String(r.headers['set-cookie']), /SameSite=Lax/)
    r = await ext({ path: '/api/rooms', headers: { cookie: ck } }); assert.equal(r.status, 200)
    r = await ext({ path: '/', headers: { cookie: ck } }); assert.equal(r.status, 200); assert.ok(!/name="pass"/.test(r.text))   // 로그인 화면이 아니라 대화방 화면
    assert.equal((await ext({ path: '/api/rooms', headers: { 'x-agenttalk': 'f'.repeat(48) } })).status, 401)   // 틀린 열쇠는 안 된다

    // 4-1) 앱 내장 WebView 세션(12-22): 방 주인 열쇠 헤더로만 발급, 그 쿠키로 /office?embed=1이 열린다
    r = await ext({ method: 'POST', path: '/api/auth/web-session', body: '{}', headers: { 'content-type': 'application/json' } }); assert.equal(r.status, 401)
    r = await ext({ method: 'POST', path: '/api/auth/web-session', body: '{}', headers: { 'content-type': 'application/json', 'x-agenttalk': 'f'.repeat(48) } }); assert.equal(r.status, 401)
    r = await ext({ method: 'POST', path: '/api/auth/web-session', body: JSON.stringify({ client: 'testphone' }), headers: { 'content-type': 'application/json', 'x-mailbox-key': OWN } })
    assert.equal(r.status, 200); assert.equal(r.json.ok, true); assert.equal(r.json.name, 'ag_owner_s'); assert.match(r.json.token, /^[A-Za-z0-9_-]{40,}$/)
    assert.match(String(r.headers['cache-control']), /no-store/)
    const ckApp = 'ag_owner_s=' + r.json.token
    r = await ext({ path: '/office?room=abcd1234&embed=1', headers: { cookie: ckApp } }); assert.equal(r.status, 200); assert.match(r.text, /<!doctype/i)
    // 임베드 오피스는 세션이 없으면 QR 로그인 화면이 아니라 401 — 앱이 열쇠 헤더로 세션을 새로 받아 다시 연다
    r = await ext({ path: '/office?room=abcd1234&embed=1' }); assert.equal(r.status, 401); assert.equal(r.headers.location, undefined)
    // ?k= 링크(구형 앱·브라우저 링크)는 그대로 303 → /office?room=…&embed=1 + 쿠키
    r = await ext({ path: `/office?room=abcd1234&embed=1&k=${OWN}` }); assert.equal(r.status, 303); assert.equal(r.headers.location, '/office?room=abcd1234&embed=1'); assert.match(cookieFrom(r), /^ag_owner_s=/)
    // 같은 기기 표식으로 다시 받으면 세션은 하나만 남는다(10개 한도를 잡아먹지 않는다)
    const sessBefore = (await ext({ path: '/api/auth/status', headers: { 'x-agenttalk': OWN } })).json.sessions
    const same = await ext({ method: 'POST', path: '/api/auth/web-session', body: JSON.stringify({ client: 'testphone' }), headers: { 'content-type': 'application/json', 'x-agenttalk': OWN } })
    assert.equal(same.status, 200)
    const sessAfter = (await ext({ path: '/api/auth/status', headers: { 'x-agenttalk': OWN } })).json.sessions
    assert.equal(sessAfter, sessBefore)
    assert.equal((await ext({ path: '/api/rooms', headers: { cookie: 'ag_owner_s=' + same.json.token } })).status, 200)

    // 5) 비밀번호를 정하기 전에는 QR을 만들지 않는다
    assert.equal((await ext({ method: 'POST', path: '/api/auth/qr', body: '{}', headers: { 'content-type': 'application/json' } })).status, 409)
    assert.equal((await ext({ path: '/api/auth/status' })).status, 401)   // 방 주인만
    // 정하기(방 주인 열쇠)
    r = await ext({ method: 'POST', path: '/api/auth/password', body: JSON.stringify({ pass: '귤콩-집-비밀번호' }), headers: { 'content-type': 'application/json', 'x-agenttalk': OWN } })
    assert.equal(r.status, 200); assert.equal(r.json.ok, true)
    assert.equal((await ext({ path: '/api/auth/status', headers: { 'x-agenttalk': OWN } })).json.hasPass, true)
    assert.equal((await ext({ method: 'POST', path: '/api/auth/password', body: JSON.stringify({ pass: '짧음' }), headers: { 'content-type': 'application/json', 'x-agenttalk': OWN } })).status, 400)

    // 6) 비밀번호 로그인 → 쿠키
    const login = (pass, next) => ext({ method: 'POST', path: '/login', body: form({ pass, ...(next ? { next } : {}) }), headers: { 'content-type': 'application/x-www-form-urlencoded' } })
    r = await login('틀린-비밀번호'); assert.equal(r.status, 401); assert.match(r.text, /맞지 않습니다/)
    r = await login('귤콩-집-비밀번호'); assert.equal(r.status, 303); assert.equal(r.headers.location, '/')
    const ck2 = cookieFrom(r); assert.match(String(r.headers['set-cookie']), /HttpOnly; Secure; SameSite=Lax/)
    assert.equal((await ext({ path: '/api/rooms', headers: { cookie: ck2 } })).status, 200)
    r = await login('귤콩-집-비밀번호', '//evil.example.com/x'); assert.equal(r.headers.location, '/')   // 밖으로 보내지 않는다
    assert.equal((await login(OWN)).status, 303)   // 열쇠를 비밀번호 자리에 넣어도 된다

    // 7) QR: 만들기 → (폰에서) 승인 → 이 컴퓨터가 쿠키를 받는다. 한 번만
    r = await ext({ method: 'POST', path: '/api/auth/qr', body: '{}', headers: { 'content-type': 'application/json' } })
    assert.equal(r.status, 200); const q = r.json
    assert.match(q.url, new RegExp(`^https://${EXT.replace(/\./g, '\\.')}/login/approve\\?id=${q.id}&s=`))
    assert.match(q.svg, /^<svg/)
    assert.deepEqual((await ext({ path: `/api/auth/qr?id=${q.id}&s=${q.secret}` })).json, { ok: false, state: 'pending' })
    // 승인 화면: 로그인 안 된 기기면 비밀번호를 묻는다
    r = await ext({ path: `/login/approve?id=${q.id}&s=${q.secret}` }); assert.equal(r.status, 200); assert.match(r.text, /name="pass"/)
    // 비밀번호 없이 승인은 안 된다
    assert.equal((await ext({ method: 'POST', path: '/login/approve', body: form({ id: q.id, s: q.secret, act: 'yes' }), headers: { 'content-type': 'application/x-www-form-urlencoded' } })).status, 401)
    assert.equal((await ext({ method: 'POST', path: '/login/approve', body: form({ id: q.id, s: q.secret, pass: '틀림', act: 'yes' }), headers: { 'content-type': 'application/x-www-form-urlencoded' } })).status, 401)
    // 틀린 비밀 조각으로는 승인되지 않는다
    assert.equal((await ext({ method: 'POST', path: '/login/approve', body: form({ id: q.id, s: q.secret.slice(0, -2) + 'xx', pass: '귤콩-집-비밀번호', act: 'yes' }), headers: { 'content-type': 'application/x-www-form-urlencoded' } })).status, 410)
    // 맞는 비밀번호로 승인(승인한 폰도 함께 로그인된다)
    r = await ext({ method: 'POST', path: '/login/approve', body: form({ id: q.id, s: q.secret, pass: '귤콩-집-비밀번호', act: 'yes' }), headers: { 'content-type': 'application/x-www-form-urlencoded' } })
    assert.equal(r.status, 200); assert.match(r.text, /승인했습니다/); assert.match(cookieFrom(r), /^ag_owner_s=/)
    // 이 컴퓨터(로그인 화면을 열어 둔 브라우저)가 승인됐는지 확인 → 쿠키
    r = await ext({ path: `/api/auth/qr?id=${q.id}&s=${q.secret}` }); assert.equal(r.json.ok, true); const ckQr = cookieFrom(r)
    assert.equal((await ext({ path: '/api/rooms', headers: { cookie: ckQr } })).status, 200)
    r = await ext({ path: `/api/auth/qr?id=${q.id}&s=${q.secret}` }); assert.deepEqual(r.json, { ok: false, state: 'unknown' }); assert.equal(r.headers['set-cookie'], undefined)
    // 이미 로그인된 기기(쿠키)는 비밀번호 없이 승인만 누르면 된다
    r = await ext({ method: 'POST', path: '/api/auth/qr', body: '{}', headers: { 'content-type': 'application/json' } }); const q2 = r.json
    r = await ext({ path: `/login/approve?id=${q2.id}&s=${q2.secret}`, headers: { cookie: ck2 } }); assert.equal(r.status, 200); assert.ok(!/name="pass"/.test(r.text))
    assert.equal((await ext({ method: 'POST', path: '/login/approve', body: form({ id: q2.id, s: q2.secret, act: 'yes' }), headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: ck2 } })).status, 200)
    assert.equal((await ext({ path: `/api/auth/qr?id=${q2.id}&s=${q2.secret}` })).json.ok, true)
    // 거절하면 그 컴퓨터는 로그인되지 않는다
    r = await ext({ method: 'POST', path: '/api/auth/qr', body: '{}', headers: { 'content-type': 'application/json' } }); const q3 = r.json
    r = await ext({ method: 'POST', path: '/login/approve', body: form({ id: q3.id, s: q3.secret, act: 'no' }), headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: ck2 } })
    assert.match(r.text, /승인하지 않았습니다/); assert.equal((await ext({ path: `/api/auth/qr?id=${q3.id}&s=${q3.secret}` })).json.ok, false)

    // 8) 로그아웃: 그 쿠키는 곧바로 못 쓴다
    r = await ext({ method: 'POST', path: '/api/auth/logout', body: '{}', headers: { 'content-type': 'application/json', cookie: ck2 } })
    assert.equal(r.status, 200); assert.match(String(r.headers['set-cookie']), /Max-Age=0/)
    assert.equal((await ext({ path: '/api/rooms', headers: { cookie: ck2 } })).status, 401)
    assert.equal((await ext({ path: '/api/rooms', headers: { 'x-agenttalk': OWN } })).status, 200)   // 열쇠는 그대로

    // 9) 쿠키 세션에는 CSRF 방어(다른 출처 POST)가 붙는다
    r = await ext({ method: 'POST', path: '/api/rooms/rename', body: JSON.stringify({ title: 'x' }), headers: { 'content-type': 'application/json', cookie: ckQr, origin: 'https://evil.example.com' } })
    assert.equal(r.status, 403)
  } finally { sv.kill('SIGKILL'); await nap(300); fs.rmSync(H, { recursive: true, force: true }) }
})

test('방 주인 로그인: 공개 호스트를 정해 두면 그 호스트만 받는다', { timeout: 60000 }, async () => {
  const H = tmp(), PORT = Number(process.env.AIGIT_T_PORT2 || 48973)   // 다른 시험 파일과 겹치지 않는 포트(e2e 48990, webguest PORT+20, review 48994·48996·48986)
  const sv = spawn('node', [path.join(D, 'server.mjs')], { env: { ...process.env, AGENTTALK_HOME: H, AGENTTALK_NO_OFFICE: '1', AGENTTALK_NO_AUTOUPDATE: '1', AGENTTALK_LOCAL_PEERS: 'python', AGENTTALK_PORT: String(PORT), AGENTTALK_PUBLIC_HOSTS: 'aigit.example.com' }, stdio: 'ignore' })
  try {
    for (let i = 0; i < 100; i++) { try { await req(PORT, { path: '/api/hello' }); break } catch { await nap(100) } }
    assert.equal((await req(PORT, { path: '/login', host: 'aigit.example.com' })).status, 200)
    assert.equal((await req(PORT, { path: '/login', host: 'other.example.com' })).status, 403)
    assert.equal((await req(PORT, { path: '/api/rooms', host: 'other.example.com', headers: { 'x-agenttalk': fs.readFileSync(path.join(H, 'owner.token'), 'utf8').trim() } })).status, 403)
    assert.equal((await req(PORT, { path: '/', host: 'aigit.example.com' })).status, 303)   // 로그인 화면으로
    assert.equal((await req(PORT, { path: '/api/hello' })).status, 200)                     // 로컬은 그대로
  } finally { sv.kill('SIGKILL'); await nap(300); fs.rmSync(H, { recursive: true, force: true }) }
})
