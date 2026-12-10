// 공개 신호 엔드포인트(12-10): 실제 서버를 임시 폴더·다른 포트에 띄워 본다.
// 인증 없이 부를 수 있고, 돌려주는 것은 { ok, next, changed } 뿐인지 / 새 글에 바로 깨어나는지 / 만료·404·상한·정리.
import test, { before } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { spawn } from 'node:child_process'; import http from 'node:http'
const D = path.resolve(import.meta.dirname, '..'), H = fs.mkdtempSync(path.join(os.tmpdir(), 'agenttalk-sig-')), PORT = 48980, B = `http://127.0.0.1:${PORT}`
// 바깥 주소로 부른 것처럼(Host 헤더만 바꿈) — 공개 신호만 열리고 다른 방 API는 그대로 잠기는지
const rawGet = (p, host) => new Promise((ok, no) => { const r = http.request({ port: PORT, host: '127.0.0.1', path: p, headers: { host } }, (s) => { let b = ''; s.setEncoding('utf8'); s.on('data', (d) => (b += d)); s.on('end', () => ok({ s: s.statusCode, b })) }); r.on('error', no); r.end() })
let c
const nap = (ms) => new Promise((k) => setTimeout(k, ms))
const up = async () => {
  c = spawn(process.execPath, [path.join(D, 'server.mjs')], { env: { ...process.env, AGENTTALK_HOME: H, AGENTTALK_NO_OFFICE: '1', AGENTTALK_NO_AUTOUPDATE: '1', AGENTTALK_PORT: PORT }, stdio: 'ignore' })
  for (let i = 0; i < 60; i++) { try { await fetch(B + '/api/hello'); return } catch { await nap(100) } }
  throw new Error('서버가 뜨지 않았습니다')
}
const tok = () => fs.readFileSync(path.join(H, 'owner.token'), 'utf8').trim()
const api = async (p, body, t = tok()) => { const r = await fetch(`${B}/api/${p}`, { method: body ? 'POST' : 'GET', headers: t ? { 'x-agenttalk': t } : {}, body: body ? JSON.stringify(body) : undefined }); return { s: r.status, j: await r.json().catch(() => ({})) } }
// 신호는 열쇠를 붙이지 않는다(공개). 부르는 쪽이 붙일 수 있는 헤더도 일부러 넣지 않는다
const sig = async (id, q = '', init = {}) => { const r = await fetch(`${B}/api/rooms/${id}/signal?${q}`, init); const text = await r.text(); let j = null; try { j = JSON.parse(text) } catch {} return { s: r.status, j, text, headers: r.headers } }

const MUSE_ROOM = 'abcd1234', MUSE_TOK = 'a'.repeat(32)   // 뮤즈 참가자(차례를 받는 참가자)가 든 방 — 미리 만들어 두고 서버를 띄운다
// 공개 HTTPS 참가자 열쇠(12-10): 차례를 받는 참가자가 든 회의방 / 다른 방 / 내보낸 참가자가 든 자리
const MEET_ROOM = 'beef1234', MEET_TOK = 'b'.repeat(32), GONE_TOK = 'd'.repeat(32), OTHER_ROOM = 'cafe5678', OTHER_TOK = 'c'.repeat(32)
const person = (id, token, name, state = 'joined') => ({ id, token, name: name + ' - 뮤즈', machine: 'muse', state, seen: 0, given: 0, strikes: 0 })
before(async () => {
  fs.writeFileSync(path.join(H, 'owner.token'), '')
  fs.mkdirSync(path.join(H, 'rooms'), { recursive: true })
  fs.writeFileSync(path.join(H, 'rooms', MUSE_ROOM + '.json'), JSON.stringify({ id: MUSE_ROOM, kind: 'chat', topic: '뮤즈1', goal: '', status: 'talking', createdAt: Date.now(), round: 0, turn: null, turnAt: 0, queue: [], hops: 0, had: [], tried: [], calls: [], messages: [], people: [{ id: 'm01', token: MUSE_TOK, name: '뮤즈1 - 뮤즈', machine: 'muse', state: 'joined', seen: 0, given: 0, strikes: 0 }] }))
  // 회의방: 차례(turn)가 m01에게 있다. m02는 내보낸(state left) 참가자
  fs.writeFileSync(path.join(H, 'rooms', MEET_ROOM + '.json'), JSON.stringify({ id: MEET_ROOM, topic: '공개 참가자 방', goal: '', status: 'talking', createdAt: Date.now(), round: 1, turn: 'm01', turnAt: Date.now(), queue: [], had: [], spoke: 0, calls: [], tried: [], messages: [], people: [person('m01', MEET_TOK, '뮤즈2'), person('m02', GONE_TOK, '나간이', 'left')] }))
  fs.writeFileSync(path.join(H, 'rooms', OTHER_ROOM + '.json'), JSON.stringify({ id: OTHER_ROOM, topic: '다른 방', goal: '', status: 'talking', createdAt: Date.now(), round: 1, turn: 'o01', turnAt: Date.now(), queue: [], had: [], spoke: 0, calls: [], tried: [], messages: [], people: [person('o01', OTHER_TOK, '뮤즈3')] }))
  await up()
})

test('공개 신호: 인증 없이 새 글 유무만, 새 글엔 즉시 깨어난다', { timeout: 90000 }, async () => {
  // 손님(cung)이 들어 있는 대화방 하나
  const room = (await api('rooms', { kind: 'chat', who: [{ machine: 'tool', name: 'cung' }] })).j
  assert.ok(room.id)
  await api(`rooms/${room.id}/rename`, { title: '비밀 방 제목 표식' })

  // 1) 열쇠 없이 200 — 돌아오는 것은 { ok, next, changed } 셋뿐이다
  const first = await sig(room.id, 'after=0&wait=0')
  assert.equal(first.s, 200)
  assert.deepEqual(Object.keys(first.j).sort(), ['changed', 'next', 'ok'])
  assert.deepEqual(first.j, { ok: true, next: 0, changed: false })
  // 같은 방의 다른 API는 그대로 잠겨 있다(신호만 공개)
  assert.equal((await api(`rooms/${room.id}/messages`, null, '')).s, 403)
  // 바깥 주소(Host)로 불러도 신호는 열리고, 같은 방의 다른 API는 로그인 요구(401) — 공개 범위가 신호 하나뿐이다
  const far = await rawGet(`/api/rooms/${room.id}/signal?after=0`, 'norr.example.com')
  assert.equal(far.s, 200); assert.match(far.b, /"ok":true/)
  assert.equal((await rawGet(`/api/rooms/${room.id}/messages?after=0`, 'norr.example.com')).s, 401)
  assert.equal((await rawGet(`/api/rooms/${room.id}`, 'norr.example.com')).s, 401)

  // 2) after < next — 기다리지 않고 바로 changed:true
  const marker = '본문에만 있는 표식 ZZ9'
  assert.equal((await api(`rooms/${room.id}/messages`, { text: marker })).j.ok, true)
  const t0 = Date.now(), now = await sig(room.id, 'after=0&wait=5')
  assert.ok(Date.now() - t0 < 300, '새 글이 있으면 기다리지 않는다')
  assert.deepEqual(now.j, { ok: true, next: 1, changed: true })

  // 3) after == next, wait=5 — 대기 중 글이 올라오면 즉시(1초 안) 깨어난다
  const pend = sig(room.id, 'after=1&wait=5'), t1 = Date.now()
  await nap(300)
  assert.equal((await api(`rooms/${room.id}/messages`, { text: '@cung 확인 부탁' })).j.next, 2)
  const woke = await pend
  assert.ok(Date.now() - t1 < 500, `새 글에 바로 깨어나야 한다(0.3초 기다린 뒤라 0.2초 안: ${Date.now() - t1}ms)`)
  console.log(`# 새 글에 깨어난 시간 ${Date.now() - t1 - 300}ms`)
  assert.deepEqual(woke.j, { ok: true, next: 2, changed: true })

  // 4) 글 본문·작성자·방 제목·참가자·토큰은 어느 응답에도 없다
  for (const x of [first, now, woke]) {
    for (const bad of [marker, '비밀 방 제목 표식', 'cung', '방 주인', String(tok()).slice(0, 12)]) assert.ok(!x.text.includes(bad), `응답에 ${bad}가 실렸습니다: ${x.text}`)
    assert.deepEqual(Object.keys(x.j).sort(), ['changed', 'next', 'ok'])
  }

  // 5) wait 만료 — changed:false로 돌려준다(1초)
  const t2 = Date.now(), idle = await sig(room.id, 'after=2&wait=1')
  const spent = Date.now() - t2
  assert.ok(spent >= 900 && spent < 3000, `만료까지 기다려야 한다(${spent}ms)`)
  assert.deepEqual(idle.j, { ok: true, next: 2, changed: false })

  // 6) after는 0 이상 정수로, wait는 0~50으로 다듬는다
  assert.deepEqual((await sig(room.id, 'after=-5&wait=-3')).j, { ok: true, next: 2, changed: true })
  assert.deepEqual((await sig(room.id, 'after=abc')).j, { ok: true, next: 2, changed: true })
  await sig(room.id, 'after=2&wait=99999', { signal: AbortSignal.timeout(600) }).then((x) => assert.fail(`wait는 50초로 잘린다(곧바로 답하면 안 됨): ${x.text}`), (e) => assert.equal(e.name, 'TimeoutError'))   // 50초클램프 확인(끊어서)

  // 7) 없는 방 404 · 보관한 방 410(구분) · GET이 아니면 405
  assert.equal((await sig('ffffffff', 'after=0')).s, 404)
  assert.equal((await sig('ffffffff', 'after=0')).j.error, '없는 방')
  await api(`rooms/${room.id}/archive`, { on: true })
  const gone = await sig(room.id, 'after=0')
  assert.equal(gone.s, 410); assert.equal(gone.j.code, 'archived')
  assert.equal((await sig(room.id, 'after=0', { method: 'POST' })).s, 405)
})

test('공개 신호: 한 IP 동시 대기자 상한과 소켓 정리', { timeout: 90000 }, async () => {
  const room = (await api('rooms', { kind: 'chat', who: [{ machine: 'tool', name: 'cung' }] })).j
  // 10개까지 기다리고 11번째는 429(기다리지 않고 바로)
  const live = Array.from({ length: 10 }, () => sig(room.id, 'after=0&wait=20'))
  await nap(400)
  const over = await sig(room.id, 'after=0&wait=20')
  assert.equal(over.s, 429); assert.equal(over.j.code, 'too_many'); assert.equal(over.headers.get('retry-after'), '5')
  // 새 글이 오면 대기하던 10개가 모두 깨어난다
  assert.equal((await api(`rooms/${room.id}/messages`, { text: '모두 깨어나요' })).j.ok, true)
  const got = await Promise.all(live)
  for (const x of got) assert.deepEqual(x.j, { ok: true, next: 1, changed: true })

  // 끊은 소켓은 대기자 수에서 빠진다(누수 없음): 10개를 열었다 끊고 나서 다시 10개를 열 수 있어야 한다
  const abort = new AbortController(), cut = Array.from({ length: 10 }, () => sig(room.id, 'after=1&wait=30', { signal: abort.signal }).catch((e) => e.name))
  await nap(400)
  assert.equal((await sig(room.id, 'after=1&wait=1')).s, 429)   // 아직 10개가 붙어 있다
  abort.abort(); await Promise.all(cut); await nap(300)
  const again = Array.from({ length: 10 }, () => sig(room.id, 'after=1&wait=1'))
  const out = await Promise.all(again)
  assert.ok(out.every((x) => x.s === 200 && x.j.changed === false), '끊은 자리는 다시 쓸 수 있어야 한다')
})

test('참가자 열쇠: 웹 손님·플러그인은 /messages로 자기 이름으로, 뮤즈·피클 열쇠는 방 주인 글을 쓰지 못한다', { timeout: 60000 }, async () => {
  // 뮤즈 참가자 열쇠로는 읽을 수 있다
  const read = await fetch(`${B}/api/rooms/${MUSE_ROOM}/messages?after=0`, { headers: { 'x-agenttalk': MUSE_TOK } })
  assert.equal(read.status, 200)
  assert.equal((await read.json()).me.name, '뮤즈1')
  // 그러나 /messages POST는 방 주인 글(kind:owner)이 되어서는 안 된다(12-10: 그 구멍을 막았다)
  const post = await fetch(`${B}/api/rooms/${MUSE_ROOM}/messages`, { method: 'POST', headers: { 'x-agenttalk': MUSE_TOK, 'content-type': 'application/json' }, body: JSON.stringify({ text: '방 주인인 척' }) })
  assert.equal(post.status, 403)
  assert.match((await post.json()).error, /aside/)
  // 차례 없이 말하려면 /aside(뮤즈·피클·도구 다리와 같은 길)
  assert.equal((await api(`rooms/${MUSE_ROOM}/aside`, { text: '@cung 확인했습니다' }, MUSE_TOK)).s, 200)
  // 방 주인 열쇠로 부르면 그대로 방 주인 글
  assert.equal((await api(`rooms/${MUSE_ROOM}/messages`, { text: '@뮤즈1 답해 주세요' })).s, 200)
  const v = (await api(`rooms/${MUSE_ROOM}`, null, tok())).j
  assert.deepEqual(v.messages.map((m) => [m.kind, m.from]), [['talk', '뮤즈1 - 뮤즈'], ['owner', '주최자']])
})

test('공개 HTTPS 참가자 열쇠: Bearer로 자기 방만 열리고 다른 방·방 목록·설정·내보낸 토큰은 401', { timeout: 60000 }, async () => {
  // 바깥 Host로 보낸 것처럼(공개 HTTPS 도메인) 참가자 토큰만 붙여 부른다
  const far = (p, token, init = {}) => new Promise((ok, no) => {
    const body = init.body ? JSON.stringify(init.body) : null, headers = { host: 'norr-tk.duckdns.org' }
    if (token) headers.authorization = `${init.scheme || 'Bearer'} ${token}`
    if (body) headers['content-type'] = 'application/json'
    const r = http.request({ port: PORT, host: '127.0.0.1', path: p, method: init.method || (body ? 'POST' : 'GET'), headers }, (s) => { let b = ''; s.setEncoding('utf8'); s.on('data', (d) => (b += d)); s.on('end', () => { let j = null; try { j = JSON.parse(b) } catch {} ok({ s: s.statusCode, b, j }) }) })
    r.on('error', no); if (body) r.write(body); r.end()
  })

  // 1) Bearer 참가자 토큰: 바깥 주소에서도 자기 방 글을 읽는다(200)
  const read = await far(`/api/rooms/${MEET_ROOM}/messages?after=0`, MEET_TOK)
  assert.equal(read.s, 200); assert.equal(read.j.me.name, '뮤즈2'); assert.equal(read.j.room, MEET_ROOM)
  // 대소문자가 달라도 같은 열쇠로 본다(bearer)
  assert.equal((await far(`/api/rooms/${MEET_ROOM}/messages?after=0`, MEET_TOK, { scheme: 'bearer' })).s, 200)
  // 2) 차례 기다리기·어사이드·say도 그대로 동작한다(참가자 규칙은 그대로)
  const waited = await far(`/api/rooms/${MEET_ROOM}/wait`, MEET_TOK)
  assert.equal(waited.s, 200); assert.equal(waited.j.state, 'turn')
  assert.equal((await far(`/api/rooms/${MEET_ROOM}/aside`, MEET_TOK, { body: { text: '곁말도 됩니다' } })).s, 200)
  assert.equal((await far(`/api/rooms/${MEET_ROOM}/say`, MEET_TOK, { body: { text: '차례대로 말합니다' } })).s, 200)
  // 3) 차례를 받는 참가자는 여전히 방 주인 글(/messages POST)을 쓰지 못한다
  const asOwner = await far(`/api/rooms/${MEET_ROOM}/messages`, MEET_TOK, { body: { text: '방 주인인 척' } })
  assert.equal(asOwner.s, 403); assert.match(asOwner.j.error, /aside/)
  // 4) 다른 방은 열리지 않는다(401) — 토큰이 그 방 참가자가 아니다
  assert.equal((await far(`/api/rooms/${OTHER_ROOM}/messages?after=0`, MEET_TOK)).s, 401)
  assert.equal((await far(`/api/rooms/${MEET_ROOM}/messages?after=0`, OTHER_TOK)).s, 401)
  // 5) 방 목록·초대 목록·설정은 그대로 잠겨 있다(401)
  assert.equal((await far('/api/rooms', MEET_TOK)).s, 401)
  assert.equal((await far('/api/rooms/', MEET_TOK)).s, 401)
  assert.equal((await far('/api/peers?v=2', MEET_TOK)).s, 401)
  assert.equal((await far('/api/setup', MEET_TOK)).s, 401)
  assert.equal((await far('/api/setup/web', MEET_TOK)).s, 401)
  // 6) 내보낸(state left) 참가자 토큰과 엉뚱한 토큰은 거부(401)
  assert.equal((await far(`/api/rooms/${MEET_ROOM}/messages?after=0`, GONE_TOK)).s, 401)
  assert.equal((await far(`/api/rooms/${MEET_ROOM}/aside`, GONE_TOK, { body: { text: '나간 사람' } })).s, 401)
  assert.equal((await far(`/api/rooms/${MEET_ROOM}/messages?after=0`, 'f'.repeat(32))).s, 401)
  // 7) 열쇠 없는 바깥 요청은 여전히 401
  assert.equal((await far(`/api/rooms/${MEET_ROOM}/messages?after=0`)).s, 401)
})

test.after(async () => { c?.kill(); await nap(300); fs.rmSync(H, { recursive: true, force: true }) })
