// 원격 폰유즈 중계(12-27): 방 주인이 넣은 작업(steps)을 폰 앱이 집어(claim) 실행 보고하는지.
// 보는 것: ①폰 전용 열쇠 분리(미설정·충돌 503, 무인증·오답 401, owner↔phone 역할 분리 403)
// ②enqueue → next(1회 claim) → result → status 왕복 ③awaiting_approval → approve true/false·취소·409 (tap_text·tap_xy)
// ④허용 밖 동작 400·값 범위 400(steps 12·type_text 2000·tap_text 60·tap_xy 0~5000·open_app 패키지명·wait 0.3~5)
// ⑤대기 5건 초과 409·만료·동시 next 1건만 claim·본문 1MB 초과 413·이미지 400KB·20건 보관·8MB 이미지 정리
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'
import { spawn } from 'node:child_process'
import {
  createPhoneUseRelay, normalizeStep, PHONE_USE_VERSION, ACTIONS, APPROVAL_ACTIONS, FORBIDDEN_ACTIONS, MAX_COORD,
  MAX_TYPE_TEXT, MAX_TAP_TEXT, MAX_IMAGE_BYTES, MAX_IMAGE_B64, MAX_FILE_BYTES,
} from '../phone-use.mjs'

const D = path.resolve(import.meta.dirname, '..'), NODE = process.execPath, PORT = 48984
const B = `http://127.0.0.1:${PORT}`
const nap = (ms) => new Promise((k) => setTimeout(k, ms))
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aigit-phone-use-'))
const RELAY = 'gems-relay-token-0123456789'
const SINGLE = 'gems-single-review-token-0123456789'
const CONTROL = 'gems-control-token-0123456789'
const PHONE = 'phone-use-token-0123456789'
const PHONE_ALT = 'phone-use-token-9876543210'
const baseEnv = () => ({ GEMS_RELAY_TOKEN: RELAY, GEMS_SINGLE_REVIEW_TOKEN: SINGLE, GEMS_CONTROL_TOKEN: CONTROL, PHONE_USE_TOKEN: PHONE })
const ownerH = (t) => ({ 'x-agenttalk': t })
const phoneH = (t) => ({ 'x-phone-use-token': t })
const bearer = (t) => ({ authorization: `Bearer ${t}` })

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
async function call(p, { method = 'GET', body, headers = {} } = {}) {
  const h = { ...headers }
  let b
  if (body !== undefined) { h['content-type'] = 'application/json'; b = typeof body === 'string' ? body : JSON.stringify(body) }
  const r = await fetch(`${B}${p}`, { method, headers: h, body: b })
  const text = await r.text()
  let j = null; try { j = JSON.parse(text) } catch {}
  return { s: r.status, j, text }
}
after(stop)

// ── 1) 단계 검증 단위 ────────────────────────────────────────────────────
test('검증: 허용 동작 9종뿐, 제외 동작(swipe·drag·click_node·fetch_office_messages)은 하드 400', () => {
  assert.equal(PHONE_USE_VERSION, 'phone-use-1')
  assert.deepEqual(ACTIONS, ['screen_read', 'type_text', 'tap_text', 'tap_xy', 'scroll', 'wait', 'back', 'home', 'open_app'])
  assert.deepEqual(APPROVAL_ACTIONS, ['tap_text', 'tap_xy'])
  assert.deepEqual(FORBIDDEN_ACTIONS, ['swipe', 'drag', 'click_node', 'fetch_office_messages'])
  assert.equal(MAX_COORD, 5000)
  const bad = (step, code) => assert.throws(() => normalizeStep(step), (e) => e.status === 400 && (!code || e.code === code), JSON.stringify(step))
  // 허용 밖(모르는 동작·제외 동작·모양 오류)
  for (const a of FORBIDDEN_ACTIONS) bad({ action: a }, 'phone_use_action_forbidden')
  for (const a of ['dial', 'SCREEN_READ', 'screenshot', '', null, undefined, 1, {}, ['screen_read']]) bad({ action: a }, 'phone_use_step_invalid')
  bad(null); bad([]); bad('screen_read')
  // 화면 읽기·뒤로·홈은 동작 이름만 남긴다(다른 필드는 버림)
  for (const a of ['screen_read', 'back', 'home']) assert.deepEqual(normalizeStep({ action: a, extra: 'x' }), { action: a })
  // type_text: text ≤ 2000자, node_id 필요
  assert.deepEqual(normalizeStep({ action: 'type_text', node_id: 'n1', text: '안녕' }), { action: 'type_text', node_id: 'n1', text: '안녕' })
  assert.equal(normalizeStep({ action: 'type_text', node_id: 'n1', text: '가'.repeat(MAX_TYPE_TEXT) }).text.length, 2000)
  bad({ action: 'type_text', node_id: 'n1', text: '가'.repeat(MAX_TYPE_TEXT + 1) }, 'phone_use_step_invalid')
  bad({ action: 'type_text', node_id: 'n1' }, 'phone_use_step_invalid')
  bad({ action: 'type_text', node_id: '', text: 'x' })
  bad({ action: 'type_text', node_id: 'n1', text: 123 })
  // tap_text: text ≤ 60자, exact는 true/false만
  assert.deepEqual(normalizeStep({ action: 'tap_text', text: '보내기', exact: true }), { action: 'tap_text', text: '보내기', exact: true })
  assert.equal(normalizeStep({ action: 'tap_text', text: '가'.repeat(MAX_TAP_TEXT) }).text.length, 60)
  bad({ action: 'tap_text', text: '가'.repeat(MAX_TAP_TEXT + 1) }, 'phone_use_step_invalid')
  bad({ action: 'tap_text', text: '   ' }); bad({ action: 'tap_text', text: 1 }); bad({ action: 'tap_text', text: 'ok', exact: 'yes' })
  // tap_xy: x·y 정수 0~5000, 여분 필드는 버림
  assert.deepEqual(normalizeStep({ action: 'tap_xy', x: 0, y: 0, extra: 'x' }), { action: 'tap_xy', x: 0, y: 0 })
  assert.deepEqual(normalizeStep({ action: 'tap_xy', x: MAX_COORD, y: MAX_COORD }), { action: 'tap_xy', x: 5000, y: 5000 })
  assert.deepEqual(normalizeStep({ action: 'tap_xy', x: 1080, y: 2400 }), { action: 'tap_xy', x: 1080, y: 2400 })
  bad({ action: 'tap_xy' }, 'phone_use_step_invalid')
  for (const [x, y] of [[-1, 0], [0, -1], [5001, 0], [0, 5001], [10.5, 10], [10, 10.5], ['10', 10], [10, '10'], [NaN, 10], [10, Infinity], [null, 10], [undefined, 10], [true, 10]]) {
    bad({ action: 'tap_xy', x, y }, 'phone_use_step_invalid')
  }
  // scroll: up|down|left|right
  for (const direction of ['up', 'down', 'left', 'right']) assert.deepEqual(normalizeStep({ action: 'scroll', direction }), { action: 'scroll', direction })
  for (const direction of ['diagonal', 'UP', '', null, 1]) bad({ action: 'scroll', direction })
  // wait: 0.3 ~ 5초
  assert.deepEqual(normalizeStep({ action: 'wait', seconds: 0.3 }), { action: 'wait', seconds: 0.3 })
  assert.deepEqual(normalizeStep({ action: 'wait', seconds: 5 }), { action: 'wait', seconds: 5 })
  for (const seconds of [0, 0.29, 5.01, 6, -1, '1', null, undefined, true]) bad({ action: 'wait', seconds })
  // open_app: 패키지명 형식
  for (const pkg of ['com.kakao.talk', 'com.example.my_app2', 'a.b']) assert.deepEqual(normalizeStep({ action: 'open_app', package_name: pkg }), { action: 'open_app', package_name: pkg })
  for (const pkg of ['kakao', 'com..kakao', '.com.kakao', 'com.kakao.', '1com.kakao', 'com.kakao talk', 'com.kakao-talk.app', 'com.가나', '', null, 5]) bad({ action: 'open_app', package_name: pkg })
})

// ── 2) 모듈 단위: 20건 보관·파일 0600·만료·이미지 정리·인증 ──────────────
test('모듈: 최근 최종 작업 20건 유지, 파일 0600, 가짜 시계 만료, 오래된 이미지부터 정리', () => {
  const dir = tmp(), UNIT = 'unit-phone-use-token-0123456789'
  let clock = Date.parse('2026-12-27T08:00:00.000Z')
  const R = createPhoneUseRelay({ home: dir, token: UNIT, otherTokens: ['gems-token-0123456789', 'owner-token-x'], now: () => clock })
  assert.equal(R.on, true); assert.equal(R.offCode, null)
  // 인증: 전용 헤더·Bearer만
  assert.equal(R.auth({ 'x-phone-use-token': UNIT }), true)
  assert.equal(R.auth(bearer(UNIT)), true)
  assert.equal(R.auth({ authorization: `Bearer ${UNIT}` }), true)
  assert.equal(R.auth({ authorization: `Bearer wrong` }), false)
  assert.equal(R.auth({ 'x-agenttalk': UNIT }), false)
  assert.equal(R.auth({ 'x-mailbox-key': UNIT }), false)
  assert.equal(R.auth({}), false)
  // 미설정·충돌은 꺼진다(fail-closed)
  assert.equal(createPhoneUseRelay({ home: dir, token: '' }).offCode, 'phone_use_off')
  assert.equal(createPhoneUseRelay({ home: dir, token: 'gems-token-0123456789', otherTokens: ['gems-token-0123456789'] }).offCode, 'phone_use_misconfigured')
  // 25건 완료 → 최근 20건만 남는다
  let lastId = ''
  for (let i = 0; i < 25; i++) {
    const e = R.enqueue({ title: 't' + i, steps: [{ action: 'screen_read' }] })
    const n = R.next({ device: 'z-fold7' })
    assert.equal(n.task.id, e.id)
    const r = R.result({ id: e.id, stepIndex: 0, status: 'done', summary: '완료 ' + i })
    assert.equal(r.status, 'done')
    lastId = e.id
    clock += 1000
  }
  const s = R.status({})
  assert.equal(s.ok, true); assert.equal(s.version, 'phone-use-1')
  assert.equal(s.counts.total, 20); assert.equal(s.counts.done, 20); assert.equal(s.active, null)
  assert.equal(s.last.id, lastId)
  const file = path.join(dir, 'phone-use.json')
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).tasks.length, 20)
  // 만료(가짜 시계): ttlSec 30 → 31초 뒤 expired, next는 null
  const e = R.enqueue({ title: '만료될 일', steps: [{ action: 'screen_read' }], ttlSec: 30 })
  assert.equal(R.next({ device: 'd' }).task.id, e.id)   // 집어가도 만료되면 결과를 못 넣는다
  clock += 31000
  assert.equal(R.next({ device: 'd' }).task, null)
  assert.equal(R.status({ id: e.id }).task.status, 'expired')
  assert.throws(() => R.result({ id: e.id, stepIndex: 0, status: 'step' }), (x) => x.status === 409 && x.code === 'phone_use_expired')
  // 이미지 정리: 390KB 이미지를 20건에 붙이면 파일이 8MB를 넘어 오래된 이미지부터 버린다
  const dir2 = tmp()
  let clock2 = Date.parse('2026-12-27T09:00:00.000Z')
  const R2 = createPhoneUseRelay({ home: dir2, token: UNIT, now: () => clock2 })
  const b64 = Buffer.alloc(390 * 1024, 7).toString('base64')
  assert.ok(b64.length <= MAX_IMAGE_B64 && Buffer.from(b64, 'base64').length <= MAX_IMAGE_BYTES)
  const ids = []
  for (let i = 0; i < 20; i++) {
    const en = R2.enqueue({ title: 'img' + i, steps: [{ action: 'screen_read' }] })
    R2.next({ device: 'd' })
    R2.result({ id: en.id, stepIndex: 0, status: 'done', image: { mime: 'image/png', b64, w: 1080, h: 2400 } })
    ids.push(en.id); clock2 += 1000
  }
  const file2 = path.join(dir2, 'phone-use.json')
  assert.ok(fs.statSync(file2).size <= MAX_FILE_BYTES, `파일이 8MB를 넘음: ${fs.statSync(file2).size}`)
  const saved = JSON.parse(fs.readFileSync(file2, 'utf8')).tasks
  assert.equal(saved.length, 20)
  assert.equal(saved.find((t) => t.id === ids[0]).image, null)          // 가장 오래된 이미지는 버려짐
  assert.ok(saved.find((t) => t.id === ids[19]).image)                  // 가장 최근 이미지는 남는다
  assert.ok(saved.filter((t) => t.image).length < 20)
})

// ── 3) 서버: 인증 분리·fail-closed 503 ──────────────────────────────────
test('인증: 폰 전용 열쇠만 폰 몫, 방 주인은 폰 몫에 못 들어옴(반대도), 미설정·충돌 503', async () => {
  let home = await up(baseEnv())
  const owner = fs.readFileSync(path.join(home, 'owner.token'), 'utf8').trim()
  const enq = { title: '인증 시험', steps: [{ action: 'screen_read' }] }
  // 무인증·오답·다른 열쇠(GEMS·방 주인 열쇠)는 401
  for (const [p, method, body] of [['/api/phone-use/enqueue', 'POST', enq], ['/api/phone-use/next', 'GET'], ['/api/phone-use/approve', 'POST', { id: 'pu_000000000000', approve: true }], ['/api/phone-use/status', 'GET']]) {
    const none = await call(p, { method, body })
    assert.equal(none.s, 401, `${p} 무인증`); assert.equal(none.j.code, 'phone_use_auth')
  }
  for (const t of [PHONE_ALT, RELAY, SINGLE, CONTROL, owner]) {
    assert.equal((await call('/api/phone-use/next', { headers: bearer(t) })).s, t === owner ? 403 : 401, `next Bearer ${t.slice(0, 8)}`)
    assert.equal((await call('/api/phone-use/status', { headers: phoneH(t) })).s, 401)
  }
  // 방 주인(열쇠 헤더·Bearer·폰 외 헤더)은 폰 전용 경로(/next·/result)에 못 들어온다 → 403 phone_use_phone_only
  let r = await call('/api/phone-use/next?device=z-fold7', { headers: ownerH(owner) })
  assert.equal(r.s, 403); assert.equal(r.j.code, 'phone_use_phone_only')
  r = await call('/api/phone-use/result', { method: 'POST', headers: ownerH(owner), body: { id: 'pu_000000000000', stepIndex: 0, status: 'step' } })
  assert.equal(r.s, 403); assert.equal(r.j.code, 'phone_use_phone_only')
  // 폰 전용 열쇠는 방 주인 몫(/enqueue·/approve)에 못 들어온다 → 403 phone_use_owner_only
  r = await call('/api/phone-use/enqueue', { method: 'POST', headers: bearer(PHONE), body: enq })
  assert.equal(r.s, 403); assert.equal(r.j.code, 'phone_use_owner_only')
  r = await call('/api/phone-use/enqueue', { method: 'POST', headers: phoneH(PHONE), body: enq })
  assert.equal(r.s, 403); assert.equal(r.j.code, 'phone_use_owner_only')
  r = await call('/api/phone-use/approve', { method: 'POST', headers: bearer(PHONE), body: { id: 'pu_000000000000', approve: true } })
  assert.equal(r.s, 403); assert.equal(r.j.code, 'phone_use_owner_only')
  // 폰 전용 열쇠를 x-agenttalk 에 넣어도 폰 몫에 못 들어온다(방 주인 열쇠 자리가 아니다) → 401
  r = await call('/api/phone-use/next', { headers: ownerH(PHONE) })
  assert.equal(r.s, 401); assert.equal(r.j.code, 'phone_use_auth')
  // 방 주인·폰 열쇠 둘 다 /status 는 볼 수 있다
  assert.equal((await call('/api/phone-use/status', { headers: ownerH(owner) })).s, 200)
  assert.equal((await call('/api/phone-use/status', { headers: bearer(PHONE) })).s, 200)
  // 401/403 응답에 열쇠가 새지 않는다
  for (const x of [await call('/api/phone-use/next'), await call('/api/phone-use/enqueue', { method: 'POST', headers: bearer(PHONE), body: enq })]) {
    assert.ok(!x.text.includes(PHONE) && !x.text.includes(owner) && !x.text.includes(RELAY))
  }
  // PHONE_USE_TOKEN 미설정 → 통째로 503 phone_use_off
  await up({ ...baseEnv(), PHONE_USE_TOKEN: '' }, home)
  r = await call('/api/phone-use/enqueue', { method: 'POST', headers: ownerH(owner), body: enq })
  assert.equal(r.s, 503); assert.equal(r.j.code, 'phone_use_off')
  assert.equal((await call('/api/phone-use/next', { headers: bearer(PHONE) })).s, 503)
  assert.equal((await call('/api/phone-use/status', { headers: ownerH(owner) })).s, 503)
  // 다른 열쇠와 같은 값이면 503 phone_use_misconfigured (GEMS 조회용·방 주인 열쇠)
  await up({ ...baseEnv(), PHONE_USE_TOKEN: RELAY }, home)
  r = await call('/api/phone-use/status', { headers: bearer(RELAY) })
  assert.equal(r.s, 503); assert.equal(r.j.code, 'phone_use_misconfigured')
  await up({ ...baseEnv(), PHONE_USE_TOKEN: owner }, home)
  r = await call('/api/phone-use/enqueue', { method: 'POST', headers: ownerH(owner), body: enq })
  assert.equal(r.s, 503); assert.equal(r.j.code, 'phone_use_misconfigured')
  // 꺼져 있어도 기존 GEMS 중계는 그대로 동작한다(분리)
  assert.equal((await call('/api/gems/snapshot', { headers: bearer(RELAY) })).s, 200)
})

// ── 4) 서버: enqueue → next → result → status 왕복 ──────────────────────
test('왕복: enqueue → next(1회 claim) → result(step·image) → done → status', async () => {
  const home = await up(baseEnv())
  const owner = fs.readFileSync(path.join(home, 'owner.token'), 'utf8').trim()
  const steps = [
    { action: 'open_app', package_name: 'com.kakao.talk' },
    { action: 'screen_read' },
    { action: 'type_text', node_id: 'msg_input', text: '엄마 나 도착했어' },
    { action: 'scroll', direction: 'down' },
    { action: 'wait', seconds: 0.5 },
  ]
  const e = await call('/api/phone-use/enqueue', { method: 'POST', headers: ownerH(owner), body: { title: '카톡에 엄마한테 문자', by: '태콩', steps } })
  assert.equal(e.s, 200); assert.equal(e.j.ok, true); assert.equal(e.j.status, 'queued')
  assert.match(e.j.id, /^pu_[a-f0-9]{12}$/)
  assert.ok(!Number.isNaN(Date.parse(e.j.expiresAt)))
  const id = e.j.id
  // 넣은 직후 상태: queued 1건, active, last 없음
  let s = await call('/api/phone-use/status', { headers: ownerH(owner) })
  assert.equal(s.s, 200); assert.equal(s.j.version, 'phone-use-1')
  assert.equal(s.j.counts.queued, 1); assert.equal(s.j.counts.total, 1)
  assert.deepEqual(s.j.active, { id, status: 'queued', title: '카톡에 엄마한테 문자' })
  assert.equal(s.j.last, null)
  // 폰: 한 번만 집어간다(claim)
  let n = await call('/api/phone-use/next?device=z-fold7', { headers: bearer(PHONE) })
  assert.equal(n.s, 200); assert.equal(n.j.ok, true)
  assert.equal(n.j.task.id, id); assert.equal(n.j.task.status, 'claimed'); assert.equal(n.j.task.device, 'z-fold7')
  assert.deepEqual(n.j.task.steps, steps)
  assert.ok(!Number.isNaN(Date.parse(n.j.serverAt)))
  n = await call('/api/phone-use/next?device=z-fold7', { headers: bearer(PHONE) })
  assert.equal(n.s, 200); assert.equal(n.j.task, null)
  // 아직 폰이 집어가지 않은 작업에는 결과를 못 넣는다(409)
  const e2 = await call('/api/phone-use/enqueue', { method: 'POST', headers: ownerH(owner), body: { title: '두 번째', steps: [{ action: 'screen_read' }] } })
  let bad = await call('/api/phone-use/result', { method: 'POST', headers: bearer(PHONE), body: { id: e2.j.id, stepIndex: 0, status: 'step' } })
  assert.equal(bad.s, 409); assert.equal(bad.j.code, 'phone_use_state')
  // 없는 id 는 404
  bad = await call('/api/phone-use/result', { method: 'POST', headers: bearer(PHONE), body: { id: 'pu_000000000000', stepIndex: 0, status: 'step' } })
  assert.equal(bad.s, 404); assert.equal(bad.j.code, 'phone_use_not_found')
  bad = await call('/api/phone-use/status?id=pu_000000000000', { headers: ownerH(owner) })
  assert.equal(bad.s, 404); assert.equal(bad.j.code, 'phone_use_not_found')
  // 단계 결과 보고(그림 포함)
  const tinyPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  let r = await call('/api/phone-use/result', { method: 'POST', headers: bearer(PHONE), body: { id, stepIndex: 1, status: 'step', ok: true, tool: 'screen_read', short: '카톡 화면', data: { nodes: 3 }, image: { mime: 'image/png', b64: tinyPng, w: 1080, h: 2400 } } })
  assert.equal(r.s, 200); assert.equal(r.j.ok, true); assert.equal(r.j.status, 'claimed')
  // status?id 는 Task 전문(그림 포함), image=0 이면 b64 만 생략
  let t = await call(`/api/phone-use/status?id=${id}`, { headers: ownerH(owner) })
  assert.equal(t.s, 200); assert.equal(t.j.task.id, id); assert.equal(t.j.task.status, 'claimed')
  assert.equal(t.j.task.progress.stepIndex, 1); assert.equal(t.j.task.progress.tool, 'screen_read')
  assert.equal(t.j.task.results.length, 1); assert.deepEqual(t.j.task.results[0].data, { nodes: 3 })
  assert.equal(t.j.task.image.b64, tinyPng); assert.equal(t.j.task.image.mime, 'image/png'); assert.equal(t.j.task.image.w, 1080)
  t = await call(`/api/phone-use/status?id=${id}&image=0`, { headers: ownerH(owner) })
  assert.equal(t.j.task.image.b64, undefined); assert.equal(t.j.task.image.mime, 'image/png'); assert.equal(t.j.task.image.bytes, Buffer.from(tinyPng, 'base64').length)
  // 폰 토큰도 status 를 볼 수 있다
  assert.equal((await call(`/api/phone-use/status?id=${id}&image=0`, { headers: bearer(PHONE) })).s, 200)
  // 마무리 done
  r = await call('/api/phone-use/result', { method: 'POST', headers: bearer(PHONE), body: { id, stepIndex: 4, status: 'done', ok: true, summary: '문자 보냄' } })
  assert.equal(r.s, 200); assert.equal(r.j.status, 'done')
  // 같은 done 을 다시 보내도 성공(중복 요청), 다른 결과는 409 phone_use_finished
  assert.equal((await call('/api/phone-use/result', { method: 'POST', headers: bearer(PHONE), body: { id, stepIndex: 4, status: 'done' } })).s, 200)
  const late = await call('/api/phone-use/result', { method: 'POST', headers: bearer(PHONE), body: { id, stepIndex: 4, status: 'failed', error: '늦음' } })
  assert.equal(late.s, 409); assert.equal(late.j.code, 'phone_use_finished')
  // 최종 상태: done 1, active 는 아직 queued 인 두 번째 작업, last 는 방금 끝낸 작업
  s = await call('/api/phone-use/status', { headers: ownerH(owner) })
  assert.equal(s.j.counts.done, 1); assert.equal(s.j.counts.queued, 1); assert.equal(s.j.counts.total, 2)
  assert.deepEqual(s.j.active, { id: e2.j.id, status: 'queued', title: '두 번째' })
  assert.equal(s.j.last.id, id); assert.equal(s.j.last.status, 'done'); assert.equal(s.j.last.summary, '문자 보냄')
  t = await call(`/api/phone-use/status?id=${id}&image=0`, { headers: ownerH(owner) })
  assert.equal(t.j.task.status, 'done'); assert.equal(t.j.task.summary, '문자 보냄'); assert.ok(!Number.isNaN(Date.parse(t.j.task.finishedAt)))
  // 저장 파일은 0600
  assert.equal(fs.statSync(path.join(home, 'phone-use.json')).mode & 0o777, 0o600)
  // 서버를 다시 띄워도 남아 있다
  await up(baseEnv(), home)
  const again = await call('/api/phone-use/status', { headers: ownerH(owner) })
  assert.equal(again.j.counts.total, 2); assert.equal(again.j.counts.done, 1)
})

// ── 5) 서버: awaiting_approval → approve true/false ─────────────────────
test('승인: tap_text 는 awaiting_approval → approve true(진행)/false(거부), queued·claimed 취소, 그 외 409', async () => {
  const home = await up(baseEnv())
  const owner = fs.readFileSync(path.join(home, 'owner.token'), 'utf8').trim()
  const enq = (title) => call('/api/phone-use/enqueue', { method: 'POST', headers: ownerH(owner), body: { title, steps: [{ action: 'screen_read' }, { action: 'tap_text', text: '보내기' }] } })
  const id = (await enq('승인 시험')).j.id
  await call('/api/phone-use/next?device=z-fold7', { headers: bearer(PHONE) })
  // 승인 전에는 진행 불가 — tap_text 단계(1)는 승인 없이 step 결과를 못 넣는다
  let r = await call('/api/phone-use/result', { method: 'POST', headers: bearer(PHONE), body: { id, stepIndex: 1, status: 'step', ok: true } })
  assert.equal(r.s, 409); assert.equal(r.j.code, 'phone_use_approval_required')
  // 승인이 필요 없는 단계(screen_read)는 승인 없이 보고 가능
  r = await call('/api/phone-use/result', { method: 'POST', headers: bearer(PHONE), body: { id, stepIndex: 0, status: 'step', ok: true } })
  assert.equal(r.s, 200); assert.equal(r.j.status, 'claimed')
  // awaiting_approval 은 tap_text 단계(1)에서만
  r = await call('/api/phone-use/result', { method: 'POST', headers: bearer(PHONE), body: { id, stepIndex: 0, status: 'awaiting_approval' } })
  assert.equal(r.s, 400); assert.equal(r.j.code, 'phone_use_step_invalid')
  // 승인 요청 → pending
  r = await call('/api/phone-use/result', { method: 'POST', headers: bearer(PHONE), body: { id, stepIndex: 1, status: 'awaiting_approval', tool: 'tap_text', short: '「보내기」 누르기' } })
  assert.equal(r.s, 200); assert.equal(r.j.status, 'awaiting_approval'); assert.equal(r.j.approval, 'pending')
  // 같은 요청을 다시 보내면 아직 pending
  r = await call('/api/phone-use/result', { method: 'POST', headers: bearer(PHONE), body: { id, stepIndex: 1, status: 'awaiting_approval' } })
  assert.equal(r.j.approval, 'pending')
  // 승인 전에는 step·done 을 못 보낸다
  r = await call('/api/phone-use/result', { method: 'POST', headers: bearer(PHONE), body: { id, stepIndex: 1, status: 'step' } })
  assert.equal(r.s, 409); assert.equal(r.j.code, 'phone_use_state')
  // 상태: active 가 awaiting_approval
  let s = await call('/api/phone-use/status', { headers: ownerH(owner) })
  assert.equal(s.j.counts.awaiting_approval, 1); assert.equal(s.j.active.status, 'awaiting_approval')
  // approve 에 boolean 이 아니면 400
  assert.equal((await call('/api/phone-use/approve', { method: 'POST', headers: ownerH(owner), body: { id, approve: 'yes' } })).s, 400)
  // approve true → claimed + approved
  r = await call('/api/phone-use/approve', { method: 'POST', headers: ownerH(owner), body: { id, approve: true, note: '보내도 됨' } })
  assert.equal(r.s, 200); assert.equal(r.j.ok, true); assert.equal(r.j.id, id); assert.equal(r.j.status, 'claimed'); assert.equal(r.j.approval, 'approved')
  // 폰이 다시 물으면 approved
  r = await call('/api/phone-use/result', { method: 'POST', headers: bearer(PHONE), body: { id, stepIndex: 1, status: 'awaiting_approval' } })
  assert.equal(r.s, 200); assert.equal(r.j.status, 'awaiting_approval'); assert.equal(r.j.approval, 'approved')
  // 승인된 단계를 실행해 step 으로 보고
  r = await call('/api/phone-use/result', { method: 'POST', headers: bearer(PHONE), body: { id, stepIndex: 1, status: 'step', ok: true, tool: 'tap_text', short: '「보내기」 누름' } })
  assert.equal(r.s, 200); assert.equal(r.j.status, 'claimed')
  let t = await call(`/api/phone-use/status?id=${id}`, { headers: ownerH(owner) })
  assert.equal(t.j.task.note, '보내도 됨'); assert.equal(t.j.task.approval, null); assert.equal(t.j.task.stepIndex, 1)
  r = await call('/api/phone-use/result', { method: 'POST', headers: bearer(PHONE), body: { id, stepIndex: 1, status: 'done', summary: '끝' } })
  assert.equal(r.j.status, 'done')
  // 끝난 작업에 approve → 409 phone_use_not_waiting
  r = await call('/api/phone-use/approve', { method: 'POST', headers: ownerH(owner), body: { id, approve: true } })
  assert.equal(r.s, 409); assert.equal(r.j.code, 'phone_use_not_waiting')
  // 거부 흐름: awaiting_approval → approve false → denied, 폰이 다시 물으면 denied
  const id2 = (await enq('거부될 일')).j.id
  await call('/api/phone-use/next', { headers: bearer(PHONE) })
  await call('/api/phone-use/result', { method: 'POST', headers: bearer(PHONE), body: { id: id2, stepIndex: 1, status: 'awaiting_approval' } })
  r = await call('/api/phone-use/approve', { method: 'POST', headers: ownerH(owner), body: { id: id2, approve: false, note: '안 돼' } })
  assert.equal(r.s, 200); assert.equal(r.j.status, 'denied'); assert.equal(r.j.approval, 'denied')
  r = await call('/api/phone-use/result', { method: 'POST', headers: bearer(PHONE), body: { id: id2, stepIndex: 1, status: 'awaiting_approval' } })
  assert.equal(r.s, 200); assert.equal(r.j.approval, 'denied')
  r = await call('/api/phone-use/result', { method: 'POST', headers: bearer(PHONE), body: { id: id2, stepIndex: 1, status: 'step' } })
  assert.equal(r.s, 409)   // 거부된 작업은 진행 못 함
  // queued 에 approve false → cancelled, approve true → 409 phone_use_not_waiting
  const id3 = (await enq('취소될 일')).j.id
  r = await call('/api/phone-use/approve', { method: 'POST', headers: ownerH(owner), body: { id: id3, approve: true } })
  assert.equal(r.s, 409); assert.equal(r.j.code, 'phone_use_not_waiting')
  r = await call('/api/phone-use/approve', { method: 'POST', headers: ownerH(owner), body: { id: id3, approve: false } })
  assert.equal(r.j.status, 'cancelled')
  // claimed 에 approve false → cancelled
  const id4 = (await enq('집어간 뒤 취소')).j.id
  await call('/api/phone-use/next', { headers: bearer(PHONE) })
  r = await call('/api/phone-use/approve', { method: 'POST', headers: ownerH(owner), body: { id: id4, approve: false } })
  assert.equal(r.j.status, 'cancelled')
  // 없는 id approve → 404
  assert.equal((await call('/api/phone-use/approve', { method: 'POST', headers: ownerH(owner), body: { id: 'pu_000000000000', approve: true } })).s, 404)
})

// ── 5-1) 서버: tap_xy 좌표 탭 — 허용·범위 밖 400·승인 강제 ─────────────────
test('tap_xy: 0~5000 정수 허용, 범위 밖 400, 승인 없이 step 409, 승인 뒤 정상 통과', async () => {
  const home = await up(baseEnv())
  const owner = fs.readFileSync(path.join(home, 'owner.token'), 'utf8').trim()
  const enq = (body) => call('/api/phone-use/enqueue', { method: 'POST', headers: ownerH(owner), body })
  // 범위 밖·정수 아님 → 400 phone_use_step_invalid (넣지 않는다)
  for (const step of [
    { action: 'tap_xy' },
    { action: 'tap_xy', x: -1, y: 10 },
    { action: 'tap_xy', x: 10, y: -1 },
    { action: 'tap_xy', x: 5001, y: 10 },
    { action: 'tap_xy', x: 10, y: 5001 },
    { action: 'tap_xy', x: 10.5, y: 10 },
    { action: 'tap_xy', x: '10', y: 10 },
    { action: 'tap_xy', x: null, y: 10 },
    { action: 'tap_xy', x: 10, y: true },
  ]) {
    const r = await enq({ title: 'x', steps: [step] })
    assert.equal(r.s, 400, JSON.stringify(step)); assert.equal(r.j.code, 'phone_use_step_invalid', JSON.stringify(step))
  }
  // 경계값 0·5000 허용, 여분 필드는 버림
  const e = await enq({ title: '상품 리뷰 WebView 좌표 탭', by: '태콩', steps: [
    { action: 'screen_read' },
    { action: 'tap_xy', x: 0, y: 0, extra: 'x' },
    { action: 'tap_xy', x: 5000, y: 5000 },
  ] })
  assert.equal(e.s, 200); assert.equal(e.j.status, 'queued')
  const id = e.j.id
  // 폰이 집어가면 정규화된 단계가 보인다
  const n = await call('/api/phone-use/next?device=z-fold7', { headers: bearer(PHONE) })
  assert.equal(n.s, 200); assert.equal(n.j.task.id, id)
  assert.deepEqual(n.j.task.steps[1], { action: 'tap_xy', x: 0, y: 0 })
  assert.deepEqual(n.j.task.steps[2], { action: 'tap_xy', x: 5000, y: 5000 })
  // 승인 없이 tap_xy(단계 1) step 보고 → 409 phone_use_approval_required
  let r = await call('/api/phone-use/result', { method: 'POST', headers: bearer(PHONE), body: { id, stepIndex: 1, status: 'step', ok: true } })
  assert.equal(r.s, 409); assert.equal(r.j.code, 'phone_use_approval_required')
  // awaiting_approval 은 tap_xy 단계에서도 받는다 → pending
  r = await call('/api/phone-use/result', { method: 'POST', headers: bearer(PHONE), body: { id, stepIndex: 1, status: 'awaiting_approval', tool: 'tap_xy', short: '(120, 480) 누르기' } })
  assert.equal(r.s, 200); assert.equal(r.j.status, 'awaiting_approval'); assert.equal(r.j.approval, 'pending')
  // 승인 전 step → 409 phone_use_state
  r = await call('/api/phone-use/result', { method: 'POST', headers: bearer(PHONE), body: { id, stepIndex: 1, status: 'step' } })
  assert.equal(r.s, 409); assert.equal(r.j.code, 'phone_use_state')
  // 방 주인 approve:true → claimed + approved
  r = await call('/api/phone-use/approve', { method: 'POST', headers: ownerH(owner), body: { id, approve: true, note: '좌표 탭 승인' } })
  assert.equal(r.s, 200); assert.equal(r.j.status, 'claimed'); assert.equal(r.j.approval, 'approved')
  // 폰이 다시 물으면 approved
  r = await call('/api/phone-use/result', { method: 'POST', headers: bearer(PHONE), body: { id, stepIndex: 1, status: 'awaiting_approval' } })
  assert.equal(r.s, 200); assert.equal(r.j.approval, 'approved')
  // 승인된 tap_xy 단계는 step 으로 통과
  r = await call('/api/phone-use/result', { method: 'POST', headers: bearer(PHONE), body: { id, stepIndex: 1, status: 'step', ok: true, tool: 'tap_xy', short: '눌렀다' } })
  assert.equal(r.s, 200); assert.equal(r.j.status, 'claimed')
  // 다음 tap_xy(단계 2)는 앞 승인이 지워져 다시 승인을 묻는다
  r = await call('/api/phone-use/result', { method: 'POST', headers: bearer(PHONE), body: { id, stepIndex: 2, status: 'step', ok: true } })
  assert.equal(r.s, 409); assert.equal(r.j.code, 'phone_use_approval_required')
  r = await call('/api/phone-use/result', { method: 'POST', headers: bearer(PHONE), body: { id, stepIndex: 2, status: 'awaiting_approval' } })
  assert.equal(r.s, 200); assert.equal(r.j.approval, 'pending')
  r = await call('/api/phone-use/approve', { method: 'POST', headers: ownerH(owner), body: { id, approve: true } })
  assert.equal(r.j.status, 'claimed'); assert.equal(r.j.approval, 'approved')
  r = await call('/api/phone-use/result', { method: 'POST', headers: bearer(PHONE), body: { id, stepIndex: 2, status: 'step', ok: true } })
  assert.equal(r.s, 200); assert.equal(r.j.status, 'claimed')
  r = await call('/api/phone-use/result', { method: 'POST', headers: bearer(PHONE), body: { id, stepIndex: 2, status: 'done', summary: '좌표 탭 완료' } })
  assert.equal(r.s, 200); assert.equal(r.j.status, 'done')
  // 승인이 필요 없는 단계(screen_read)는 여전히 awaiting_approval 400
  const id2 = (await enq({ title: '일반 단계', steps: [{ action: 'screen_read' }] })).j.id
  await call('/api/phone-use/next', { headers: bearer(PHONE) })
  r = await call('/api/phone-use/result', { method: 'POST', headers: bearer(PHONE), body: { id: id2, stepIndex: 0, status: 'awaiting_approval' } })
  assert.equal(r.s, 400); assert.equal(r.j.code, 'phone_use_step_invalid')
})

// ── 6) 서버: 검증·상한·대기 5건·본문 1MB ─────────────────────────────────
test('검증·상한: 잘못된 단계 400, 대기 5건 초과 409 phone_use_queue_full, 본문 1MB 초과 413, 메서드 405', async () => {
  const home = await up(baseEnv())
  const owner = fs.readFileSync(path.join(home, 'owner.token'), 'utf8').trim()
  const enq = (body) => call('/api/phone-use/enqueue', { method: 'POST', headers: ownerH(owner), body })
  // 허용 밖 동작·단계 수·값 범위 → 400 (넣지 않는다)
  for (const a of FORBIDDEN_ACTIONS) {
    const r = await enq({ title: 'x', steps: [{ action: a }] })
    assert.equal(r.s, 400, a); assert.equal(r.j.code, 'phone_use_action_forbidden', a)
  }
  for (const steps of [[], Array.from({ length: 13 }, () => ({ action: 'screen_read' })), 'screen_read', null, {}]) {
    const r = await enq({ title: 'x', steps })
    assert.equal(r.s, 400, JSON.stringify(steps)); assert.equal(r.j.code, 'phone_use_step_invalid')
  }
  for (const step of [
    { action: 'type_text', node_id: 'n', text: '가'.repeat(2001) },
    { action: 'tap_text', text: '가'.repeat(61) },
    { action: 'open_app', package_name: 'kakao' },
    { action: 'open_app', package_name: 'com..kakao' },
    { action: 'open_app', package_name: '1com.kakao' },
    { action: 'wait', seconds: 0.1 },
    { action: 'wait', seconds: 5.5 },
    { action: 'wait', seconds: '1' },
    { action: 'scroll', direction: 'diagonal' },
    { action: 'dial' },
  ]) {
    const r = await enq({ title: 'x', steps: [step] })
    assert.equal(r.s, 400, JSON.stringify(step)); assert.equal(r.j.code, 'phone_use_step_invalid', JSON.stringify(step))
  }
  for (const body of [{ title: '', steps: [{ action: 'screen_read' }] }, { title: '가'.repeat(81), steps: [{ action: 'screen_read' }] }, { title: 'x', steps: [{ action: 'screen_read' }], ttlSec: 0 }, { title: 'x', steps: [{ action: 'screen_read' }], ttlSec: '60' }, { steps: [{ action: 'screen_read' }] }, [], 'null']) {
    const r = await enq(body)
    assert.equal(r.s, 400, JSON.stringify(body)); assert.equal(r.j.code, 'phone_use_invalid', JSON.stringify(body))
  }
  // JSON 아님 → 400, 본문 1MB 초과 → 413
  let r = await enq('not json')
  assert.equal(r.s, 400); assert.equal(r.j.code, 'phone_use_invalid')
  r = await enq({ title: 'big', steps: [{ action: 'screen_read' }], pad: 'x'.repeat(1_100_000) })
  assert.equal(r.s, 413); assert.equal(r.j.code, 'phone_use_too_large')
  // 메서드·경로
  r = await call('/api/phone-use/enqueue', { headers: ownerH(owner) })
  assert.equal(r.s, 405); assert.equal(r.j.code, 'phone_use_method')
  r = await call('/api/phone-use/next', { method: 'POST', headers: bearer(PHONE), body: {} })
  assert.equal(r.s, 405)
  r = await call('/api/phone-use/enqueue/extra', { method: 'POST', headers: ownerH(owner), body: { title: 'x', steps: [{ action: 'screen_read' }] } })
  assert.equal(r.s, 400); assert.equal(r.j.code, 'phone_use_path')
  r = await call('/api/phone-use/zzz', { headers: ownerH(owner) })
  assert.equal(r.s, 404); assert.equal(r.j.code, 'phone_use_not_found')
  // 대기 상한 5건: 5건까지는 200, 6번째는 409 phone_use_queue_full (12단계·2000자·60자·0.3초·5초는 허용)
  const okSteps = [
    { action: 'type_text', node_id: 'n', text: '가'.repeat(2000) },
    { action: 'tap_text', text: '가'.repeat(60) },
    { action: 'open_app', package_name: 'com.kakao.talk' },
    { action: 'wait', seconds: 0.3 },
    { action: 'wait', seconds: 5 },
    { action: 'scroll', direction: 'up' },
    { action: 'back' }, { action: 'home' }, { action: 'screen_read' }, { action: 'screen_read' }, { action: 'screen_read' }, { action: 'screen_read' },
  ]
  const ids = []
  for (let i = 0; i < 5; i++) {
    const x = await enq({ title: `대기 ${i + 1}`, steps: i === 0 ? okSteps : [{ action: 'screen_read' }] })
    assert.equal(x.s, 200, `대기 ${i + 1}`); assert.equal(x.j.status, 'queued'); ids.push(x.j.id)
  }
  r = await enq({ title: '여섯 번째', steps: [{ action: 'screen_read' }] })
  assert.equal(r.s, 409); assert.equal(r.j.code, 'phone_use_queue_full')
  // 집어간(claimed) 작업도 대기로 센다 → 여전히 409
  await call('/api/phone-use/next', { headers: bearer(PHONE) })
  assert.equal((await enq({ title: '여섯 번째', steps: [{ action: 'screen_read' }] })).s, 409)
  // 하나를 취소하면 다시 넣을 수 있다
  await call('/api/phone-use/approve', { method: 'POST', headers: ownerH(owner), body: { id: ids[1], approve: false } })
  r = await enq({ title: '자리 났다', steps: [{ action: 'screen_read' }] })
  assert.equal(r.s, 200); assert.equal(r.j.status, 'queued')
  // 이미지 400KB 초과 → 413
  const id = r.j.id
  for (let i = 0; i < 4; i++) await call('/api/phone-use/next', { headers: bearer(PHONE) })   // 앞선 대기 3건 + 방금 넣은 것을 집는다
  const tooBig = Buffer.alloc(MAX_IMAGE_BYTES + 1024, 5).toString('base64')
  r = await call('/api/phone-use/result', { method: 'POST', headers: bearer(PHONE), body: { id, stepIndex: 0, status: 'step', image: { mime: 'image/png', b64: tooBig } } })
  assert.equal(r.s, 413); assert.equal(r.j.code, 'phone_use_image_too_large')
  r = await call('/api/phone-use/result', { method: 'POST', headers: bearer(PHONE), body: { id, stepIndex: 0, status: 'step', image: { mime: 'image/gif', b64: 'AAAA' } } })
  assert.equal(r.s, 400); assert.equal(r.j.code, 'phone_use_invalid')
})

// ── 7) 서버: 만료·동시 next 1건만 claim ─────────────────────────────────
test('만료(ttlSec 1 → 1.2초 뒤 expired), 동시 next 요청은 1건만 claim', async () => {
  const home = await up(baseEnv())
  const owner = fs.readFileSync(path.join(home, 'owner.token'), 'utf8').trim()
  const enq = (body) => call('/api/phone-use/enqueue', { method: 'POST', headers: ownerH(owner), body })
  // 동시 next 8개 → 하나만 집어간다
  const e = await enq({ title: '동시 집기', steps: [{ action: 'screen_read' }] })
  assert.equal(e.s, 200)
  const many = await Promise.all(Array.from({ length: 8 }, () => call('/api/phone-use/next?device=z-fold7', { headers: bearer(PHONE) })))
  assert.ok(many.every((x) => x.s === 200))
  const got = many.filter((x) => x.j.task !== null)
  assert.equal(got.length, 1); assert.equal(got[0].j.task.id, e.j.id)
  assert.ok(many.every((x) => x.j.serverAt))
  await call('/api/phone-use/result', { method: 'POST', headers: bearer(PHONE), body: { id: e.j.id, stepIndex: 0, status: 'done', summary: '동시 집기 끝' } })
  // 만료: ttlSec 1 → 집어가지 않으면 1.2초 뒤 expired, next 는 null
  const ex = await enq({ title: '곧 만료', steps: [{ action: 'screen_read' }], ttlSec: 1 })
  assert.equal(ex.s, 200)
  await nap(1250)
  const n = await call('/api/phone-use/next', { headers: bearer(PHONE) })
  assert.equal(n.s, 200); assert.equal(n.j.task, null)
  const t = await call(`/api/phone-use/status?id=${ex.j.id}`, { headers: ownerH(owner) })
  assert.equal(t.j.task.status, 'expired')
  let r = await call('/api/phone-use/result', { method: 'POST', headers: bearer(PHONE), body: { id: ex.j.id, stepIndex: 0, status: 'step', ok: true } })
  assert.equal(r.s, 409); assert.equal(r.j.code, 'phone_use_expired')
  r = await call('/api/phone-use/approve', { method: 'POST', headers: ownerH(owner), body: { id: ex.j.id, approve: false } })
  assert.equal(r.s, 409); assert.equal(r.j.code, 'phone_use_not_waiting')
  // 집어간 뒤 만료돼도 결과를 못 넣는다
  const ex2 = await enq({ title: '집은 뒤 만료', steps: [{ action: 'screen_read' }], ttlSec: 1 })
  const n2 = await call('/api/phone-use/next', { headers: bearer(PHONE) })
  assert.equal(n2.j.task.id, ex2.j.id)
  await nap(1250)
  r = await call('/api/phone-use/result', { method: 'POST', headers: bearer(PHONE), body: { id: ex2.j.id, stepIndex: 0, status: 'done' } })
  assert.equal(r.s, 409); assert.equal(r.j.code, 'phone_use_expired')
  const s = await call('/api/phone-use/status', { headers: ownerH(owner) })
  assert.equal(s.j.counts.expired, 2); assert.equal(s.j.active, null)
})
