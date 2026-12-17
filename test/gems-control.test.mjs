// GEMS 실거래 켜기/끄기 중계(12-17): 링콩 앱의 「실거래 켜기 / 끄기」가 오라클을 거쳐
// 집 PC 사설 게이트웨이(POST /api/v1/swing/control)로 중계되는지.
// 보는 것: ①전용 열쇠(GEMS_CONTROL_TOKEN)만 통과(Authorization Bearer·X-Gems-Control-Token)
// ②조회용 GEMS_RELAY_TOKEN·단일종목 열쇠·방 주인 열쇠·무인증 차단 401 ③미설정·분리 실패 503 (fail-closed)
// ④action이 start/stop이 아니면 400(집 PC를 부르지 않음) ⑤POST만 405 ⑥정상 start/stop 왕복·업스트림 오류 502·시간 초과 504
import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'
import http from 'node:http'
import { spawn } from 'node:child_process'
import { validAction, UPSTREAM_PATH } from '../gems-control.mjs'

const D = path.resolve(import.meta.dirname, '..'), NODE = process.execPath, PORT = 48988
const B = `http://127.0.0.1:${PORT}`
const nap = (ms) => new Promise((k) => setTimeout(k, ms))
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aigit-gems-control-'))
const RELAY = 'gems-relay-token-0123456789'
const SINGLE = 'gems-single-review-token-0123456789'
const CONTROL = 'gems-control-token-0123456789'
const UP_OVERRIDE = 'gems-upstream-control-token-9876543210'

test('검증: 동작은 start·stop 둘뿐이고, 중계 길은 /api/v1/swing/control 하나뿐', () => {
  assert.equal(validAction('start'), true)
  assert.equal(validAction('stop'), true)
  assert.equal(validAction(' stop '), true)   // 앞뒤 공백만 봐준다
  assert.equal(UPSTREAM_PATH, '/api/v1/swing/control')
  for (const bad of ['START', 'Stop', 'trade', 'buy', 'sell', 'withdraw', 'start;stop', 'start stop', '', '  ', null, undefined, 1, true, {}, ['start']]) {
    assert.equal(validAction(bad), false, String(bad))
  }
})

// ── mock 집 PC 업스트림 게이트웨이 ──
const seen = []
let expectedUpstream = CONTROL
let upMode = 'ok'   // ok | conflict | server_error | nonjson | cut | slow | auth
const mock = http.createServer((req, res) => {
  const chunks = []
  req.on('data', (c) => chunks.push(c))
  req.on('end', () => {
    const body = Buffer.concat(chunks).toString('utf8')
    const u = new URL(req.url, 'http://x')
    seen.push({ method: req.method, path: u.pathname, auth: req.headers.authorization, body, ct: req.headers['content-type'] })
    const mode = upMode
    if (mode === 'auth' || (mode === 'ok' && req.headers.authorization !== `Bearer ${expectedUpstream}`)) {
      res.writeHead(401, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ detail: 'UNAUTHORIZED' }))
    }
    if (mode === 'server_error') { res.writeHead(500, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ detail: 'boom' })) }
    if (mode === 'nonjson') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('not json') }
    if (mode === 'cut') { req.socket.destroy(); return }
    if (mode === 'slow') { setTimeout(() => { try { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}') } catch {} }, 600); return }
    if (mode === 'conflict') { res.writeHead(409, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ok: false, code: 'gems_live_conflict', error: '장중에만 켤 수 있습니다' })) }
    const act = (() => { try { return JSON.parse(body).action } catch { return null } })()
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: true, controlVersion: 'gems-control-1', action: act, live: act === 'start', echo: body ? JSON.parse(body) : null }))
  })
})
let mockPort = 0
const MOCK = () => `http://127.0.0.1:${mockPort}`

let child = null
const stop = () => new Promise((ok) => { if (!child || child.exitCode !== null) { child = null; return ok() } const c = child; child = null; c.once('exit', () => ok()); c.kill('SIGTERM'); setTimeout(() => { try { c.kill('SIGKILL') } catch {} ok() }, 4000) })
async function up(env = {}, home = tmp()) {
  await stop()
  child = spawn(NODE, [path.join(D, 'server.mjs')], {
    env: { ...process.env, AGENTTALK_HOME: home, AGENTTALK_NO_OFFICE: '1', AGENTTALK_NO_AUTOUPDATE: '1', AGENTTALK_PORT: String(PORT), ...env },
    stdio: 'ignore',
  })
  for (let i = 0; i < 80; i++) { try { await fetch(B + '/api/hello'); return home } catch { await nap(100) } }
  throw new Error('서버가 뜨지 않았습니다')
}
const baseEnv = () => ({
  GEMS_RELAY_TOKEN: RELAY,
  GEMS_SINGLE_REVIEW_TOKEN: SINGLE,
  GEMS_CONTROL_TOKEN: CONTROL,
  GEMS_UPSTREAM_URL: MOCK(),
  GEMS_CONTROL_TIMEOUT_MS: '250',
})
async function call(p, { method = 'GET', body, headers = {} } = {}) {
  const h = { ...headers }
  let b
  if (body !== undefined) { h['content-type'] = 'application/json'; b = typeof body === 'string' ? body : JSON.stringify(body) }
  const r = await fetch(`${B}${p}`, { method, headers: h, body: b })
  const text = await r.text()
  let j = null; try { j = JSON.parse(text) } catch {}
  return { s: r.status, j, text }
}
const bearer = (t) => ({ authorization: `Bearer ${t}` })

before(async () => { await new Promise((ok) => mock.listen(0, '127.0.0.1', ok)); mockPort = mock.address().port })
after(async () => { await stop(); await new Promise((ok) => mock.close(ok)) })

test('전용 열쇠(Bearer·X-Gems-Control-Token)만 통과, 조회용·단일종목·방 주인·무인증은 401', async () => {
  upMode = 'ok'; expectedUpstream = CONTROL
  const home = await up(baseEnv())
  const owner = fs.readFileSync(path.join(home, 'owner.token'), 'utf8').trim()
  const p = '/api/gems/control'
  // 무인증·틀린 열쇠
  assert.equal((await call(p, { method: 'POST', body: { action: 'start' } })).s, 401)
  assert.equal((await call(p, { method: 'POST', headers: bearer('wrong-token'), body: { action: 'start' } })).s, 401)
  // 기존 조회용 GEMS_RELAY_TOKEN은 Bearer든 전용 헤더든 차단
  const relayBearer = await call(p, { method: 'POST', headers: bearer(RELAY), body: { action: 'start' } })
  assert.equal(relayBearer.s, 401); assert.equal(relayBearer.j.code, 'gems_control_auth')
  assert.equal((await call(p, { method: 'POST', headers: { 'x-gems-control-token': RELAY }, body: { action: 'start' } })).s, 401)
  // 단일종목 전용 열쇠로도 못 들어온다(열쇠끼리 섞이지 않게)
  assert.equal((await call(p, { method: 'POST', headers: bearer(SINGLE), body: { action: 'start' } })).s, 401)
  // 방 주인 열쇠(기존 노르 인증)로도 못 들어온다
  assert.equal((await call(p, { method: 'POST', headers: bearer(owner), body: { action: 'start' } })).s, 401)
  assert.equal((await call(p, { method: 'POST', headers: { 'x-agenttalk': owner }, body: { action: 'start' } })).s, 401)
  // 401 응답에 열쇠·업스트림 주소가 새지 않는다
  assert.ok(!relayBearer.text.includes(RELAY) && !relayBearer.text.includes(MOCK()))
  // 전용 열쇠 Bearer → start 중계 통과
  const before = seen.length
  const start = await call(p, { method: 'POST', headers: bearer(CONTROL), body: { action: 'start' } })
  assert.equal(start.s, 200); assert.equal(start.j.ok, true); assert.equal(start.j.action, 'start'); assert.equal(start.j.live, true)
  const last = seen[seen.length - 1]
  assert.equal(seen.length, before + 1)
  assert.equal(last.method, 'POST'); assert.equal(last.path, '/api/v1/swing/control')
  assert.equal(last.auth, `Bearer ${CONTROL}`)   // GEMS_UPSTREAM_CONTROL_TOKEN 미설정이면 전용 열쇠를 쓴다
  assert.deepEqual(JSON.parse(last.body), { action: 'start' })
  assert.ok(!start.text.includes(CONTROL))
  // X-Gems-Control-Token fallback → stop 통과
  const stopRes = await call(p, { method: 'POST', headers: { 'x-gems-control-token': CONTROL }, body: { action: 'stop' } })
  assert.equal(stopRes.s, 200); assert.equal(stopRes.j.action, 'stop'); assert.equal(stopRes.j.live, false)
  assert.deepEqual(JSON.parse(seen[seen.length - 1].body), { action: 'stop' })
  // 본문에 다른 필드가 붙어도 집 PC로는 action 하나만 간다(주문·계좌 같은 값이 새지 않게)
  const extra = await call(p, { method: 'POST', headers: bearer(CONTROL), body: { action: 'start', symbol: '005930', qty: 10, withdraw: true } })
  assert.equal(extra.s, 200)
  assert.deepEqual(JSON.parse(seen[seen.length - 1].body), { action: 'start' })
})

test('action이 start/stop이 아니면 400이고 집 PC를 부르지 않는다', async () => {
  await up(baseEnv())
  const h = bearer(CONTROL)
  const before = seen.length
  for (const body of [{ action: 'trade' }, { action: 'START' }, { action: 'buy' }, { action: 'withdraw' }, { action: '' }, { action: null }, { action: 1 }, { action: {} }, { action: ['start'] }, {}, { start: 'yes' }, [], 'null', '"start"']) {
    const r = await call('/api/gems/control', { method: 'POST', headers: h, body })
    assert.equal(r.s, 400, JSON.stringify(body)); assert.equal(r.j.code, 'gems_action_invalid', JSON.stringify(body))
  }
  // 본문 없음·JSON 아님
  assert.equal((await call('/api/gems/control', { method: 'POST', headers: h })).s, 400)
  assert.equal((await call('/api/gems/control', { method: 'POST', headers: h, body: 'not json' })).s, 400)
  // 본문 상한(4KB) 초과
  const big = await call('/api/gems/control', { method: 'POST', headers: h, body: { action: 'start', pad: 'x'.repeat(8192) } })
  assert.equal(big.s, 413); assert.equal(big.j.code, 'gems_control_too_large')
  // 길이 다름
  assert.equal((await call('/api/gems/control/extra', { method: 'POST', headers: h, body: { action: 'start' } })).s, 400)
  assert.equal(seen.length, before)   // 하나도 업스트림으로 새지 않았다
})

test('POST가 아니면 405', async () => {
  await up(baseEnv())
  const h = bearer(CONTROL)
  const before = seen.length
  for (const m of ['GET', 'PUT', 'PATCH', 'DELETE']) {
    const r = await call('/api/gems/control', { method: m, headers: h })
    assert.equal(r.s, 405, m); assert.equal(r.j.code, 'gems_control_method', m)
  }
  assert.equal(seen.length, before)
})

test('업스트림 5xx·비JSON·연결 끊김·시간 초과는 502/504, 4xx는 뜻을 그대로 전달', async () => {
  await up(baseEnv())
  const h = bearer(CONTROL)
  try {
    upMode = 'server_error'
    const err500 = await call('/api/gems/control', { method: 'POST', headers: h, body: { action: 'start' } })
    assert.equal(err500.s, 502); assert.equal(err500.j.code, 'gems_upstream_error'); assert.equal(err500.j.ok, false)
    upMode = 'nonjson'
    const nonjson = await call('/api/gems/control', { method: 'POST', headers: h, body: { action: 'start' } })
    assert.equal(nonjson.s, 502); assert.equal(nonjson.j.code, 'gems_upstream_invalid')
    upMode = 'cut'
    const cut = await call('/api/gems/control', { method: 'POST', headers: h, body: { action: 'start' } })
    assert.equal(cut.s, 502); assert.ok(['gems_upstream_unreachable', 'gems_upstream_error'].includes(cut.j.code))
    upMode = 'slow'
    const slow = await call('/api/gems/control', { method: 'POST', headers: h, body: { action: 'start' } })
    assert.equal(slow.s, 504); assert.equal(slow.j.code, 'gems_upstream_timeout')
    // 집 PC가 409로 뜻을 담아 거부하면 그대로 전한다(장중이 아니면 켤 수 없음 등)
    upMode = 'conflict'
    const conflict = await call('/api/gems/control', { method: 'POST', headers: h, body: { action: 'start' } })
    assert.equal(conflict.s, 409); assert.equal(conflict.j.code, 'gems_live_conflict')
    // 집 PC 인증 실패는 401을 흘리지 않고 502로 감싼다
    upMode = 'auth'
    const auth = await call('/api/gems/control', { method: 'POST', headers: h, body: { action: 'start' } })
    assert.equal(auth.s, 502); assert.equal(auth.j.code, 'gems_upstream_auth')
    // 오류 응답에도 열쇠·업체 주소가 없다
    for (const r of [err500, nonjson, cut, slow, conflict, auth]) assert.ok(!r.text.includes(CONTROL) && !r.text.includes(String(mockPort)))
  } finally { upMode = 'ok' }
})

test('업스트림 전용 열쇠(GEMS_UPSTREAM_CONTROL_TOKEN)를 따로 쓰고, 틀리면 502', async () => {
  upMode = 'ok'
  await up({ ...baseEnv(), GEMS_UPSTREAM_CONTROL_TOKEN: UP_OVERRIDE })
  expectedUpstream = UP_OVERRIDE
  try {
    const ok = await call('/api/gems/control', { method: 'POST', headers: bearer(CONTROL), body: { action: 'stop' } })
    assert.equal(ok.s, 200)
    assert.equal(seen[seen.length - 1].auth, `Bearer ${UP_OVERRIDE}`)
    expectedUpstream = 'something-else'
    const bad = await call('/api/gems/control', { method: 'POST', headers: bearer(CONTROL), body: { action: 'stop' } })
    assert.equal(bad.s, 502); assert.equal(bad.j.code, 'gems_upstream_auth')
  } finally { expectedUpstream = CONTROL }
})

test('미설정·열쇠 미분리·업스트림 미설정이면 503 (fail-closed)', async () => {
  // GEMS_CONTROL_TOKEN 미설정
  await up({ ...baseEnv(), GEMS_CONTROL_TOKEN: '' })
  let r = await call('/api/gems/control', { method: 'POST', headers: bearer(CONTROL), body: { action: 'start' } })
  assert.equal(r.s, 503); assert.equal(r.j.code, 'gems_control_off')
  // 조회용 GEMS_RELAY_TOKEN과 같은 값이면 꺼진다
  await up({ ...baseEnv(), GEMS_CONTROL_TOKEN: RELAY })
  r = await call('/api/gems/control', { method: 'POST', headers: bearer(RELAY), body: { action: 'start' } })
  assert.equal(r.s, 503); assert.equal(r.j.code, 'gems_control_misconfigured')
  // 단일종목 전용 열쇠와 같은 값이어도 꺼진다
  await up({ ...baseEnv(), GEMS_CONTROL_TOKEN: SINGLE })
  r = await call('/api/gems/control', { method: 'POST', headers: bearer(SINGLE), body: { action: 'start' } })
  assert.equal(r.s, 503); assert.equal(r.j.code, 'gems_control_misconfigured')
  // 업스트림 주소 미설정
  await up({ ...baseEnv(), GEMS_UPSTREAM_URL: '' })
  r = await call('/api/gems/control', { method: 'POST', headers: bearer(CONTROL), body: { action: 'start' } })
  assert.equal(r.s, 503); assert.equal(r.j.code, 'gems_upstream_off')
  // 업스트림 주소 형식 오류(ftp)도 503
  await up({ ...baseEnv(), GEMS_UPSTREAM_URL: 'ftp://desktop-pe7idh0.taild4f623.ts.net' })
  r = await call('/api/gems/control', { method: 'POST', headers: bearer(CONTROL), body: { action: 'start' } })
  assert.equal(r.s, 503); assert.equal(r.j.code, 'gems_upstream_off')
  // 제어가 꺼져 있어도 기존 조회 중계는 그대로 동작한다(분리)
  await up({ ...baseEnv(), GEMS_CONTROL_TOKEN: '' })
  assert.equal((await call('/api/gems/snapshot', { headers: bearer(RELAY) })).s, 200)
  assert.equal((await call('/api/gems/snapshot', { headers: bearer(CONTROL) })).s, 401)
  // 제어 열쇠로는 GEMS 조회·단일종목 길에 들어갈 수 없다
  await up(baseEnv())
  assert.equal((await call('/api/gems/snapshot', { headers: bearer(CONTROL) })).s, 401)
  assert.equal((await call('/api/gems/single-review/2026-12-17/005930', { method: 'POST', headers: bearer(CONTROL), body: {} })).s, 401)
})
