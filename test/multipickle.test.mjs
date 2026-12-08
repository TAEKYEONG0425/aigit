// 피클 여러 개 직접 연결(2026-12-09): 설정 맨 위 「에이전트」에서 피클 계정마다 하나씩 붙인다.
// 여기서 보는 것: ① 옛 단일 세션 파일을 기본 피클로 그대로 읽는다 ② 이름·사진·빼기가 피클 ID별로 동작한다
// ③ 연결된 피클이 여럿이면 초대 목록에 각자 이름·key로 뜨고, 한 방에 7명 이상 함께 들어간다
// ④ 다리(/api/pickle?id=)가 서로의 자리·카드 답을 가로채지 않는다 ⑤ 다리 두 개가 한 방에서 각자 이름으로 답한다
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { spawn } from 'node:child_process'
import * as P from '../pickles.mjs'
import * as R from '../room.mjs'
import { startPasskeyLogin, passkeyStatus, cancelPasskeyLogin } from '../pickle-passkey.mjs'
import { winStartupScript } from '../setup.mjs'

const D = path.resolve(import.meta.dirname, '..'), nap = (ms) => new Promise((k) => setTimeout(k, ms))
const NODE = process.execPath   // PATH의 node에 기대지 않는다(시험을 돌린 그 node로 띄운다)
// 서버 프로세스를 확실히 내리고 **exit까지 기다린다**(같은 포트로 다시 띄울 때 EADDRINUSE가 나지 않게)
const stop = (c) => new Promise((ok) => { if (!c || c.exitCode !== null || c.signalCode) return ok(); c.once('exit', () => ok()); try { c.kill('SIGTERM') } catch { return ok() } setTimeout(() => { try { c.kill('SIGKILL') } catch {} ok() }, 5000) })
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aigit-mp-'))
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4a10000000049454e44ae426082', 'hex')
const writeSession = (home, id) => { const f = P.paths(home, id).session; fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify({ login_session_token: 'test-' + id }), { mode: 0o600 }) }

// ── 단위: 목록·이름·하위 호환 ──
test('피클 목록: 옛 단일 세션은 기본 피클로 그대로 읽고, 추가한 피클은 ID별 파일을 쓴다', () => {
  const home = tmp()
  assert.deepEqual(P.paths(home), { session: path.join(home, 'pickle-session.json'), pid: path.join(home, 'pickle-bridge.pid'), log: path.join(home, 'pickle-bridge.log') })
  assert.equal(P.readPickles(home).length, 0)
  fs.writeFileSync(path.join(home, 'pickle-session.json'), JSON.stringify({ login_session_token: 'old' }), { mode: 0o600 })
  const l0 = P.readPickles(home)
  assert.deepEqual(l0.map((p) => p.id), ['pickle'])
  assert.equal(P.connected(home), true)
  const a = P.addPickle(home, { name: '금콩' })
  assert.match(a.id, /^[a-z0-9]{3,}$/)
  assert.deepEqual(P.paths(home, a.id).session, path.join(home, 'pickle-sessions', a.id + '.json'))
  writeSession(home, a.id)
  const l1 = P.readPickles(home)
  assert.deepEqual(l1.map((p) => p.id).sort(), ['pickle', a.id].sort())
  assert.equal(P.connected(home, a.id), true)
  // 폴더에만 남은 세션도 목록에 보인다(연결이 사라지지 않게)
  writeSession(home, 'pdeadbeef')
  assert.ok(P.readPickles(home).some((p) => p.id === 'pdeadbeef'))
  fs.rmSync(home, { recursive: true, force: true })
})

test('피클 이름: 같은 이름(공백·전각 차이 포함)과 방 주인 같은 이름은 받지 않는다', () => {
  const home = tmp()
  const a = P.addPickle(home, { name: '금콩' })
  assert.throws(() => P.addPickle(home, { name: ' 금콩 ' }), /같은 이름/)
  assert.throws(() => P.addPickle(home, { name: '금\u200B콩' }), /같은 이름/)
  assert.throws(() => P.addPickle(home, { name: '방 주인' }), /쓸 수 없는/)
  assert.throws(() => P.addPickle(home, { name: '' }), /이름/)
  assert.throws(() => P.addPickle(home, { name: '금콩 - 집' }), /쓸 수 없는/)
  assert.throws(() => P.updatePickle(home, a.id, { name: '방 주인' }), /쓸 수 없는/)
  const b = P.addPickle(home, { name: '태콩' })
  assert.throws(() => P.updatePickle(home, b.id, { name: '금콩' }), /같은 이름/)
  const up = P.updatePickle(home, b.id, { name: '태콩이', avatar: 'a'.repeat(24) + '.png', customAvatar: true })
  assert.equal(up.name, '태콩이'); assert.equal(up.avatar, 'a'.repeat(24) + '.png')
  // 다리가 올린 피클 앱 이름은 화면에서 정한 이름을 덮지 않는다
  const noted = P.noteProfile(home, b.id, { name: 'TaeKong', avatar: 'b'.repeat(24) + '.jpg' })
  assert.equal(noted.name, '태콩이'); assert.equal(noted.avatar, 'a'.repeat(24) + '.png')
  // 화면에서 정하지 않은 피클은 앱 이름·얼굴을 쓴다
  const c = P.addPickle(home, { name: '귤콩', named: false })
  const n2 = P.noteProfile(home, c.id, { name: 'Gyu', avatar: 'c'.repeat(24) + '.jpg' })
  assert.equal(n2.name, 'Gyu'); assert.equal(n2.avatar, 'c'.repeat(24) + '.jpg')
  // 빼기: 목록과 세션 파일이 함께 사라진다
  writeSession(home, b.id)
  P.removePickle(home, b.id)
  assert.ok(!P.readPickles(home).some((p) => p.id === b.id))
  assert.equal(fs.existsSync(P.paths(home, b.id).session), false)
  fs.rmSync(home, { recursive: true, force: true })
})

test('한 방에 피클 8명: 각자 이름으로 @부름이 그 피클에게만 간다', () => {
  const names = ['금콩', '태콩', '귤콩', '키링', '루미', '닷', '그록', '보리']
  const r = R.newChat({ who: [...names.map((name, i) => ({ name, machine: 'pickle', pickleId: 'p' + i })), { name: '크루 - 집', machine: 'local' }] })
  assert.equal(r.people.length, 9)
  assert.equal(r.people.filter((p) => p.machine === 'pickle').length, 8)
  for (const p of r.people.filter((x) => x.machine === 'pickle')) assert.ok(p.pickle)
  assert.deepEqual(R.called(r, '@귤콩 확인해 줘'), [r.people.find((p) => p.name === '귤콩').id])
  assert.equal(R.called(r, '@all 모여').length, 9)
  // 나갔다가 다시 더하면 피클 ID로 같은 자리를 되살린다(이름이 바뀌어도)
  const gyul = r.people.find((p) => p.name === '귤콩')
  R.chatLeave(r, gyul, '연결 해제')
  const back = R.chatAdd(r, { name: '귤콩이', machine: 'pickle', pickleId: gyul.pickle })
  assert.equal(back.id, gyul.id); assert.equal(back.name, '귤콩이')
})

test('피클마다 따로 로그인: QR 패스키 결과가 그 피클의 세션 파일에 저장된다', async () => {
  const home = tmp(), dir = tmp(), id = 'pabc1234'
  const fake = path.join(dir, 'fake-pk.mjs')
  fs.writeFileSync(fake, `#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
const out = process.argv[process.argv.indexOf('--out') + 1]
console.log(JSON.stringify({ event: 'qr', url: 'FIDO:/1010101010101010' }))
setTimeout(() => { fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, JSON.stringify({ login_session_token: 'tok_secret' }), { mode: 0o600 }); console.log(JSON.stringify({ event: 'done' })) }, 60)
`, { mode: 0o755 })
  const prev = process.env.AIGIT_PASSKEY_BIN
  process.env.AIGIT_PASSKEY_BIN = fake
  try {
    let connected = ''
    const st0 = startPasskeyLogin({ home, sessionPath: P.paths(home, id).session, pickleId: id, onDone: async () => { connected = id; return 'ok' } })
    assert.equal(st0.pickleId, id)
    let final = null
    for (let i = 0; i < 80; i++) { await nap(25); const st = passkeyStatus(); if (st.qr) assert.match(st.qr, /^<svg/); if (st.done) { final = st; break } }
    assert.equal(connected, id)
    assert.equal(final?.state, 'done')
    assert.equal(fs.existsSync(path.join(home, 'pickle-sessions', id + '.json')), true)
    assert.equal(fs.existsSync(path.join(home, 'pickle-session.json')), false)   // 기본 피클 파일은 건드리지 않는다
    assert.ok(!JSON.stringify(passkeyStatus()).includes('tok_secret'))
  } finally {
    cancelPasskeyLogin()
    if (prev !== undefined) process.env.AIGIT_PASSKEY_BIN = prev; else delete process.env.AIGIT_PASSKEY_BIN
    fs.rmSync(home, { recursive: true, force: true }); fs.rmSync(dir, { recursive: true, force: true })
  }
})

// ── 서버를 띄워: 초대 목록·자리·카드 답이 피클마다 따로 ──
test('피클 여럿: 초대 목록·자리·카드 답이 피클마다 따로 움직인다', { timeout: 120000 }, async () => {
  const H = tmp(), PORT = 48995, bin = path.join(H, 'bin')
  fs.mkdirSync(bin)
  fs.writeFileSync(path.join(bin, 'python3'), `#!/bin/sh\ncat >/dev/null; echo '[{"sessionId":"crew1","name":"크루 - 집","status":"idle"},{"sessionId":"crew2","name":"금콩 - 집","status":"idle"}]'\n`, { mode: 0o755 })
  const sv = spawn(NODE, [path.join(D, 'server.mjs')], { env: { ...process.env, PATH: bin + ':' + process.env.PATH, AGENTTALK_HOME: H, AGENTTALK_NO_OFFICE: '1', AGENTTALK_NO_AUTOUPDATE: '1', AGENTTALK_LOCAL_PEERS: 'python', AGENTTALK_PORT: String(PORT) }, stdio: 'ignore' })
  try {
    for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${PORT}/api/hello`); break } catch { await nap(100) } }
    const own = fs.readFileSync(path.join(H, 'owner.token'), 'utf8').trim()
    const call = async (m, p, b, key = own) => { const x = await fetch(`http://127.0.0.1:${PORT}/api/${p}`, { method: m, headers: { 'x-agenttalk': key }, body: b === undefined ? undefined : JSON.stringify(b) }); return { status: x.status, j: await x.json().catch(() => ({})) } }
    const api = async (m, p, b) => (await call(m, p, b)).j
    const bad = async (m, p, b) => (await call(m, p, b)).status

    // 1) 이름·사진을 정해 8명을 만들고, 그중 7명을 연결된 것으로(세션 파일) 만든다
    const made = []
    for (const [i, n] of ['금콩', '태콩', '귤콩', '키링', '루미', '닷', '그록', '보리'].entries()) {
      const r = await api('POST', 'setup/pickle/add', { name: n, ...(i === 0 ? { avatar: PNG.toString('base64') } : {}) })
      assert.ok(r.id)
      made.push(r)
      if (i < 7) writeSession(H, r.id)
    }
    assert.equal(new Set(made.map((x) => x.id)).size, 8)
    assert.equal(await bad('POST', 'setup/pickle/add', { name: '금콩' }), 400)
    assert.equal(await bad('POST', 'setup/pickle/add', { name: '방 주인' }), 400)
    let list = await api('GET', 'setup/pickle')
    assert.equal(list.pickles.length, 8)
    assert.equal(list.pickles.filter((p) => p.connected).length, 7)
    assert.match(list.pickles.find((p) => p.id === made[0].id).avatar, /^[0-9a-f]{24}\.png$/)
    // 옛 단일 파일을 기본 피클로: 이미 연결된 피클이 목록에서 사라지지 않는다
    fs.writeFileSync(path.join(H, 'pickle-session.json'), JSON.stringify({ login_session_token: 'legacy' }), { mode: 0o600 })
    list = await api('GET', 'setup/pickle')
    assert.ok(list.pickles.some((p) => p.id === 'pickle' && p.connected))

    // 2) 초대 목록(v=2)에 연결된 피클이 각자 이름·고유 key로 뜬다
    const peers = await api('GET', 'peers?v=2')
    const pk = peers.machines.flatMap((m) => m.sessions).filter((s) => String(s.key || '').startsWith('pickle:'))
    assert.equal(new Set(pk.map((s) => s.key)).size, pk.length)
    for (const x of made.slice(0, 7)) assert.ok(pk.some((s) => s.key === 'pickle:' + x.id && s.name === x.name && s.machine === 'pickle' && s.pickleId === x.id))
    assert.ok(pk.some((s) => s.key === 'pickle:pickle'))
    // v=1(옛 화면)에도 피클마다 key·이름·아바타가 있다
    const v1 = (await api('GET', 'peers')).machines.find((m) => m.id === 'pickle')
    const a1 = v1.sessions.find((s) => s.key === 'pickle:' + made[0].id)
    assert.deepEqual([a1.name, a1.machine, a1.harness], ['금콩', 'pickle', 'pickle'])
    assert.match(a1.avatar, /^[0-9a-f]{24}\.png$/)

    // 3) 7명의 피클 + 크루 한 명이 한 방에 함께 들어간다
    const who = [...made.slice(0, 7).map((x) => ({ machine: 'pickle', key: 'pickle:' + x.id })), { machine: 'local', key: 'crew1' }]
    const room = await api('POST', 'rooms', { kind: 'chat', who })
    assert.ok(room.id)
    const inRoom = room.people.filter((p) => p.machine === 'pickle')
    assert.equal(inRoom.length, 7)
    assert.deepEqual(inRoom.map((p) => p.name), ['금콩', '태콩', '귤콩', '키링', '루미', '닷', '그록'])
    for (const p of inRoom) assert.ok(p.pickleId)
    assert.equal(room.people.length, 8)
    // 같은 이름(@부르기)이 겹치면 한 방에 넣지 않는다
    assert.equal(await bad('POST', 'rooms', { kind: 'chat', who: [{ machine: 'local', key: 'crew2' }, { machine: 'pickle', key: 'pickle:' + made[0].id }] }), 400)

    // 4) 다리 자리: 자기 피클 자리만 준다(서로 가로채지 않는다)
    const A = made[0], B = made[1]
    const seatA = (await api('GET', `pickle?id=${A.id}`)).seats, seatB = (await api('GET', `pickle?id=${B.id}`)).seats
    assert.deepEqual(seatA.map((s) => s.name), ['금콩'])
    assert.deepEqual(seatB.map((s) => s.name), ['태콩'])
    assert.equal(seatA[0].room, room.id)
    assert.match(seatA[0].code, new RegExp(`^${PORT}\\.${room.id}\\.`))
    assert.deepEqual((await api('GET', 'pickle?id=pickle')).seats, [])   // 기본 피클은 이 방에 없다

    // 5) 카드 답도 그 카드를 올린 피클에게만 간다
    const rf = JSON.parse(fs.readFileSync(path.join(H, 'rooms', room.id + '.json'), 'utf8'))
    const tokA = rf.people.find((p) => p.pickle === A.id).token
    const card = { id: 'pk-a1', kind: 'choice', state: 'pending', question: '금요일 저녁으로 할까요?', options: [{ id: 'y', label: '네' }, { id: 'n', label: '아니요' }] }
    assert.equal((await call('POST', `rooms/${room.id}/card`, card, tokA)).status, 200)
    assert.equal((await api('POST', `rooms/${room.id}/answer`, { card: 'pk-a1', option: 'y' })).ok, true)
    assert.deepEqual((await api('GET', `pickle?id=${B.id}`)).answers, [])   // 다른 피클은 받지 않는다
    const ansA = (await api('GET', `pickle?id=${A.id}`)).answers
    assert.equal(ansA.length, 1)
    assert.deepEqual([ansA[0].card, ansA[0].option, ansA[0].label], ['pk-a1', 'y', '네'])
    assert.equal(ansA[0].pickleId, A.id)
    assert.deepEqual((await api('GET', `pickle?id=${A.id}`)).answers, [])   // 한 번 가져가면 사라진다
    // 방 화면에는 어느 피클의 카드인지 남는다
    const rv = await api('GET', `rooms/${room.id}`)
    assert.equal(rv.messages.find((m) => m.kind === 'card').card.pickle, A.id)

    // 6) 이름 바꾸기: 방에 있는 그 피클 자리 이름도 따라 바뀐다
    assert.equal((await api('POST', 'setup/pickle/update', { id: B.id, name: '태콩이' })).name, '태콩이')
    assert.equal((await api('GET', `rooms/${room.id}`)).people.find((p) => p.pickleId === B.id).name, '태콩이')

    // 7) 빼기: 세션·목록에서 지우고, 방에서는 나간 사람으로
    assert.equal((await api('POST', 'setup/pickle/remove', { id: B.id })).ok, true)
    assert.equal(fs.existsSync(P.paths(H, B.id).session), false)
    assert.ok(!(await api('GET', 'setup/pickle')).pickles.some((p) => p.id === B.id))
    assert.equal((await api('GET', `rooms/${room.id}`)).people.find((p) => p.pickleId === B.id).state, 'left')
    assert.ok(!(await api('GET', 'peers?v=2')).machines.flatMap((m) => m.sessions).some((s) => s.key === 'pickle:' + B.id))

    // 8) 남은 피클 자리는 그대로
    assert.deepEqual((await api('GET', `pickle?id=${A.id}`)).seats.map((s) => s.name), ['금콩'])
  } finally { sv.kill(); await nap(200); fs.rmSync(H, { recursive: true, force: true }) }
})

// ── 다리 두 개를 실제로 띄워(피클 서버만 가짜): 한 방에서 각자 이름으로 답한다 ──
test('피클 다리 두 개: 같은 방에서 서로의 자리를 가로채지 않고 각자 답한다', { timeout: 120000 }, async () => {
  const H = tmp(), PORT = 48996, bin = path.join(H, 'bin')
  fs.mkdirSync(bin)
  fs.writeFileSync(path.join(bin, 'python3'), `#!/bin/sh\ncat >/dev/null; echo '[{"sessionId":"crew1","name":"크루 - 집","status":"idle"}]'\n`, { mode: 0o755 })
  const env = { ...process.env, PATH: bin + ':' + process.env.PATH, AGENTTALK_HOME: H, AGENTTALK_NO_OFFICE: '1', AGENTTALK_NO_AUTOUPDATE: '1', AGENTTALK_LOCAL_PEERS: 'python', AGENTTALK_PORT: String(PORT), PICKLE_FAKE: '1' }
  const sv = spawn(NODE, [path.join(D, 'server.mjs')], { env, stdio: 'ignore' })
  const bridges = []
  try {
    for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${PORT}/api/hello`); break } catch { await nap(100) } }
    const own = fs.readFileSync(path.join(H, 'owner.token'), 'utf8').trim()
    const api = async (m, p, b) => { const x = await fetch(`http://127.0.0.1:${PORT}/api/${p}`, { method: m, headers: { 'x-agenttalk': own }, body: b === undefined ? undefined : JSON.stringify(b) }); return x.json() }
    const A = await api('POST', 'setup/pickle/add', { name: '금콩' })
    const B = await api('POST', 'setup/pickle/add', { name: '태콩' })
    writeSession(H, A.id); writeSession(H, B.id)
    const room = await api('POST', 'rooms', { kind: 'chat', who: [{ machine: 'pickle', key: 'pickle:' + A.id }, { machine: 'pickle', key: 'pickle:' + B.id }] })
    assert.equal(room.people.length, 2)
    for (const id of [A.id, B.id]) bridges.push(spawn(NODE, [path.join(D, 'pickle-bridge.mjs'), 'run', '--id', id], { env, stdio: 'ignore' }))
    // 두 다리가 방에 들어와(joined) 기다릴 때까지
    let joined = false
    for (let i = 0; i < 60 && !joined; i++) { await nap(500); const r = await api('GET', `rooms/${room.id}`); joined = r.people.every((p) => p.state === 'joined') }
    assert.ok(joined, '두 다리가 방에 들어옴')
    await api('POST', `rooms/${room.id}/messages`, { text: '둘 다 안녕' })
    let msgs = []
    for (let i = 0; i < 80; i++) { await nap(500); const r = await api('GET', `rooms/${room.id}`); msgs = r.messages.filter((m) => m.kind === 'talk'); if (msgs.length >= 2) break }
    assert.equal(msgs.length, 2, '한 사람이 두 번 답하지 않는다')
    assert.deepEqual(msgs.map((m) => m.from).sort(), ['금콩', '태콩'])
    for (const m of msgs) assert.match(m.text, /받은 글/, '방 글을 받아 답했다')
    // 피클마다 자기 세션·PID·로그 자리를 쓴다
    for (const id of [A.id, B.id]) { assert.ok(fs.existsSync(P.paths(H, id).log), '피클별 로그'); assert.ok(fs.existsSync(P.paths(H, id).pid), '피클별 PID') }
  } finally { for (const b of bridges) b.kill('SIGTERM'); sv.kill(); await nap(300); fs.rmSync(H, { recursive: true, force: true }) }
})

// ── 윈도우·자동 실행이 안 되는 PC에서도 「연결됨 · 멈춤」으로 굳지 않는다(12-09) ──
test('윈도우 시작 스크립트: sh.Run 의 인용이 VBScript 문법에 맞는다', () => {
  const argv = ['C:\\Program Files\\nodejs\\node.exe', 'C:\\Users\\태경\\aigit\\pickle-bridge.mjs', 'run', '--id', 'p1a2b3c4d']
  const src = winStartupScript(argv, { dir: 'C:\\Users\\태경\\aigit', env: { AGENTTALK_HOME: 'C:\\Users\\태경\\.agenttalk' } })
  assert.match(src, /^Set sh = CreateObject\("WScript\.Shell"\)\r\n/)
  assert.match(src, /sh\.Environment\("Process"\)\("AGENTTALK_HOME"\) = "C:\\Users\\태경\\\.agenttalk"/)
  const line = src.split('\r\n').find((l) => l.startsWith('sh.Run '))
  assert.ok(line, 'sh.Run 줄이 있다')
  const expr = line.slice('sh.Run '.length).replace(/, 0, False$/, '')
  // VBS 문자열 리터럴을 문법대로 읽는다: 닫는 따옴표에서 끝나고, 안쪽 따옴표는 두 개로 적혀 있다
  assert.equal(expr[0], '"')
  let i = 1, out = ''
  for (;;) {
    assert.ok(i < expr.length, 'VBS 문자열이 닫히지 않았다')
    if (expr[i] === '"') { if (expr[i + 1] === '"') { out += '"'; i += 2; continue } i++; break }
    out += expr[i++]
  }
  assert.equal(i, expr.length, '리터럴 뒤에 남는 글자가 없다(VBScript 문법 오류 없음)')
  assert.equal(out, argv.map((a) => `"${a}"`).join(' '), '인자마다 큰따옴표로 감싼 명령줄이 그대로 전달된다')
})

test('자동 실행이 안 되는 PC에서도 피클을 연결하면 다리가 실제로 뜬다', { timeout: 120000 }, async () => {
  const H = tmp(), PORT = 48997, bin = path.join(H, 'bin')
  fs.mkdirSync(bin)
  // systemctl 대역: 등록은 성공한 것처럼 끝나지만 아무 프로세스도 띄우지 않는다(시작 스크립트·systemd가 못 뜨는 PC)
  fs.writeFileSync(path.join(bin, 'systemctl'), `#!/bin/sh\necho "$@" >> "$0.log"\nexit 0\n`, { mode: 0o755 })
  fs.writeFileSync(path.join(bin, 'python3'), `#!/bin/sh\ncat >/dev/null; echo '[]'\n`, { mode: 0o755 })
  const env = { ...process.env, PATH: bin + ':' + process.env.PATH, AGENTTALK_HOME: H, AGENTTALK_NO_OFFICE: '1', AGENTTALK_NO_AUTOUPDATE: '1', AGENTTALK_LOCAL_PEERS: 'python', AGENTTALK_PORT: String(PORT), PICKLE_FAKE: '1' }
  const sv = spawn(NODE, [path.join(D, 'server.mjs')], { env, stdio: 'ignore' })
  try {
    for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${PORT}/api/hello`); break } catch { await nap(100) } }
    const own = fs.readFileSync(path.join(H, 'owner.token'), 'utf8').trim()
    const call = async (m, p, b, key = own) => { const x = await fetch(`http://127.0.0.1:${PORT}/api/${p}`, { method: m, headers: { 'x-agenttalk': key }, body: b === undefined ? undefined : JSON.stringify(b) }); return { status: x.status, j: await x.json().catch(() => ({})) } }
    const A = (await call('POST', 'setup/pickle/add', { name: '금콩' })).j
    writeSession(H, A.id)
    // 연결(설정 화면의 「QR로 연결」·「다시 연결」이 마치는 길) → 자동 실행이 안 되면 서버가 직접 띄운다
    const r = await call('POST', 'setup/connect', { name: 'pickle:' + A.id })
    assert.equal(r.status, 200)
    assert.match(r.j.msg, /직접 실행/, '자동 실행이 안 되면 직접 실행했다고 알린다')
    let p = (await call('GET', 'setup/pickle')).j.pickles.find((x) => x.id === A.id)
    assert.equal(p.installed, true, '자동 실행 등록 파일은 있다')
    assert.equal(p.running, true, '「연결됨 · 멈춤」이 아니라 실제로 돈다')
    const pid = Number(fs.readFileSync(P.paths(H, A.id).pid, 'utf8'))
    assert.equal(P.running(H, A.id), true)
    // 다시 연결해도 같은 다리를 두 번 띄우지 않는다
    const r2 = await call('POST', 'setup/connect', { name: 'pickle:' + A.id })
    assert.equal(r2.status, 200)
    assert.equal(Number(fs.readFileSync(P.paths(H, A.id).pid, 'utf8')), pid)
    // 다리가 죽으면 서버가 다시 켠다(서버를 다시 띄우면 5초 뒤 점검에서)
    process.kill(pid, 'SIGTERM')
    for (let i = 0; i < 40 && P.running(H, A.id); i++) await nap(100)
    assert.equal(P.running(H, A.id), false)
    // 예전에는 sv를 그대로 둔 채 같은 포트로 sv2를 띄어 sv2가 EADDRINUSE로 바로 끝났다(재시작 점검이 한 번도 안 돌고,
    // sv가 뜰 때 건 5초 점검이 마침 겹칠 때만 통과해 실행마다 갈렸다). sv를 완전히 내려 포트를 비운 뒤 띄운다
    await stop(sv)
    const sv2 = spawn(NODE, [path.join(D, 'server.mjs')], { env, stdio: 'ignore' })
    try {
      let bound = false
      for (let i = 0; i < 50 && !bound; i++) { try { await fetch(`http://127.0.0.1:${PORT}/api/hello`); bound = true } catch { await nap(100) } }
      assert.equal(bound, true, '새 서버가 같은 포트에 떴다(EADDRINUSE 아님)')
      let up = false
      for (let i = 0; i < 60 && !up; i++) { await nap(500); up = P.running(H, A.id) }
      assert.equal(up, true, '서버가 죽은 피클 다리를 다시 켰다')
    } finally { await stop(sv2) }
  } finally { await stop(sv); await nap(300); fs.rmSync(H, { recursive: true, force: true }) }
})

// ── systemd가 없는 리눅스(오라클 VM·컨테이너 등): 등록 실패로 연결이 400이 되지 않는다(12-09 검수 3) ──
test('systemd가 없어 자동 실행 등록이 실패해도 피클 연결은 성공하고 다리가 뜬다', { timeout: 120000 }, async () => {
  const H = tmp(), PORT = 48992, bin = path.join(H, 'bin')
  fs.mkdirSync(bin)
  // systemctl 대역: systemd가 없는 PC처럼 등록(--user enable)에서 이유를 남기고 실패한다(예전 code는 이 예외를 그대로 올려 400이었다)
  fs.writeFileSync(path.join(bin, 'systemctl'), `#!/bin/sh\necho "System has not been booted with systemd as init system (PID 1). Can't operate." >&2\nexit 1\n`, { mode: 0o755 })
  fs.writeFileSync(path.join(bin, 'python3'), `#!/bin/sh\ncat >/dev/null; echo '[]'\n`, { mode: 0o755 })
  const env = { ...process.env, PATH: bin + ':' + process.env.PATH, AGENTTALK_HOME: H, AGENTTALK_NO_OFFICE: '1', AGENTTALK_NO_AUTOUPDATE: '1', AGENTTALK_LOCAL_PEERS: 'python', AGENTTALK_PORT: String(PORT), PICKLE_FAKE: '1' }
  const sv = spawn(NODE, [path.join(D, 'server.mjs')], { env, stdio: 'ignore' })
  try {
    for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${PORT}/api/hello`); break } catch { await nap(100) } }
    const own = fs.readFileSync(path.join(H, 'owner.token'), 'utf8').trim()
    const call = async (m, p, b) => { const x = await fetch(`http://127.0.0.1:${PORT}/api/${p}`, { method: m, headers: { 'x-agenttalk': own }, body: b === undefined ? undefined : JSON.stringify(b) }); return { status: x.status, j: await x.json().catch(() => ({})) } }
    const A = (await call('POST', 'setup/pickle/add', { name: '금콩' })).j
    writeSession(H, A.id)
    // 설정 화면의 「QR로 연결」·「다시 연결」이 마치는 길
    const r = await call('POST', 'setup/connect', { name: 'pickle:' + A.id })
    assert.equal(r.status, 200, '등록 실패 때문에 연결이 400으로 끝나지 않는다')
    assert.match(r.j.msg, /직접 실행/, '직접 실행으로 넘어갔다고 알린다')
    assert.doesNotMatch(r.j.msg, /systemd 등록 실패/, 'systemctl 오류를 화면에 실패로 올리지 않는다')
    const p = (await call('GET', 'setup/pickle')).j.pickles.find((x) => x.id === A.id)
    assert.equal(p.running, true, '「연결됨 · 멈춤」이 아니라 실제로 돈다')
    assert.equal(P.running(H, A.id), true)
  } finally { await stop(sv); await nap(300); fs.rmSync(H, { recursive: true, force: true }) }
})

// ── 자가 복구 간격(12-09 검수 2): 한 번 성공했다고 5분을 건너뛰지 않는다 ──
test('죽은 피클 다리를 다음 점검마다 다시 켠다(성공 뒤 5분 방치 없음)', { timeout: 180000 }, async () => {
  const H = tmp(), PORT = 48993, bin = path.join(H, 'bin')
  fs.mkdirSync(bin)
  fs.writeFileSync(path.join(bin, 'systemctl'), `#!/bin/sh\nexit 0\n`, { mode: 0o755 })   // 등록은 되지만 아무것도 안 띄운다
  fs.writeFileSync(path.join(bin, 'python3'), `#!/bin/sh\ncat >/dev/null; echo '[]'\n`, { mode: 0o755 })
  // 점검 주기는 시험에서만 짧게(기본 60초)
  const env = { ...process.env, PATH: bin + ':' + process.env.PATH, AGENTTALK_HOME: H, AGENTTALK_NO_OFFICE: '1', AGENTTALK_NO_AUTOUPDATE: '1', AGENTTALK_LOCAL_PEERS: 'python', AGENTTALK_PORT: String(PORT), PICKLE_FAKE: '1', AGENTTALK_HEAL_MS: '400' }
  const sv = spawn(NODE, [path.join(D, 'server.mjs')], { env, stdio: 'ignore' })
  const waitDead = async (id) => { for (let i = 0; i < 50 && P.running(H, id); i++) await nap(100); assert.equal(P.running(H, id), false) }
  const waitAlive = async (id) => { for (let i = 0; i < 60; i++) { await nap(500); if (P.running(H, id)) return true } return false }
  try {
    for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${PORT}/api/hello`); break } catch { await nap(100) } }
    const own = fs.readFileSync(path.join(H, 'owner.token'), 'utf8').trim()
    const call = async (m, p, b) => { const x = await fetch(`http://127.0.0.1:${PORT}/api/${p}`, { method: m, headers: { 'x-agenttalk': own }, body: b === undefined ? undefined : JSON.stringify(b) }); return { status: x.status, j: await x.json().catch(() => ({})) } }
    const A = (await call('POST', 'setup/pickle/add', { name: '금콩' })).j
    writeSession(H, A.id)
    assert.equal((await call('POST', 'setup/connect', { name: 'pickle:' + A.id })).status, 200)
    await nap(3500)   // 연결 직후 돌고 있는 점검(살아 있는지 2.5초 보는 구간)을 먼저 끝낸다
    // 1차: 점검이 스스로 다시 켜는지
    process.kill(Number(fs.readFileSync(P.paths(H, A.id).pid, 'utf8')), 'SIGTERM')
    await waitDead(A.id)
    assert.equal(await waitAlive(A.id), true, '죽은 다리를 다시 켰다')
    await nap(3000)   // 다시 켠 것을 점검이 성공으로 받아들일 때까지(2.5초 생존 확인)
    assert.equal(P.running(H, A.id), true, '다시 켠 다리가 살아 있다')
    // 2차: 방금 성공한 다리를 또 죽여도 5분을 기다리지 않는다(예전 code는 healAt 때문에 최대 5분 건너뛰었다)
    process.kill(Number(fs.readFileSync(P.paths(H, A.id).pid, 'utf8')), 'SIGTERM')
    await waitDead(A.id)
    assert.equal(await waitAlive(A.id), true, '한 번 성공한 뒤에도 다음 점검에서 다시 켰다')
  } finally { await stop(sv); await nap(300); fs.rmSync(H, { recursive: true, force: true }) }
})

test('다리 --id: 잘못된 id는 기본 피클로 조용히 붙지 않고 멈춘다', async () => {
  const H = tmp()
  const run = (args) => new Promise((ok) => {
    const c = spawn(NODE, [path.join(D, 'pickle-bridge.mjs'), 'status', ...args], { env: { ...process.env, AGENTTALK_HOME: H, AGENTTALK_PORT: '48998' }, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = '', err = ''
    c.stdout.on('data', (d) => (out += d)); c.stderr.on('data', (d) => (err += d))
    c.on('exit', (code) => ok({ code, out, err }))
  })
  try {
    const bad = await run(['--id', 'Bad Id!'])
    assert.notEqual(bad.code, 0)
    assert.match(bad.err, /피클 id가 올바르지 않습니다/)
    const eq = await run(['--id=ptest123'])
    assert.match(eq.out, /피클: ptest123/)   // --id=<id> 꼴도 받는다
  } finally { fs.rmSync(H, { recursive: true, force: true }) }
})
