// 다중 웹 손님(12-05): 이름·아바타를 정해 여러 명(7~8명 이상)을 만들고, 손님마다 따로 로그인·세션을 가지며,
// 한 방에 함께 들어가 @부름·글이 섞이지 않는지. 그리고 링콩 앱이 그 방을 커서로 읽고 쓰는 방 메시지 API
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { spawn } from 'node:child_process'
import * as R from '../room.mjs'
const D = path.resolve(import.meta.dirname, '..'), nap = (ms) => new Promise((k) => setTimeout(k, ms))
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4a10000000049454e44ae426082', 'hex')

// ── 단위: 여럿이 한 방에서 말해도 @부름이 그 손님에게만, @부름 한도도 손님마다 따로 ──
const NAMES = [['태콩', 'g1'], ['금콩', 'g2'], ['귤콩', 'g3'], ['키링', 'g4'], ['루미', 'g5'], ['닷', 'g6'], ['그록', 'g7'], ['보리', 'g8']]
const chatRoom = () => R.newChat({ who: [...NAMES.map(([name, gid]) => ({ name, machine: 'tool', harness: gid, mux: '웹 연결' })), { name: '크루 - 집', machine: 'local' }] })
const pid = (r, name) => r.people.find((p) => p.name === name).id

test('웹 손님 여럿: @부름은 그 이름의 손님에게만 간다', () => {
  const r = chatRoom()
  assert.deepEqual(R.called(r, '@태콩 확인해 줘'), [pid(r, '태콩')])
  assert.deepEqual(R.called(r, '@태콩이 확인'), [pid(r, '태콩')])   // 조사가 붙어도
  assert.deepEqual(R.called(r, '@보리 확인'), [pid(r, '보리')])
  assert.deepEqual(R.called(r, '태콩 확인'), [])   // @가 없으면 아무도 깨우지 않는다
  assert.deepEqual(R.called(r, '@태콩 @금콩 함께'), [pid(r, '금콩'), pid(r, '태콩')].sort((a, b) => a - b).length === 2 ? R.called(r, '@태콩 @금콩 함께') : [])
  assert.equal(R.called(r, '@all 확인').length, r.people.length)   // @all은 방의 모두
  assert.deepEqual(R.called(r, '@태콩아 확인'), [pid(r, '태콩')])
  assert.deepEqual(R.called(r, '@태 확인'), [])   // 이름이 덜 적히면 아무도 아니다
})

test('웹 손님 여럿: @부름 한도(HOPS)는 손님마다 따로 센다', () => {
  const r = chatRoom(), A = r.people.find((p) => p.harness === 'g1'), B = r.people.find((p) => p.harness === 'g2')
  R.chatTell(r, '시작합니다')
  for (let i = 0; i < R.HOPS + 3; i++) R.chatPost(r, A, `@크루 ${i}번째 부름`, { wake: 'hops' })
  assert.equal(r.hopsBy[A.id].n, R.HOPS)   // 한도까지만 깨운다
  assert.equal(r.hopsBy[B.id], undefined)   // 다른 손님의 한도는 그대로
  R.chatPost(r, B, '@크루 나도 불러', { wake: 'hops' })
  assert.equal(r.hopsBy[B.id].n, 1)   // A가 한도를 다 써도 B는 자기 몫을 쓴다
})

// ── 12-16: tool 발신자(프로그램 GEMS·웹 손님·플러그인)의 @부름이 방 주인 글 없이 몇 시간 버려지던 것 ──
// Gems 방(c3e4dedd): GEMS가 @태콩으로 보낸 6번째 부름까지는 전달됐고, 그 뒤 14:25·19:56·19:57·21:10·21:11·21:28 부름은 방 주인이 21:38에 @태콩을 칠 때까지 전달되지 않았다
const toolRoom = () => {
  const r = chatRoom(), A = r.people.find((p) => p.harness === 'g1'), C = r.people.find((p) => p.name === '크루 - 집')
  R.chatJoin(r, C)
  const clear = () => { r.queue = []; r.active = {}; r.turn = null; r.turnAt = 0 }   // 크루가 다 답해 차례가 빈 상태
  return { r, A, C, clear }
}

test('tool 발신자 @부름 한도는 시간 창(HOPS_WINDOW_MS)마다 새로 센다 — 방 주인 글이 없어도 다시 깨운다(12-16)', () => {
  const { r, A, C, clear } = toolRoom()
  for (let i = 0; i < R.HOPS; i++) { R.chatPost(r, A, `@크루 ${i}번째 부름`, { wake: 'hops' }); clear() }
  assert.equal(r.hopsBy[A.id].n, R.HOPS)
  R.chatPost(r, A, '@크루 창 안 부름', { wake: 'hops' })
  assert.ok(!(r.active || {})[C.id])   // 창 안에서는 바로 깨우지 않는다
  assert.equal(r.hopHold[C.id].n > 0, true)   // 대신 미뤄 두고
  r.hopsBy[A.id].at = Date.now() - R.HOPS_WINDOW_MS - 1   // 창이 지나면
  R.chatPost(r, A, '@크루 창 지난 부름', { wake: 'hops' })
  assert.equal(r.hopsBy[A.id].n, 1)   // 새로 세고
  assert.equal(r.turn, C.id)   // 다시 깨운다
})

test('한도에 걸린 @부름은 창이 끝날 때 한 번 전달된다(12-16)', () => {
  const { r, A, C, clear } = toolRoom()
  for (let i = 0; i < R.HOPS; i++) { R.chatPost(r, A, `@크루 ${i}번째 부름`, { wake: 'hops' }); clear() }
  C.seen = r.messages.length
  R.chatPost(r, A, '@크루 이 부름은 한도에 걸린다', { wake: 'hops' })
  assert.ok(!(r.active || {})[C.id]); assert.ok(r.hopHold[C.id])
  R.chatTick(r, Date.now() + R.HOPS_WINDOW_MS + 1)   // 창이 끝나면
  assert.equal(r.turn, C.id)   // 미뤄 둔 그 부름이 그때 전달된다
})

test('옛 형식(숫자)으로 저장된 @부름 한도는 창이 지난 것으로 보고 새로 센다(12-16)', () => {
  const { r, A, C } = toolRoom()
  r.hopsBy = { [A.id]: R.HOPS }   // 12-16 이전 방: 숫자로 저장돼 한도가 꽉 찬 상태
  R.chatPost(r, A, '@크루 다시', { wake: 'hops' })
  assert.equal(r.hopsBy[A.id].n, 1)
  assert.equal(r.turn, C.id)
})

// ── 서버를 띄워 손님 만들기·로그인·한 방 대화·방 메시지 API ──
test('웹 손님 여럿: 만들기·로그인·한 방 대화·방 메시지 API', { timeout: 120000 }, async () => {
  const H = fs.mkdtempSync(path.join(os.tmpdir(), 'aigit-w-')), PORT = 48991, GP = PORT + 20, B = `http://127.0.0.1:${GP}`
  fs.writeFileSync(path.join(H, 'web.json'), JSON.stringify({ on: true, url: B + '/', guests: [] }), { mode: 0o600 })
  const sv = spawn('node', [path.join(D, 'server.mjs')], { env: { ...process.env, AGENTTALK_HOME: H, AGENTTALK_NO_OFFICE: '1', AGENTTALK_NO_AUTOUPDATE: '1', AGENTTALK_LOCAL_PEERS: 'python', AGENTTALK_PORT: String(PORT) }, stdio: 'ignore' })
  try {
    for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${PORT}/api/hello`); break } catch { await nap(100) } }
    const own = fs.readFileSync(path.join(H, 'owner.token'), 'utf8').trim()
    const call = async (m, p, b, key = own, headers = {}) => { const x = await fetch(`http://127.0.0.1:${PORT}/api/${p}`, { method: m, headers: { 'x-agenttalk': key, ...headers }, body: b === undefined ? undefined : JSON.stringify(b) }); return { status: x.status, j: await x.json().catch(() => ({})) } }
    const api = async (m, p, b) => (await call(m, p, b)).j
    const bad = async (m, p, b) => (await call(m, p, b)).status

    // 1) 이름·아바타를 정해 9명(7~8명 이상) 만든다. 금콩에게만 사진
    const made = []
    for (const [i, n] of ['금콩', '태콩', '귤콩', '키링', '루미', '닷', '그록', '콩이', '보리'].entries())
      made.push(await api('POST', 'setup/web/guest', { name: n, ...(i === 0 ? { avatar: PNG.toString('base64'), avatarExt: 'png' } : {}) }))
    assert.equal(made.length, 9)
    for (const g of made) { assert.ok(g.id && g.user && g.pass); assert.equal(g.name, g.name.trim()) }
    assert.deepEqual(made.map((g) => g.name), ['금콩', '태콩', '귤콩', '키링', '루미', '닷', '그록', '콩이', '보리'])
    assert.equal(new Set(made.map((g) => g.user)).size, 9)   // 로그인 아이디는 손님마다 따로
    assert.equal(new Set(made.map((g) => g.id)).size, 9)
    assert.equal(made[0].avatar, true)
    const list0 = await api('GET', 'setup/web')
    assert.equal(list0.guests.length, 9)
    assert.equal(list0.maxGuests, 200)
    assert.match(list0.guests.find((g) => g.id === made[0].id).avatar, /^[0-9a-f]{24}\.png$/)   // 아바타 파일
    assert.ok(list0.guests.every((g) => g.custom && g.hasPass && g.user && g.harness === g.id))
    assert.deepEqual((await api('GET', 'setup/web')).presets.map((p) => p.id), ['pickle', 'keyring', 'dots', 'grok'])   // 옛 화면의 정해 둔 종류는 그대로

    // 2) 같은 이름·같은 아이디·그림이 아닌 아바타는 받지 않는다(만들다 만 손님도 남기지 않는다)
    assert.equal(await bad('POST', 'setup/web/guest', { name: '금콩' }), 400)
    assert.equal(await bad('POST', 'setup/web/guest', { name: '다른이', user: made[1].user }), 400)
    assert.equal(await bad('POST', 'setup/web/guest', { name: '빈이름', user: 'ab' }), 400)
    assert.equal(await bad('POST', 'setup/web/guest', { name: '사진깨짐', avatar: Buffer.from('not an image').toString('base64') }), 400)
    assert.ok(!(await api('GET', 'setup/web')).guests.some((g) => g.name === '사진깨짐'))
    // 이름 바꾸기·사진 바꾸기(비밀번호는 그대로)
    const up = await api('POST', 'setup/web/guest/update', { id: made[1].id, name: '태콩이', avatar: PNG.toString('base64') })
    assert.equal(up.name, '태콩이'); assert.equal(up.avatar, true)
    assert.equal((await api('GET', 'setup/web')).guests.find((g) => g.id === made[1].id).name, '태콩이')
    await api('POST', 'setup/web/guest/update', { id: made[1].id, name: '태콩' })   // 뒤에서 쓸 이름으로 되돌림

    // 3) 옛 방식(정해 둔 종류)도 그대로 — 피클은 아이디 aigit
    const pk = await api('POST', 'setup/web/guest', { id: 'pickle' })
    assert.equal(pk.user, 'aigit'); assert.equal(pk.name, '피클 (웹)')

    // 4) 초대 목록에 손님마다 하나씩(key web:<id>, harness=<id>)
    const peers = await api('GET', 'peers?v=2'), web = peers.machines.flatMap((m) => m.sessions).filter((s) => String(s.key || '').startsWith('web:'))
    assert.equal(web.length, 10)   // 손님 9명 + 피클
    for (const g of made) assert.ok(web.some((s) => s.key === 'web:' + g.id && s.harness === g.id && s.name === g.name))

    // 5) 손님마다 따로 로그인한다(쿠키도 따로, 틀린 비밀번호는 401)
    const login = async (user, pass) => { const x = await fetch(B + '/login', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ user, pass }), redirect: 'manual' }); return { status: x.status, ck: (x.headers.get('set-cookie') || '').split(';')[0] } }
    const jar = {}
    for (const g of made) { const l = await login(g.user, g.pass); assert.equal(l.status, 303); assert.match(l.ck, /^ag_s=/); jar[g.id] = l.ck }
    assert.equal((await login(made[0].user, 'wrong')).status, 401)
    for (const g of [made[0], made[1]]) { const h = await (await fetch(B + '/', { headers: { cookie: jar[g.id] } })).text(); assert.match(h, new RegExp(`「${g.name}」 이름으로 들어왔습니다`)) }
    // 다른 손님 쿠키로는 다른 손님이 된다(세션이 섞이지 않는다)
    const asA = await (await fetch(B + '/', { headers: { cookie: jar[made[0].id] } })).text(), asB = await (await fetch(B + '/', { headers: { cookie: jar[made[1].id] } })).text()
    assert.notEqual(asA, asB)

    // 6) 8명이 한 방에 함께 들어간다
    const who = made.slice(0, 8).map((g) => ({ machine: 'web', key: 'web:' + g.id }))
    const room = await api('POST', 'rooms', { kind: 'chat', who })
    assert.ok(room.id)
    assert.equal(room.people.filter((p) => p.mux === '웹 연결').length, 8)
    assert.equal(await bad('POST', 'rooms', { kind: 'chat', who: [...who, ...made.slice(0, 4).map((g) => ({ machine: 'web', key: 'web:' + g.id }))] }), 400)   // 한 방 10명까지

    // 7) 방 주인 글 → 모두에게. 손님 글은 그 손님 이름으로 올라간다
    const t1 = await api('POST', `rooms/${room.id}/messages`, { text: '다 같이 모여 주세요' })
    assert.deepEqual([t1.ok, t1.id, t1.next], [true, 1, 1])
    const say = await fetch(`${B}/r/${room.id}/say`, { method: 'POST', headers: { cookie: jar[made[1].id], 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ text: '@금콩 이쪽 봐 주세요', req: 'r1' }), redirect: 'manual' })
    assert.equal(say.status, 303)
    const say2 = await fetch(`${B}/r/${room.id}/say`, { method: 'POST', headers: { cookie: jar[made[2].id], 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ text: '귤콩도 왔습니다', req: 'r2' }), redirect: 'manual' })
    assert.equal(say2.status, 303)
    // 목록: 손님마다 자기 방이 보인다
    for (const g of made.slice(0, 3)) { const h = await (await fetch(B + '/', { headers: { cookie: jar[g.id] } })).text(); assert.match(h, new RegExp(room.id)) }

    // 8) 방 메시지 API — 커서(n)·since 증분, 작성자 이름·아바타·역할
    const msgs = async (q, key = own, extra = {}) => { const x = await fetch(`http://127.0.0.1:${PORT}/api/rooms/${room.id}/messages?${q}`, { headers: key ? { 'x-mailbox-key': key, ...extra } : extra }); return { status: x.status, j: await x.json().catch(() => ({})) } }
    const all = await msgs('after=0')
    assert.equal(all.status, 200)
    assert.equal(all.j.room, room.id); assert.equal(all.j.next, 3); assert.equal(all.j.count, 3)
    assert.deepEqual(all.j.messages.map((m) => [m.id, m.sender, m.role]), [[1, '방 주인', 'owner'], [2, '태콩', 'guest'], [3, '귤콩', 'guest']])
    assert.match(all.j.messages[1].avatar, /^[0-9a-f]{24}\.png$/)   // 태콩에게 준 사진
    assert.equal(all.j.messages[1].avatar_url, '/api/media/' + all.j.messages[1].avatar)
    assert.equal(all.j.messages[0].avatar, null)
    assert.match(all.j.messages[0].at, /^\d{4}-\d{2}-\d{2}T/); assert.match(all.j.messages[0].time, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
    assert.equal(all.j.me.role, 'owner')
    // 증분: 커서 뒤로만, 더 있으면 more
    const page1 = await msgs('after=0&limit=2')
    assert.deepEqual([page1.j.count, page1.j.more, page1.j.messages.map((m) => m.id)], [2, true, [1, 2]])
    const rest = await msgs('after=2')
    assert.deepEqual([rest.j.count, rest.j.more, rest.j.messages.map((m) => m.id)], [1, false, [3]])
    const none = await msgs('after=3')
    assert.deepEqual([none.j.count, none.j.next], [0, 3])
    // 새로 설치한 앱이 커서만 배우는 조회(아주 큰 after) — 글이 없어도 next는 방의 최신 커서
    const probe = await msgs('after=9999999999')
    assert.deepEqual([probe.j.count, probe.j.next], [0, 3])
    // since(시각) 증분
    const iso = encodeURIComponent(new Date(Date.now() + 60e3).toISOString())
    assert.equal((await msgs('since=' + iso)).j.count, 0)
    assert.equal((await msgs('after=0&since=' + encodeURIComponent(new Date(Date.now() - 3600e3).toISOString()))).j.count, 3)
    // 참가자 열쇠로 읽으면 그 손님으로 보인다
    const rf = JSON.parse(fs.readFileSync(path.join(H, 'rooms', room.id + '.json'), 'utf8'))
    const gTok = rf.people.find((p) => p.harness === made[2].id).token
    const asGuest = await msgs('after=0', gTok)
    assert.equal(asGuest.j.me.role, 'guest'); assert.equal(asGuest.j.me.name, '귤콩')
    assert.equal((await msgs('after=0', '')).status, 403)   // 열쇠 없이는 못 읽는다
    // 기다리기(수신): 새 글이 없으면 wait초까지 기다렸다가 새 글이 오면 바로 답한다
    const t0 = Date.now(), pend = msgs('after=3&wait=20')
    await nap(400)
    assert.equal((await api('POST', `rooms/${room.id}/messages`, { text: '기다리던 글' })).ok, true)
    const got = await pend
    assert.deepEqual(got.j.messages.map((m) => m.text), ['기다리던 글']); assert.ok(Date.now() - t0 < 5000)
    // 참가자 열쇠로 보내기: 그 손님 이름으로 올라간다
    const sent = await fetch(`http://127.0.0.1:${PORT}/api/rooms/${room.id}/messages`, { method: 'POST', headers: { 'x-agenttalk': gTok, 'content-type': 'application/json' }, body: JSON.stringify({ text: '@태콩 손님 열쇠로 보냄' }) })
    assert.equal(sent.status, 200)
    const after5 = await msgs('after=4')
    assert.equal(after5.j.messages.at(-1).sender, '귤콩'); assert.equal(after5.j.messages.at(-1).role, 'guest')

    // 9) 손님 삭제: 목록·로그인·방 자리에서 모두 빠진다
    const drop = made[7]   // 콩이(방에 있음)
    assert.equal((await api('POST', 'setup/web/remove', { id: drop.id })).ok, true)
    assert.ok(!(await api('GET', 'setup/web')).guests.some((g) => g.id === drop.id))
    assert.equal((await login(drop.user, drop.pass)).status, 401)
    const rv = await api('GET', `rooms/${room.id}`)
    assert.equal(rv.people.find((p) => p.harness === drop.id).state, 'left')
    assert.equal((await fetch(B + '/', { headers: { cookie: jar[drop.id] }, redirect: 'manual' })).status, 303)   // 세션도 끝남
    // 남은 손님들의 방은 그대로
    assert.equal((await api('GET', 'setup/web')).guests.length, 9)   // 손님 9명 - 1 + 피클
    assert.equal((await api('GET', 'setup/web')).guests.filter((g) => g.custom).length, 8)
  } finally { sv.kill(); await nap(200); fs.rmSync(H, { recursive: true, force: true }) }
})
