// GEMS 단일종목 AI 분석 중계(12-16): 링콩 v4.8.6 「이 종목 AI 분석 요청」이 오라클을 거쳐
// 집 PC 사설 게이트웨이(/api/v1/swing/single-review/<날짜>/<종목>)로 중계되는지.
// 보는 것: ①전용 열쇠(GEMS_SINGLE_REVIEW_TOKEN)만 통과(Authorization Bearer·X-Gems-Single-Review-Token)
// ②조회용 GEMS_RELAY_TOKEN·방 주인 열쇠·무인증·틀린 열쇠 차단 ③미설정·분리 실패·업스트림 미설정 503
// ④잘못된 날짜·종목 400 ⑤mock 업스트림 POST/GET 왕복·업스트림 오류 502·시간 초과 504
import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'
import http from 'node:http'
import { spawn } from 'node:child_process'
import { validDay, validSymbol, validUpstreamUrl } from '../gems-single-review.mjs'

const D = path.resolve(import.meta.dirname, '..'), NODE = process.execPath, PORT = 48987
const B = `http://127.0.0.1:${PORT}`
const nap = (ms) => new Promise((k) => setTimeout(k, ms))
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aigit-gems-single-'))
const RELAY = 'gems-relay-token-0123456789'
const SINGLE = 'gems-single-review-token-0123456789'
const UP_OVERRIDE = 'gems-upstream-single-token-9876543210'

test('검증: 실제 달력 날짜만(YYYY-MM-DD), 종목은 영숫자 1~20자만', () => {
  assert.equal(validDay('2026-12-16'), true)
  assert.equal(validDay('2024-02-29'), true)   // 윤년
  for (const bad of ['2026-02-30', '2025-02-29', '2026-13-01', '2026-00-10', '2026-1-1', '20261216', '2026-12-16/', '../2026-12-16', '', null]) assert.equal(validDay(bad), false, String(bad))
  for (const ok of ['005930', '000660', 'AAPL', 'A1b2C3']) assert.equal(validSymbol(ok), true, ok)
  for (const bad of ['', '../etc/passwd', '005930/../x', '005930%2f..', 'abc def', '005930;id', 'a'.repeat(21), '../..', '.hidden']) assert.equal(validSymbol(bad), false, String(bad))
  assert.equal(validUpstreamUrl('https://desktop-pe7idh0.taild4f623.ts.net/'), 'https://desktop-pe7idh0.taild4f623.ts.net')
  assert.equal(validUpstreamUrl('http://127.0.0.1:8791'), 'http://127.0.0.1:8791')
  for (const bad of ['', 'ftp://x', 'file:///etc/passwd', 'https://user:pass@x', 'not a url']) assert.equal(validUpstreamUrl(bad), null, String(bad))
})

// ── mock 집 PC 업스트림 게이트웨이 ──
const seen = []
let expectedUpstream = SINGLE
const mock = http.createServer((req, res) => {
  const chunks = []
  req.on('data', (c) => chunks.push(c))
  req.on('end', () => {
    const body = Buffer.concat(chunks).toString('utf8')
    const u = new URL(req.url, 'http://x')
    seen.push({ method: req.method, path: u.pathname, search: u.search, auth: req.headers.authorization, body, ct: req.headers['content-type'] })
    if (req.headers.authorization !== `Bearer ${expectedUpstream}`) {
      res.writeHead(401, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ detail: 'UNAUTHORIZED' }))
    }
    const symbol = u.pathname.split('/').pop()
    if (symbol === '500000') { res.writeHead(500, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ detail: 'boom' })) }
    if (symbol === '999999') { setTimeout(() => { try { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}') } catch {} }, 600); return }
    if (symbol === '777777') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('not json') }
    if (symbol === '666666') { res.writeHead(422, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ok: false, code: 'gems_no_data', error: '자료 없음' })) }
    if (symbol === '888888') { req.socket.destroy(); return }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: true, relayVersion: 'gems-single-review-1', day: u.pathname.split('/')[5], symbol, method: req.method, echo: body ? JSON.parse(body) : null, authority: 'NONE' }))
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
  GEMS_UPSTREAM_URL: MOCK(),
  GEMS_SINGLE_REVIEW_TIMEOUT_MS: '250',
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

test('전용 열쇠(Bearer·X-Gems-Single-Review-Token)만 통과, 조회용·방 주인·참가자·무인증은 401', async () => {
  const home = await up(baseEnv())
  const owner = fs.readFileSync(path.join(home, 'owner.token'), 'utf8').trim()
  const p = '/api/gems/single-review/2026-12-16/005930'
  // 무인증·틀린 열쇠
  assert.equal((await call(p)).s, 401)
  assert.equal((await call(p, { headers: bearer('wrong-token') })).s, 401)
  // 기존 조회용 GEMS_RELAY_TOKEN은 Bearer든 전용 헤더든 차단
  const relayBearer = await call(p, { headers: bearer(RELAY) })
  assert.equal(relayBearer.s, 401); assert.equal(relayBearer.j.code, 'gems_single_review_auth')
  assert.equal((await call(p, { headers: { 'x-gems-single-review-token': RELAY } })).s, 401)
  // 방 주인 열쇠(기존 노르 인증)로도 못 들어온다
  assert.equal((await call(p, { headers: bearer(owner) })).s, 401)
  assert.equal((await call(p, { headers: { 'x-agenttalk': owner } })).s, 401)
  // 401 응답에 열쇠·업스트림 주소가 새지 않는다
  assert.ok(!relayBearer.text.includes(RELAY) && !relayBearer.text.includes(MOCK()))
  // 전용 열쇠 Bearer → POST 중계 통과
  const post = await call(p, { method: 'POST', headers: bearer(SINGLE), body: { question: '지금 사도 되나', models: ['gpt', 'gemini'] } })
  assert.equal(post.s, 200); assert.equal(post.j.ok, true)
  assert.equal(post.j.method, 'POST'); assert.equal(post.j.symbol, '005930'); assert.equal(post.j.day, '2026-12-16')
  assert.deepEqual(post.j.echo, { question: '지금 사도 되나', models: ['gpt', 'gemini'] })
  const last = seen[seen.length - 1]
  assert.equal(last.method, 'POST'); assert.equal(last.path, '/api/v1/swing/single-review/2026-12-16/005930')
  assert.equal(last.auth, `Bearer ${SINGLE}`)   // GEMS_UPSTREAM_SINGLE_REVIEW_TOKEN 미설정이면 전용 열쇠를 쓴다
  assert.ok(!post.text.includes(SINGLE))
  // X-Gems-Single-Review-Token fallback → GET 통과(쿼리도 전달)
  const get = await call('/api/gems/single-review/2026-12-15/000660?refresh=1', { headers: { 'x-gems-single-review-token': SINGLE } })
  assert.equal(get.s, 200); assert.equal(get.j.method, 'GET'); assert.equal(get.j.symbol, '000660')
  const gl = seen[seen.length - 1]
  assert.equal(gl.method, 'GET'); assert.equal(gl.path, '/api/v1/swing/single-review/2026-12-15/000660'); assert.equal(gl.search, '?refresh=1')
})

test('잘못된 날짜·종목·경로·메서드·본문은 400/405로 거부하고 업스트림을 부르지 않는다', async () => {
  await up(baseEnv())
  const before = seen.length
  const h = bearer(SINGLE)
  // 실제 달력에 없는 날짜·형식 오류
  for (const d of ['2026-02-30', '2026-13-01', '2026-1-1', 'abcd-ef-gh']) {
    const r = await call(`/api/gems/single-review/${d}/005930`, { headers: h })
    assert.equal(r.s, 400, d); assert.equal(r.j.code, 'gems_day_invalid', d)
  }
  // 경로 탐색·인젝션 종목
  for (const sym of ['..%2e', '005930%2f..%2f..', 'abc%20def', '005930%3Bid', 'a'.repeat(21)]) {
    const r = await call(`/api/gems/single-review/2026-12-16/${sym}`, { headers: h })
    assert.equal(r.s, 400, sym); assert.equal(r.j.code, 'gems_symbol_invalid', sym)
  }
  // 경로 조각이 모자라거나 남음
  assert.equal((await call('/api/gems/single-review/2026-12-16', { headers: h })).s, 400)
  assert.equal((await call('/api/gems/single-review/2026-12-16/005930/extra', { headers: h })).s, 400)
  // 메서드
  assert.equal((await call('/api/gems/single-review/2026-12-16/005930', { method: 'PUT', headers: h })).s, 405)
  // POST JSON 아님
  assert.equal((await call('/api/gems/single-review/2026-12-16/005930', { method: 'POST', headers: h, body: 'not json' })).s, 400)
  assert.equal(seen.length, before)   // 하나도 업스트림으로 새지 않았다
})

test('업스트림 오류·비JSON·연결 끊김·시간 초과는 502/504 JSON 안전 오류', async () => {
  await up(baseEnv())
  const h = bearer(SINGLE)
  const err500 = await call('/api/gems/single-review/2026-12-16/500000', { headers: h })
  assert.equal(err500.s, 502); assert.equal(err500.j.code, 'gems_upstream_error'); assert.equal(err500.j.ok, false)
  const nonjson = await call('/api/gems/single-review/2026-12-16/777777', { headers: h })
  assert.equal(nonjson.s, 502); assert.equal(nonjson.j.code, 'gems_upstream_invalid')
  const cut = await call('/api/gems/single-review/2026-12-16/888888', { headers: h })
  assert.equal(cut.s, 502); assert.ok(['gems_upstream_unreachable', 'gems_upstream_error'].includes(cut.j.code))
  const slow = await call('/api/gems/single-review/2026-12-16/999999', { headers: h })
  assert.equal(slow.s, 504); assert.equal(slow.j.code, 'gems_upstream_timeout')
  // 집 PC가 422로 뜻을 담아 거부하면 그대로 전한다
  const noData = await call('/api/gems/single-review/2026-12-16/666666', { headers: h })
  assert.equal(noData.s, 422); assert.equal(noData.j.code, 'gems_no_data')
  // 오류 응답에도 열쇠·업체 주소가 없다
  for (const r of [err500, nonjson, cut, slow, noData]) assert.ok(!r.text.includes(SINGLE) && !r.text.includes(String(mockPort)))
})

test('업스트림 전용 열쇠(GEMS_UPSTREAM_SINGLE_REVIEW_TOKEN)를 따로 쓰고, 틀리면 502', async () => {
  await up({ ...baseEnv(), GEMS_UPSTREAM_SINGLE_REVIEW_TOKEN: UP_OVERRIDE })
  expectedUpstream = UP_OVERRIDE
  try {
    const ok = await call('/api/gems/single-review/2026-12-16/005930', { method: 'POST', headers: bearer(SINGLE), body: { q: 1 } })
    assert.equal(ok.s, 200)
    assert.equal(seen[seen.length - 1].auth, `Bearer ${UP_OVERRIDE}`)
    // PC 열쇠가 어긋나면 401을 그대로 흘리지 않고 502로 감싼다
    expectedUpstream = 'something-else'
    const bad = await call('/api/gems/single-review/2026-12-16/005930', { headers: bearer(SINGLE) })
    assert.equal(bad.s, 502); assert.equal(bad.j.code, 'gems_upstream_auth')
  } finally { expectedUpstream = SINGLE }
})

test('미설정·열쇠 미분리·업스트림 미설정이면 503 (fail-closed)', async () => {
  // GEMS_SINGLE_REVIEW_TOKEN 미설정
  await up({ ...baseEnv(), GEMS_SINGLE_REVIEW_TOKEN: '' })
  let r = await call('/api/gems/single-review/2026-12-16/005930', { headers: bearer(SINGLE) })
  assert.equal(r.s, 503); assert.equal(r.j.code, 'gems_single_review_off')
  // 조회용 열쇠와 같은 값이면 꺼진다
  await up({ ...baseEnv(), GEMS_SINGLE_REVIEW_TOKEN: RELAY })
  r = await call('/api/gems/single-review/2026-12-16/005930', { headers: bearer(RELAY) })
  assert.equal(r.s, 503); assert.equal(r.j.code, 'gems_single_review_misconfigured')
  // 업스트림 주소 미설정
  await up({ ...baseEnv(), GEMS_UPSTREAM_URL: '' })
  r = await call('/api/gems/single-review/2026-12-16/005930', { headers: bearer(SINGLE) })
  assert.equal(r.s, 503); assert.equal(r.j.code, 'gems_upstream_off')
  // 업스트림 주소 형식 오류(ftp)도 503
  await up({ ...baseEnv(), GEMS_UPSTREAM_URL: 'ftp://desktop-pe7idh0.taild4f623.ts.net' })
  r = await call('/api/gems/single-review/2026-12-16/005930', { headers: bearer(SINGLE) })
  assert.equal(r.s, 503); assert.equal(r.j.code, 'gems_upstream_off')
  // 기존 GEMS 조회 중계는 이 설정들과 무관하게 그대로 동작한다(분리)
  await up({ ...baseEnv(), GEMS_RELAY_TOKEN: RELAY, GEMS_SINGLE_REVIEW_TOKEN: '' })
  assert.equal((await call('/api/gems/snapshot', { headers: bearer(RELAY) })).s, 200)
  assert.equal((await call('/api/gems/snapshot', { headers: bearer(SINGLE) })).s, 401)
})
