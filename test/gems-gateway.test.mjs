// GEMS 게이트웨이 상태(12-20): 링콩 v4.9.4가 GET /api/gems/snapshot 의 meta.gateway 로
// 집 PC 원격 제어 게이트웨이(GEMS_UPSTREAM_URL)의 도달·인증 상태를 읽는다.
// 보는 것: ①응답 모양 { reachable, auth_ok, code, error, checkedAt, lastOkAt }
// ②상태 확인은 start/stop이 아닌 동작을 보내 인증(401)과 동작 거부(400)를 가른다 — 실제 켜기/끄기는 보내지 않음
// ③reachable/auth_ok/unreachable/timeout/auth_ok=false/unconfigured ④TTL 캐시·동시 요청 한 번·lastOkAt 유지
// ⑤스냅샷은 게이트웨이가 죽어도 200으로 기존 섹션을 그대로 내려준다 ⑥열쇠·주소가 응답에 새지 않는다
// ⑦POST /api/gems/control 결과가 meta.gateway 에 반영된다
import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'
import http from 'node:http'
import { spawn } from 'node:child_process'
import { createGatewayProbe, interpretProbeStatus, PROBE_ACTION, DEFAULT_PROBE_TIMEOUT_MS, DEFAULT_CACHE_TTL_MS } from '../gems-gateway.mjs'

const D = path.resolve(import.meta.dirname, '..'), NODE = process.execPath, PORT = 48966
const B = `http://127.0.0.1:${PORT}`
const nap = (ms) => new Promise((k) => setTimeout(k, ms))
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aigit-gems-gateway-'))
const RELAY = 'gems-relay-token-0123456789'
const SINGLE = 'gems-single-review-token-0123456789'
const CONTROL = 'gems-control-token-0123456789'
const UPSTREAM = 'https://desktop-pe7idh0.taild4f623.ts.net:8443'

// ── ① 상태 해석 ──
test('상태 해석: 2xx·400(INVALID_ACTION)은 인증 통과, 401/403은 인증 실패, 5xx는 도달했지만 오류', () => {
  assert.deepEqual(interpretProbeStatus(400), { reachable: true, authOk: true, code: null, error: null })
  assert.deepEqual(interpretProbeStatus(200), { reachable: true, authOk: true, code: null, error: null })
  assert.deepEqual(interpretProbeStatus(401), { reachable: true, authOk: false, code: 'gems_upstream_auth', error: '집 PC 인증에 실패했습니다(업스트림 열쇠 확인)' })
  assert.equal(interpretProbeStatus(403).authOk, false)
  assert.equal(interpretProbeStatus(407).authOk, false)
  assert.equal(interpretProbeStatus(500).reachable, true)
  assert.equal(interpretProbeStatus(500).authOk, null)
  assert.equal(interpretProbeStatus(500).code, 'gems_upstream_error')
  assert.equal(interpretProbeStatus(404).authOk, null)
  assert.equal(interpretProbeStatus(405).authOk, null)
  assert.equal(interpretProbeStatus(302).code, 'gems_upstream_redirect')
  assert.equal(DEFAULT_PROBE_TIMEOUT_MS, 2000)
  assert.equal(DEFAULT_CACHE_TTL_MS, 20000)
  assert.ok(!['start', 'stop'].includes(PROBE_ACTION))
})

// ── ② 단위 시험(모의 fetch, 가짜 시계) ──
test('미설정: 주소가 없거나 형식이 틀리면 reachable=false·code=unconfigured, 집 PC를 부르지 않는다', async () => {
  let called = 0
  for (const upstreamUrl of [undefined, '', '   ', 'ftp://desktop-pe7idh0.taild4f623.ts.net', 'https://user:pass@x']) {
    const g = createGatewayProbe({ upstreamUrl, upstreamToken: CONTROL, fetchImpl: async () => { called++; return new Response('{}') } })
    const r = await g.check()
    assert.equal(r.reachable, false, String(upstreamUrl))
    assert.equal(r.auth_ok, null, String(upstreamUrl))
    assert.equal(r.code, 'unconfigured', String(upstreamUrl))
    assert.ok(r.error.includes('GEMS_UPSTREAM_URL'))
    assert.equal(r.lastOkAt, null)
    assert.ok(!Number.isNaN(Date.parse(r.checkedAt)))
    assert.equal(g.configured, false)
  }
  assert.equal(called, 0)
})

test('정상: 400 INVALID_ACTION이면 reachable=true·auth_ok=true, 요청은 start/stop이 아닌 동작을 Bearer로 보낸다', async () => {
  const calls = []
  const fetchImpl = async (url, opts) => {
    calls.push({ url, opts, body: JSON.parse(opts.body) })
    return new Response(JSON.stringify({ ok: false, code: 'INVALID_ACTION' }), { status: 400 })
  }
  const g = createGatewayProbe({ upstreamUrl: UPSTREAM + '/', upstreamToken: CONTROL, fetchImpl })
  const r = await g.check()
  assert.equal(r.reachable, true); assert.equal(r.auth_ok, true)
  assert.equal(r.code, null); assert.equal(r.error, null)
  assert.equal(r.lastOkAt, r.checkedAt)
  assert.ok(!Number.isNaN(Date.parse(r.checkedAt)))
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, `${UPSTREAM}/api/v1/swing/control`)
  assert.equal(calls[0].opts.method, 'POST')
  assert.equal(calls[0].opts.redirect, 'manual')
  assert.equal(calls[0].opts.headers.authorization, `Bearer ${CONTROL}`)
  assert.equal(calls[0].body.action, PROBE_ACTION)
  assert.ok(!['start', 'stop'].includes(calls[0].body.action))
  assert.deepEqual(Object.keys(calls[0].body), ['action'])
  // 열쇠·주소는 응답에 없다
  assert.ok(!JSON.stringify(r).includes(CONTROL))
  assert.ok(!JSON.stringify(r).includes('desktop-pe7idh0'))
})

test('인증 실패(401)는 reachable=true·auth_ok=false, 도달 불가·시간 초과는 reachable=false', async () => {
  const g401 = createGatewayProbe({ upstreamUrl: UPSTREAM, upstreamToken: 'wrong-token-0123456789', fetchImpl: async () => new Response('{}', { status: 401 }) })
  const a = await g401.check()
  assert.equal(a.reachable, true); assert.equal(a.auth_ok, false); assert.equal(a.code, 'gems_upstream_auth'); assert.equal(a.lastOkAt, null)

  const gDown = createGatewayProbe({ upstreamUrl: UPSTREAM, upstreamToken: CONTROL, fetchImpl: async () => { throw new TypeError('fetch failed') } })
  const b = await gDown.check()
  assert.equal(b.reachable, false); assert.equal(b.auth_ok, null); assert.equal(b.code, 'gems_upstream_unreachable'); assert.ok(b.error)
  assert.ok(!JSON.stringify(b).includes(CONTROL))

  const hang = (url, opts) => new Promise((_, reject) => opts.signal.addEventListener('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; reject(e) }))
  const gSlow = createGatewayProbe({ upstreamUrl: UPSTREAM, upstreamToken: CONTROL, timeoutMs: 60, fetchImpl: hang })
  const c = await gSlow.check()
  assert.equal(c.reachable, false); assert.equal(c.auth_ok, null); assert.equal(c.code, 'gems_upstream_timeout')
})

test('캐시: TTL 안에는 다시 부르지 않고, 지나면 다시 확인한다. 동시 요청은 한 번만 왕복한다', async () => {
  let clock = 1_000_000, calls = 0
  const fetchImpl = async () => { calls++; return new Response('{}', { status: 400 }) }
  const g = createGatewayProbe({ upstreamUrl: UPSTREAM, upstreamToken: CONTROL, cacheTtlMs: 20000, fetchImpl, now: () => clock })
  const r1 = await g.check()
  clock += 19999
  const r2 = await g.check()
  assert.equal(calls, 1); assert.equal(r2.checkedAt, r1.checkedAt)
  clock += 1
  const r3 = await g.check()
  assert.equal(calls, 2); assert.ok(Date.parse(r3.checkedAt) > Date.parse(r1.checkedAt))
  assert.equal(r3.lastOkAt, r3.checkedAt)

  // 동시 요청: 진행 중인 확인 하나를 같이 기다린다
  let hits = 0
  const slowFetch = async () => { hits++; await nap(40); return new Response('{}', { status: 400 }) }
  const g2 = createGatewayProbe({ upstreamUrl: UPSTREAM, upstreamToken: CONTROL, cacheTtlMs: 0, fetchImpl: slowFetch })
  const [x, y, z] = await Promise.all([g2.check(), g2.check(), g2.check()])
  assert.equal(hits, 1)
  assert.deepEqual(x, y); assert.deepEqual(y, z)
})

test('lastOkAt 은 마지막 정상 뒤 실패가 와도 남는다. observeControl 결과도 반영된다', async () => {
  let clock = 1_000_000, mode = 'ok'
  const fetchImpl = async () => mode === 'ok' ? new Response('{}', { status: 400 }) : (() => { throw new TypeError('down') })()
  const g = createGatewayProbe({ upstreamUrl: UPSTREAM, upstreamToken: CONTROL, cacheTtlMs: 0, fetchImpl, now: () => clock })
  const ok = await g.check()
  const okAt = ok.lastOkAt
  assert.equal(ok.lastOkAt, ok.checkedAt)
  clock += 5000; mode = 'down'
  const bad = await g.check()
  assert.equal(bad.reachable, false); assert.equal(bad.lastOkAt, okAt); assert.notEqual(bad.checkedAt, okAt)
  // 실제 제어 성공으로 다시 정상이 된다
  clock += 5000
  const afterCtrl = g.observeControl({ ok: true })
  assert.equal(afterCtrl.reachable, true); assert.equal(afterCtrl.auth_ok, true); assert.equal(afterCtrl.code, null)
  assert.equal(afterCtrl.lastOkAt, new Date(clock).toISOString())
  // 인증 거절
  clock += 5000
  const authBad = g.observeControl({ ok: false, code: 'gems_upstream_auth', error: '집 PC 인증에 실패했습니다' })
  assert.equal(authBad.reachable, true); assert.equal(authBad.auth_ok, false); assert.equal(authBad.code, 'gems_upstream_auth')
  assert.equal(authBad.lastOkAt, new Date(1_010_000).toISOString())
  // 시간 초과
  const timeout = g.observeControl({ ok: false, code: 'gems_upstream_timeout', error: '집 PC 응답이 시간 안에 오지 않았습니다' })
  assert.equal(timeout.reachable, false); assert.equal(timeout.auth_ok, null); assert.equal(timeout.code, 'gems_upstream_timeout')
  // 모르는 코드(로컬 검증 오류)는 상태를 바꾸지 않는다
  const same = g.observeControl({ ok: false, code: 'gems_action_invalid' })
  assert.equal(same.code, 'gems_upstream_timeout')
})

// ── ③ 실제 서버 왕복(모의 집 PC 게이트웨이) ──
const seen = []
let expectedUpstream = CONTROL
let mode = 'ok'   // ok | slow | cut | server_error
const mock = http.createServer((req, res) => {
  const chunks = []
  req.on('data', (c) => chunks.push(c))
  req.on('end', () => {
    const raw = Buffer.concat(chunks).toString('utf8')
    let parsed = null; try { parsed = JSON.parse(raw) } catch {}
    const u = new URL(req.url, 'http://x')
    seen.push({ method: req.method, path: u.pathname, auth: req.headers.authorization, action: parsed ? parsed.action : undefined, raw })
    const m = mode
    if (m === 'cut') { req.socket.destroy(); return }
    if (m === 'slow') { setTimeout(() => { try { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}') } catch {} }, 600); return }
    if (m === 'server_error') { res.writeHead(500, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ detail: 'boom' })) }
    if (req.headers.authorization !== `Bearer ${expectedUpstream}`) {
      res.writeHead(401, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ok: false, code: 'UNAUTHORIZED', reason: '제어 인증 실패' }))
    }
    const act = parsed ? parsed.action : undefined
    if (act !== 'start' && act !== 'stop') {
      res.writeHead(400, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ok: false, code: 'INVALID_ACTION', reason: 'action 한 개만 start 또는 stop으로 지정하세요.' }))
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: true, controlVersion: 'gems-control-1', action: act, live: act === 'start' }))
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
  GEMS_GATEWAY_TIMEOUT_MS: '250',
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
const probes = () => seen.filter((x) => x.action === PROBE_ACTION)

before(async () => { await new Promise((ok) => mock.listen(0, '127.0.0.1', ok)); mockPort = mock.address().port })
after(async () => { await stop(); await new Promise((ok) => mock.close(ok)) })

test('스냅샷 meta.gateway: 접속·인증 정상, 요청은 상태 변화 없는 확인 동작, 응답에 열쇠·주소가 없다', async () => {
  mode = 'ok'; expectedUpstream = CONTROL
  await up({ ...baseEnv(), GEMS_GATEWAY_CACHE_MS: '150' })
  // 게이트웨이 상태를 붙여도 기존 스냅샷 인증은 그대로다
  assert.equal((await call('/api/gems/snapshot')).s, 401)
  // 기존 스냅샷 데이터를 올려 둔다
  const pushed = await call('/api/gems/snapshot', { method: 'POST', headers: bearer(RELAY), body: { units: [{ name: '1호 256' }], source: { gems: 'GEMS', pc_time: '2026-12-20T03:00:00+09:00', mode: 'READ_ONLY' } } })
  assert.equal(pushed.s, 200)
  // 확인 동작은 PC를 부르기 전 상태(기록 없음)에서 시작
  const p0 = probes().length
  const r = await call('/api/gems/snapshot', { headers: bearer(RELAY) })
  assert.equal(r.s, 200)
  assert.equal(r.j.sections.system.units[0].name, '1호 256')   // 기존 스냅샷 데이터 정상
  const g = r.j.meta.gateway
  assert.equal(g.reachable, true); assert.equal(g.auth_ok, true)
  assert.equal(g.code, null); assert.equal(g.error, null)
  assert.ok(!Number.isNaN(Date.parse(g.checkedAt)))
  assert.equal(g.lastOkAt, g.checkedAt)
  // 게이트웨이가 받은 것은 start/stop이 아닌 확인 동작 하나뿐
  assert.equal(probes().length, p0 + 1)
  const last = probes()[probes().length - 1]
  assert.equal(last.method, 'POST'); assert.equal(last.path, '/api/v1/swing/control')
  assert.equal(last.auth, `Bearer ${CONTROL}`)
  assert.deepEqual(JSON.parse(last.raw), { action: PROBE_ACTION })
  // 이 사이에 start/stop은 하나도 가지 않았다
  assert.equal(seen.filter((x) => x.action === 'start' || x.action === 'stop').length, 0)
  // 열쇠·주소가 응답에 새지 않는다
  for (const secret of [CONTROL, RELAY, SINGLE, MOCK(), `127.0.0.1:${mockPort}`, 'desktop-pe7idh0']) assert.ok(!r.text.includes(secret), secret)
  // TTL 안의 두 번째 호출은 캐시 — 왕복이 늘지 않는다
  const r2 = await call('/api/gems/snapshot', { headers: bearer(RELAY) })
  assert.equal(r2.s, 200); assert.equal(probes().length, p0 + 1); assert.equal(r2.j.meta.gateway.checkedAt, g.checkedAt)
  // TTL이 지나면 다시 확인한다
  await nap(200)
  const r3 = await call('/api/gems/snapshot', { headers: bearer(RELAY) })
  assert.equal(probes().length, p0 + 2); assert.ok(Date.parse(r3.j.meta.gateway.checkedAt) > Date.parse(g.checkedAt))
})

test('장애: 인증 거절·연결 끊김·시간 초과·5xx에도 스냅샷은 200으로 기존 데이터를 내려주고 상태만 정확히 바꾼다', async () => {
  mode = 'ok'; expectedUpstream = CONTROL
  await up({ ...baseEnv(), GEMS_GATEWAY_CACHE_MS: '0', GEMS_GATEWAY_TIMEOUT_MS: '250' })   // 캐시 없이 매번 확인
  await call('/api/gems/snapshot', { method: 'POST', headers: bearer(RELAY), body: { units: [{ name: '2호 밥그릇 3단계' }] } })
  const ok = await call('/api/gems/snapshot', { headers: bearer(RELAY) })
  assert.equal(ok.j.meta.gateway.reachable, true); assert.equal(ok.j.meta.gateway.auth_ok, true)
  const okAt = ok.j.meta.gateway.lastOkAt

  // 인증 거절(집 PC가 401)
  expectedUpstream = 'other-upstream-token-0123456789'
  const badAuth = await call('/api/gems/snapshot', { headers: bearer(RELAY) })
  assert.equal(badAuth.s, 200)
  assert.equal(badAuth.j.sections.system.units[0].name, '2호 밥그릇 3단계')
  assert.equal(badAuth.j.meta.gateway.reachable, true); assert.equal(badAuth.j.meta.gateway.auth_ok, false)
  assert.equal(badAuth.j.meta.gateway.code, 'gems_upstream_auth'); assert.ok(badAuth.j.meta.gateway.error)
  assert.equal(badAuth.j.meta.gateway.lastOkAt, okAt)   // 마지막 정상 시각은 유지
  assert.ok(!badAuth.text.includes(CONTROL) && !badAuth.text.includes('other-upstream-token'))

  // 연결 끊김
  expectedUpstream = CONTROL; mode = 'cut'
  const cut = await call('/api/gems/snapshot', { headers: bearer(RELAY) })
  assert.equal(cut.s, 200); assert.equal(cut.j.sections.system.units[0].name, '2호 밥그릇 3단계')
  assert.equal(cut.j.meta.gateway.reachable, false); assert.equal(cut.j.meta.gateway.auth_ok, null)
  assert.equal(cut.j.meta.gateway.code, 'gems_upstream_unreachable'); assert.ok(cut.j.meta.gateway.error)
  assert.equal(cut.j.meta.gateway.lastOkAt, okAt)

  // 시간 초과 — 스냅샷 응답이 게이트웨이 지연(600ms)만큼 늘어나지 않는다
  mode = 'slow'
  const t0 = Date.now()
  const slow = await call('/api/gems/snapshot', { headers: bearer(RELAY) })
  const took = Date.now() - t0
  assert.equal(slow.s, 200); assert.equal(slow.j.sections.system.units[0].name, '2호 밥그릇 3단계')
  assert.equal(slow.j.meta.gateway.reachable, false); assert.equal(slow.j.meta.gateway.auth_ok, null)
  assert.equal(slow.j.meta.gateway.code, 'gems_upstream_timeout')
  assert.ok(took < 550, `스냅샷 응답이 확인 시간 초과에 묶여야 합니다(실제 ${took}ms)`)

  // 5xx — 도달은 했지만 인증 여부는 모른다
  mode = 'server_error'
  const err = await call('/api/gems/snapshot', { headers: bearer(RELAY) })
  assert.equal(err.s, 200)
  assert.equal(err.j.meta.gateway.reachable, true); assert.equal(err.j.meta.gateway.auth_ok, null)
  assert.equal(err.j.meta.gateway.code, 'gems_upstream_error'); assert.ok(err.j.meta.gateway.error.includes('500'))

  // 다시 정상 — lastOkAt이 갱신된다
  mode = 'ok'
  const back = await call('/api/gems/snapshot', { headers: bearer(RELAY) })
  assert.equal(back.j.meta.gateway.reachable, true); assert.equal(back.j.meta.gateway.auth_ok, true)
  assert.equal(back.j.meta.gateway.code, null)
  assert.ok(Date.parse(back.j.meta.gateway.lastOkAt) >= Date.parse(okAt))
})

test('POST /api/gems/control 결과가 meta.gateway 에 반영된다(성공·인증 거절·시간 초과)', async () => {
  mode = 'ok'; expectedUpstream = CONTROL
  await up({ ...baseEnv(), GEMS_GATEWAY_CACHE_MS: '60000' })   // 캐시를 길게 둬도 제어 결과는 바로 반영
  const s0 = await call('/api/gems/snapshot', { headers: bearer(RELAY) })
  assert.equal(s0.j.meta.gateway.reachable, true); assert.equal(s0.j.meta.gateway.auth_ok, true)
  const firstOk = s0.j.meta.gateway.lastOkAt

  // 실제 제어 성공(start) → 여전히 정상, lastOkAt 갱신
  const start = await call('/api/gems/control', { method: 'POST', headers: bearer(CONTROL), body: { action: 'start' } })
  assert.equal(start.s, 200); assert.equal(start.j.ok, true); assert.equal(start.j.live, true)
  const s1 = await call('/api/gems/snapshot', { headers: bearer(RELAY) })
  assert.equal(s1.j.meta.gateway.reachable, true); assert.equal(s1.j.meta.gateway.auth_ok, true); assert.equal(s1.j.meta.gateway.code, null)
  assert.ok(Date.parse(s1.j.meta.gateway.lastOkAt) >= Date.parse(firstOk))

  // 업스트림 열쇠가 틀려 502 gems_upstream_auth → 게이트웨이는 「닿았지만 인증 거절」
  expectedUpstream = 'wrong-upstream-token-0123456789'
  const denied = await call('/api/gems/control', { method: 'POST', headers: bearer(CONTROL), body: { action: 'start' } })
  assert.equal(denied.s, 502); assert.equal(denied.j.code, 'gems_upstream_auth')
  const s2 = await call('/api/gems/snapshot', { headers: bearer(RELAY) })
  assert.equal(s2.j.meta.gateway.reachable, true); assert.equal(s2.j.meta.gateway.auth_ok, false)
  assert.equal(s2.j.meta.gateway.code, 'gems_upstream_auth')
  assert.ok(!s2.text.includes('wrong-upstream-token'))

  // 시간 초과 → 도달 불가로 표시
  expectedUpstream = CONTROL; mode = 'slow'
  const slow = await call('/api/gems/control', { method: 'POST', headers: bearer(CONTROL), body: { action: 'stop' } })
  assert.equal(slow.s, 504); assert.equal(slow.j.code, 'gems_upstream_timeout')
  const s3 = await call('/api/gems/snapshot', { headers: bearer(RELAY) })
  assert.equal(s3.j.meta.gateway.reachable, false); assert.equal(s3.j.meta.gateway.auth_ok, null)
  assert.equal(s3.j.meta.gateway.code, 'gems_upstream_timeout')
  mode = 'ok'
})

test('GEMS_UPSTREAM_URL 미설정이면 스냅샷은 정상, meta.gateway 는 reachable=false·code=unconfigured', async () => {
  mode = 'ok'; expectedUpstream = CONTROL
  await up({ ...baseEnv(), GEMS_UPSTREAM_URL: '' })
  await call('/api/gems/snapshot', { method: 'POST', headers: bearer(RELAY), body: { units: [{ name: '3호 눌림목' }] } })
  const before = seen.length
  const r = await call('/api/gems/snapshot', { headers: bearer(RELAY) })
  assert.equal(r.s, 200); assert.equal(r.j.sections.system.units[0].name, '3호 눌림목')
  assert.equal(r.j.meta.gateway.reachable, false); assert.equal(r.j.meta.gateway.auth_ok, null)
  assert.equal(r.j.meta.gateway.code, 'unconfigured'); assert.ok(r.j.meta.gateway.error.includes('GEMS_UPSTREAM_URL'))
  assert.equal(r.j.meta.gateway.lastOkAt, null)
  assert.equal(seen.length, before)   // 집 PC를 부를 주소가 없으니 왕복도 없다
})
