// 원격 폰유즈 중계(12-27): 방 주인이 넣은 작업(steps)을 폰 앱이 집어(claim) 실행 보고하는지.
// 보는 것: ①폰 전용 열쇠 분리(미설정·충돌 503, 무인증·오답 401, owner↔phone 역할 분리 403)
// ②enqueue → next(1회 claim) → result → status 왕복 ③awaiting_approval → approve true/false·취소·409 (tap_text·tap_xy)
// ④허용 밖 동작 400·값 범위 400(steps 12·type_text 2000·tap_text 60·tap_xy 0~5000·open_app 패키지명·wait 0.3~5)
// ⑤대기 5건 초과 409·만료·동시 next 1건만 claim·본문 1MB 초과 413·이미지 400KB·20건 보관·8MB 이미지 정리
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'
import http from 'node:http'
import { createHash, randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import {
  createPhoneUseRelay, normalizeStep, PHONE_USE_VERSION, ACTIONS, APPROVAL_ACTIONS, FORBIDDEN_ACTIONS, MAX_COORD,
  MAX_TYPE_TEXT, MAX_TAP_TEXT, MAX_IMAGE_BYTES, MAX_IMAGE_B64, MAX_FILE_BYTES,
  DENY_PACKAGES, isDeniedPackage, matchesAutoApprove,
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

// ── WebSocket 시험 클라이언트(외부 의존성 없이 RFC 6455 최소 구현) ─────────
//  서버는 마스킹 없는 프레임을 보내고, 클라이언트 → 서버는 반드시 마스킹해서 보낸다.
function wsOpen(headers = {}, query = '', port = PORT) {
  return new Promise((resolve, reject) => {
    const key = randomBytes(16).toString('base64')
    const req = http.request({ host: '127.0.0.1', port, path: '/api/phone-use/ws' + query, method: 'GET', headers: {
      Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': key, 'Sec-WebSocket-Version': '13', ...headers,
    } })
    req.on('upgrade', (res, socket, head) => {
      const expect = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
      const c = { status: res.statusCode, headers: res.headers, socket, expectAccept: res.headers['sec-websocket-accept'] === expect, messages: [], waiters: new Set(), buf: Buffer.alloc(0), closed: false, onMessage: null }
      const feed = (d) => {
        c.buf = Buffer.concat([c.buf, d])
        for (;;) {
          const b = c.buf
          if (b.length < 2) return
          const op = b[0] & 0x0f
          let len = b[1] & 0x7f, off = 2
          if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); off = 4 }
          else if (len === 127) { if (b.length < 10) return; len = Number(b.readBigUInt64BE(2)); off = 10 }
          if (b.length < off + len) return
          const payload = b.subarray(off, off + len)
          c.buf = b.subarray(off + len)
          if (op === 0x1) {
            const text = payload.toString('utf8')
            let json = null; try { json = JSON.parse(text) } catch {}
            const m = { text, json }
            c.messages.push(m)
            try { c.onMessage?.(m) } catch { /* 시험 콜록 오류 무시 */ }
            for (const w of [...c.waiters]) w()
          } else if (op === 0x8) { c.closed = true }
        }
      }
      if (head && head.length) feed(head)
      socket.on('data', feed)
      socket.on('close', () => { c.closed = true })
      resolve(c)
    })
    req.on('response', (res) => { res.resume(); resolve({ status: res.statusCode, headers: res.headers, socket: null }) })
    req.on('error', reject)
    req.end()
  })
}
function wsSendText(c, text) {
  const payload = Buffer.from(text, 'utf8')
  const mask = randomBytes(4)
  let head
  if (payload.length < 126) head = Buffer.from([0x81, 0x80 | payload.length])
  else { head = Buffer.alloc(4); head[0] = 0x81; head[1] = 0x80 | 126; head.writeUInt16BE(payload.length, 2) }
  const masked = Buffer.alloc(payload.length)
  for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i & 3]
  c.socket.write(Buffer.concat([head, mask, masked]))
}
function wsNext(c, pred, waitMs = 2500) {
  return new Promise((resolve, reject) => {
    let t = null
    const check = () => {
      const hit = c.messages.find(pred)
      if (hit) { if (t) clearTimeout(t); c.waiters.delete(check); resolve(hit); return true }
      return false
    }
    if (check()) return
    t = setTimeout(() => { c.waiters.delete(check); reject(new Error('WS 메시지를 받지 못했습니다')) }, waitMs)
    c.waiters.add(check)
  })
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

// ── 8) v2 ① 경량 노드 전용(nodesOnly) ──────────────────────────────────
test('nodesOnly: screen_read 선택 boolean — 기본 없음, true만 남김, 비boolean 400', () => {
  assert.deepEqual(normalizeStep({ action: 'screen_read', nodesOnly: true }), { action: 'screen_read', nodesOnly: true })
  assert.deepEqual(normalizeStep({ action: 'screen_read', nodesOnly: false }), { action: 'screen_read' })
  assert.deepEqual(normalizeStep({ action: 'screen_read', nodesOnly: true, extra: 1 }), { action: 'screen_read', nodesOnly: true })
  assert.deepEqual(normalizeStep({ action: 'screen_read' }), { action: 'screen_read' })
  for (const v of ['true', 1, 0, null, {}, []]) {
    assert.throws(() => normalizeStep({ action: 'screen_read', nodesOnly: v }), (e) => e.status === 400 && e.code === 'phone_use_step_invalid', JSON.stringify(v))
  }
  // 다른 동작에는 nodesOnly가 실리지 않는다(여분 필드는 버림)
  assert.deepEqual(normalizeStep({ action: 'back', nodesOnly: true }), { action: 'back' })
  assert.deepEqual(normalizeStep({ action: 'wait', seconds: 1, nodesOnly: true }), { action: 'wait', seconds: 1 })
})

// ── 9) v2 ③ autoApprove 단계 필드·denylist 판별 ─────────────────────────
test('autoApprove 필드·denylist: tap_text·tap_xy만 검증, 금융·결제·설정 패키지 판별, 화이트리스트 매칭', () => {
  assert.deepEqual(normalizeStep({ action: 'tap_text', text: '보내기', autoApprove: true, pkg: 'com.coupang.mobile' }), { action: 'tap_text', text: '보내기', autoApprove: true, pkg: 'com.coupang.mobile' })
  assert.deepEqual(normalizeStep({ action: 'tap_xy', x: 10, y: 20, autoApprove: false, pkg: 'com.coupang.mobile' }), { action: 'tap_xy', x: 10, y: 20, pkg: 'com.coupang.mobile' })
  assert.deepEqual(normalizeStep({ action: 'tap_text', text: 'ok', autoApprove: false }), { action: 'tap_text', text: 'ok' })
  assert.throws(() => normalizeStep({ action: 'tap_text', text: 'ok', autoApprove: 'yes' }), (e) => e.status === 400 && e.code === 'phone_use_step_invalid')
  assert.throws(() => normalizeStep({ action: 'tap_xy', x: 1, y: 2, pkg: 'not a package' }), (e) => e.status === 400 && e.code === 'phone_use_step_invalid')
  assert.throws(() => normalizeStep({ action: 'tap_xy', x: 1, y: 2, pkg: null }), (e) => e.status === 400)
  // 승인 대상이 아닌 단계의 autoApprove·pkg는 여분 필드로 버림
  assert.deepEqual(normalizeStep({ action: 'screen_read', autoApprove: true, pkg: 'com.coupang.mobile' }), { action: 'screen_read' })
  // denylist(금융·결제·보안·설정) — 대표 항목
  for (const pkg of ['com.kakaopay.app', 'com.kakaopay.pay', 'viva.republica.toss', 'com.kbstar.kbbanking', 'com.shinhan.sbanking', 'com.hanabank.ebanking', 'com.wooribank.smart', 'com.nh.nhbank', 'com.nh.card', 'com.ibk.ibkbank', 'com.kbbank.kbank', 'com.kakaobank.channel', 'com.samsung.android.spay', 'com.android.settings', 'com.sec.android.app.samsungapps', 'com.naverfin.paynow', 'com.nhn.android.pay', 'com.payco', 'com.dunamu.exchange', 'com.kbcard.kbcard', 'com.kiwoom.hight']) {
    assert.equal(isDeniedPackage(pkg), true, pkg)
  }
  assert.ok(DENY_PACKAGES.includes('com.android.settings') && DENY_PACKAGES.includes('viva.republica.toss') && DENY_PACKAGES.includes('com.kakaopay.*'))
  // 쇼핑·메신저(허용 앱)는 걸리지 않는다
  for (const pkg of ['com.coupang.mobile', 'com.kakao.talk', 'com.nhn.android.search', 'com.musinsa.app', 'com.taekyeong.phonelink']) assert.equal(isDeniedPackage(pkg), false, pkg)
  assert.equal(matchesAutoApprove('com.coupang.mobile', ['com.coupang.mobile']), true)
  assert.equal(matchesAutoApprove('com.coupang.mobile', ['com.coupang.*']), true)
  assert.equal(matchesAutoApprove('com.coupang.mobile.play', ['com.coupang.*']), true)
  assert.equal(matchesAutoApprove('com.coupang.mobile', ['com.coupang.mobile2']), false)
  assert.equal(matchesAutoApprove('com.kakao.talk', ['com.coupang.*']), false)
})

// ── 10) v2 ③ config API·화이트리스트 자동 통과 왕복 ─────────────────────
test('config·자동 통과: 화이트리스트 저장/복원, 금융 denylist 400 거부, tap 단계 autoApprove 판정과 step 통과', async () => {
  const home = await up(baseEnv())
  const owner = fs.readFileSync(path.join(home, 'owner.token'), 'utf8').trim()
  // 기본값 []
  let r = await call('/api/phone-use/config', { headers: ownerH(owner) })
  assert.equal(r.s, 200); assert.deepEqual(r.j.autoApprovePackages, [])
  // 인증: 무인증 401, 폰 전용 열쇠 403 owner_only
  assert.equal((await call('/api/phone-use/config')).s, 401)
  assert.equal((await call('/api/phone-use/config', { headers: bearer(PHONE) })).s, 403)
  assert.equal((await call('/api/phone-use/config', { method: 'POST', headers: bearer(PHONE), body: { autoApprovePackages: ['com.coupang.mobile'] } })).s, 403)
  // 금융·결제·보안·설정 denylist 등록 자체를 400으로 거부
  for (const bad of ['com.kakaopay.app', 'com.kakaopay.*', 'viva.republica.toss', 'com.kbstar.kbbanking', 'com.kbstar.*', 'com.shinhan.sbanking', 'com.hanabank.ebanking', 'com.wooribank.smart', 'com.nh.nhbank', 'com.ibk.ibkbank', 'com.kbbank.kbank', 'com.samsung.android.spay', 'com.android.settings', 'com.sec.android.app.samsungapps']) {
    r = await call('/api/phone-use/config', { method: 'POST', headers: ownerH(owner), body: { autoApprovePackages: [bad] } })
    assert.equal(r.s, 400, bad); assert.equal(r.j.code, 'phone_use_autoapprove_denied', bad)
  }
  for (const body of [{}, { autoApprovePackages: 'com.coupang.mobile' }, { autoApprovePackages: ['not a package'] }, { autoApprovePackages: [123] }, []]) {
    r = await call('/api/phone-use/config', { method: 'POST', headers: ownerH(owner), body })
    assert.equal(r.s, 400, JSON.stringify(body))
  }
  assert.equal((await call('/api/phone-use/config', { method: 'PUT', headers: ownerH(owner) })).s, 405)
  // 허용 목록 저장(중복은 하나로)
  r = await call('/api/phone-use/config', { method: 'POST', headers: ownerH(owner), body: { autoApprovePackages: ['com.coupang.mobile', 'com.coupang.mobile', 'com.musinsa.*'] } })
  assert.equal(r.s, 200); assert.deepEqual(r.j.autoApprovePackages, ['com.coupang.mobile', 'com.musinsa.*'])
  r = await call('/api/phone-use/config', { headers: ownerH(owner) })
  assert.deepEqual(r.j.autoApprovePackages, ['com.coupang.mobile', 'com.musinsa.*'])
  // enqueue: 화이트리스트 pkg → autoApprove true / 명시 true → true / denylist pkg → 없음 / 비허용 pkg → 없음
  const steps = [
    { action: 'screen_read', nodesOnly: true },
    { action: 'tap_text', text: '리뷰 작성', pkg: 'com.coupang.mobile' },
    { action: 'tap_xy', x: 300, y: 1142, autoApprove: true, pkg: 'com.coupang.mobile' },
    { action: 'tap_text', text: '결제', autoApprove: true, pkg: 'com.kbstar.kbbanking' },
    { action: 'tap_text', text: '아무거나', pkg: 'com.unknown.app' },
    { action: 'tap_text', text: '명시만', autoApprove: true },
    { action: 'tap_text', text: '무신사', pkg: 'com.musinsa.app' },
  ]
  const e = await call('/api/phone-use/enqueue', { method: 'POST', headers: ownerH(owner), body: { title: '자동 통과 시험', steps } })
  assert.equal(e.s, 200)
  const id = e.j.id
  assert.equal(e.j.steps[0].nodesOnly, true)
  assert.equal(e.j.steps[1].autoApprove, true)       // pkg가 화이트리스트
  assert.equal(e.j.steps[2].autoApprove, true)       // 명시 + 화이트리스트
  assert.equal(e.j.steps[3].autoApprove, undefined)  // 금융 denylist — 자동 통과 불가
  assert.equal(e.j.steps[4].autoApprove, undefined)  // 허용 목록 밖
  assert.equal(e.j.steps[5].autoApprove, true)       // autoApprove:true 명시(denylist 아님)
  assert.equal(e.j.steps[6].autoApprove, true)       // com.musinsa.* 접두어
  // next: 폰이 받는 단계에도 autoApprove·nodesOnly 유지
  let n = await call('/api/phone-use/next?device=z-fold7', { headers: bearer(PHONE) })
  assert.equal(n.s, 200); assert.equal(n.j.task.id, id)
  assert.equal(n.j.task.steps[0].nodesOnly, true)
  assert.equal(n.j.task.steps[1].autoApprove, true)
  assert.equal(n.j.task.steps[3].autoApprove, undefined)
  // 자동 통과 단계(1): awaiting_approval 왕복 없이 step 보고 통과 + 결과 기록에 autoApproved 남음
  r = await call('/api/phone-use/result', { method: 'POST', headers: bearer(PHONE), body: { id, stepIndex: 1, status: 'step', ok: true, tool: 'click_by_text', short: '눌렀다' } })
  assert.equal(r.s, 200); assert.equal(r.j.status, 'claimed')
  let t = await call(`/api/phone-use/status?id=${id}&image=0`, { headers: ownerH(owner) })
  assert.equal(t.j.task.results.find((x) => x.stepIndex === 1).autoApproved, true)
  // 구버전 앱처럼 autoApprove 단계(2)에 awaiting_approval을 물어도 바로 approved (왕복 0)
  r = await call('/api/phone-use/result', { method: 'POST', headers: bearer(PHONE), body: { id, stepIndex: 2, status: 'awaiting_approval', tool: 'tap_xy', short: '(300, 1142) 누르기' } })
  assert.equal(r.s, 200); assert.equal(r.j.approval, 'approved')
  r = await call('/api/phone-use/result', { method: 'POST', headers: bearer(PHONE), body: { id, stepIndex: 2, status: 'step', ok: true, tool: 'tap_xy', short: '눌렀다' } })
  assert.equal(r.s, 200)
  // 자동 통과가 아닌 tap 단계(3, 금융 denylist): 승인 없이 step → 409, awaiting_approval → pending (승인 강제 유지)
  r = await call('/api/phone-use/result', { method: 'POST', headers: bearer(PHONE), body: { id, stepIndex: 3, status: 'step', ok: true } })
  assert.equal(r.s, 409); assert.equal(r.j.code, 'phone_use_approval_required')
  r = await call('/api/phone-use/result', { method: 'POST', headers: bearer(PHONE), body: { id, stepIndex: 3, status: 'awaiting_approval' } })
  assert.equal(r.s, 200); assert.equal(r.j.approval, 'pending')
  // 주인이 approve:false → denied (자동 통과 아님)
  r = await call('/api/phone-use/approve', { method: 'POST', headers: ownerH(owner), body: { id, approve: false, note: '금융 앱은 안 돼' } })
  assert.equal(r.s, 200); assert.equal(r.j.status, 'denied')
  // 설정은 phone-use.json에 저장되어 서버를 다시 띄워도 남는다
  const saved = JSON.parse(fs.readFileSync(path.join(home, 'phone-use.json'), 'utf8'))
  assert.deepEqual(saved.config.autoApprovePackages, ['com.coupang.mobile', 'com.musinsa.*'])
  await up(baseEnv(), home)
  r = await call('/api/phone-use/config', { headers: ownerH(owner) })
  assert.deepEqual(r.j.autoApprovePackages, ['com.coupang.mobile', 'com.musinsa.*'])
  // 빈 목록으로 되돌리기
  r = await call('/api/phone-use/config', { method: 'POST', headers: ownerH(owner), body: { autoApprovePackages: [] } })
  assert.equal(r.s, 200); assert.deepEqual(r.j.autoApprovePackages, [])
})

// ── 11) v2 ② WebSocket 인증·Push·wsConnected ───────────────────────────
test('WebSocket: 헤더 열쇠만(401) · 101 연결 · task_ready/approval_updated Push · status wsConnected · 기존 HTTP 폴백', async () => {
  const home = await up(baseEnv())
  const owner = fs.readFileSync(path.join(home, 'owner.token'), 'utf8').trim()
  // 연결 전 wsConnected false
  assert.equal((await call('/api/phone-use/status', { headers: ownerH(owner) })).j.wsConnected, false)
  // 무인증·틀린 열쇠·방 주인 열쇠·GEMS 열쇠 → 401
  for (const h of [{}, bearer(PHONE_ALT), ownerH(owner), bearer(RELAY), phoneH(PHONE_ALT)]) {
    const x = await wsOpen(h)
    assert.equal(x.status, 401, JSON.stringify(h))
    x.socket?.destroy()
  }
  // 쿼리 문자열 열쇠는 받지 않는다 → 401
  let x = await wsOpen({}, `?token=${PHONE}`)
  assert.equal(x.status, 401); x.socket?.destroy()
  // 정상 연결: 101 + Sec-WebSocket-Accept
  const c = await wsOpen(bearer(PHONE))
  assert.equal(c.status, 101); assert.equal(c.expectAccept, true)
  // 연결 직후 ping → JSON pong 응답
  const first = await wsNext(c, (m) => m.json && m.json.type === 'ping')
  assert.equal(first.json.type, 'ping')
  wsSendText(c, JSON.stringify({ type: 'pong' }))
  // status wsConnected true (방 주인·폰 전용 열쇠 둘 다)
  let s = await call('/api/phone-use/status', { headers: ownerH(owner) })
  assert.equal(s.j.wsConnected, true)
  assert.equal((await call('/api/phone-use/status', { headers: bearer(PHONE) })).j.wsConnected, true)
  // enqueue → task_ready Push
  const e = await call('/api/phone-use/enqueue', { method: 'POST', headers: ownerH(owner), body: { title: 'WS 시험', steps: [{ action: 'screen_read' }, { action: 'tap_text', text: '보내기' }] } })
  assert.equal(e.s, 200)
  let m = await wsNext(c, (v) => v.json && v.json.type === 'task_ready' && v.json.taskId === e.j.id)
  assert.deepEqual(m.json, { type: 'task_ready', taskId: e.j.id })
  // 폰이 집고 awaiting_approval → 주인 approve → approval_updated approved Push
  await call('/api/phone-use/next?device=z-fold7', { headers: bearer(PHONE) })
  await call('/api/phone-use/result', { method: 'POST', headers: bearer(PHONE), body: { id: e.j.id, stepIndex: 1, status: 'awaiting_approval' } })
  const ap = await call('/api/phone-use/approve', { method: 'POST', headers: ownerH(owner), body: { id: e.j.id, approve: true } })
  assert.equal(ap.s, 200)
  m = await wsNext(c, (v) => v.json && v.json.type === 'approval_updated' && v.json.taskId === e.j.id)
  assert.deepEqual(m.json, { type: 'approval_updated', taskId: e.j.id, decision: 'approved' })
  // 거부 → decision denied Push
  const e2 = await call('/api/phone-use/enqueue', { method: 'POST', headers: ownerH(owner), body: { title: 'WS 거부', steps: [{ action: 'screen_read' }, { action: 'tap_text', text: '보내기' }] } })
  await call('/api/phone-use/next?device=z-fold7', { headers: bearer(PHONE) })
  await call('/api/phone-use/result', { method: 'POST', headers: bearer(PHONE), body: { id: e2.j.id, stepIndex: 1, status: 'awaiting_approval' } })
  await call('/api/phone-use/approve', { method: 'POST', headers: ownerH(owner), body: { id: e2.j.id, approve: false } })
  m = await wsNext(c, (v) => v.json && v.json.type === 'approval_updated' && v.json.taskId === e2.j.id)
  assert.equal(m.json.decision, 'denied')
  // 업그레이드 아닌 HTTP GET /api/phone-use/ws → 426
  const plain = await call('/api/phone-use/ws', { headers: ownerH(owner) })
  assert.equal(plain.s, 426); assert.equal(plain.j.code, 'phone_use_ws_upgrade')
  // 연결을 닫으면 wsConnected false, 기존 HTTP 폴링은 그대로 동작
  c.socket.destroy()
  for (let i = 0; i < 40; i++) { s = await call('/api/phone-use/status', { headers: ownerH(owner) }); if (s.j.wsConnected === false) break; await nap(50) }
  assert.equal(s.j.wsConnected, false)
  const n = await call('/api/phone-use/next?device=z-fold7', { headers: bearer(PHONE) })
  assert.equal(n.s, 200); assert.equal(n.j.ok, true)
  assert.equal((await call('/api/phone-use/status', { headers: ownerH(owner) })).j.wsConnected, false)
})

// ── 12) v2 ② WebSocket 모듈: ping/pong keepalive(주기 축소로 시험) ──────
test('WebSocket 모듈: ping 주기(기본 25초, 시험은 60ms) — pong 답하면 유지, 3주기 무응답이면 서버가 닫음', async () => {
  const dir = tmp(), UNIT = 'unit-ws-token-0123456789'
  const relay = createPhoneUseRelay({ home: dir, token: UNIT, wsPingMs: 60 })
  const srv = http.createServer((q, s) => { s.writeHead(404); s.end() })
  srv.on('upgrade', (q, socket, head) => relay.handleUpgrade(q, socket, head))
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok))
  const port = srv.address().port
  const c = await wsOpen(bearer(UNIT), '', port)
  assert.equal(c.status, 101); assert.equal(c.expectAccept, true)
  assert.equal(relay.wsConnected, true)
  assert.equal(relay.status({}).wsConnected, true)
  // ping을 받으면 JSON pong으로 답한다
  let pings = 0
  c.onMessage = (v) => { if (v.json && v.json.type === 'ping') { pings++; wsSendText(c, JSON.stringify({ type: 'pong' })) } }
  await nap(240)
  assert.ok(pings >= 2, `pings=${pings}`)
  assert.equal(relay.wsConnected, true)
  // pong을 멈추면 3주기(180ms) 뒤 서버가 닫는다
  c.onMessage = null
  for (let i = 0; i < 60 && relay.wsConnected; i++) await nap(25)
  assert.equal(relay.wsConnected, false)
  assert.equal(relay.status({}).wsConnected, false)
  c.socket.destroy()
  await new Promise((ok) => srv.close(ok))
})
