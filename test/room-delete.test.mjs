// 방 삭제(12-22): DELETE /api/rooms/:id — 방 주인만, 401/403 경계·404·경로 탈출 방지·삭제 전 백업·목록 제외·다른 방 무영향
// 옛 POST /api/rooms/:id/delete 도 같은 함수를 쓰고, 웹 UI는 방 이름·복구 불가 안내를 띄운 뒤 DELETE를 보낸다
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import http from 'node:http'
import { spawn } from 'node:child_process'
import * as R from '../room.mjs'
import * as OFF from '../ai-office.mjs'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aigit-room-delete-'))
const nap = (ms) => new Promise((k) => setTimeout(k, ms))
const roomWith = (id, names) => {
  const r = R.newChat({ who: names.map((name) => ({ name, machine: 'local' })) })
  r.id = id
  r.people.forEach((p) => { p.state = 'joined' })
  R.chatTell(r, '안녕하세요')   // 방 주인 글 하나
  r.people.forEach((p) => { p.state = 'joined' })
  return r
}

test('UI: 방 삭제는 방 이름·복구 불가 안내를 띄우고 DELETE /api/rooms/:id 를 보낸다', () => {
  const html = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'ui-chat.html'), 'utf8')
  assert.match(html, /delQ:n=>`「\$\{n\}」 방을 삭제할까요\?`/)
  assert.match(html, /delNote:'방을 삭제하면 대화 기록과 오피스 상태가 모두 지워지며 복구할 수 없습니다\.'/)
  assert.match(html, /api\('rooms'\+?\/?'?\+?r\.id[^']*,\s*undefined,\s*'DELETE'\)|api\('rooms\/'\+r\.id,undefined,'DELETE'\)/)
  assert.match(html, /S\.delQ\(nm\(r\)\)/)
  assert.match(html, /S\.delNote/)
})

test('HTTP: DELETE /api/rooms/:id 인증·404·백업·목록 제외·다른 방 무영향', { timeout: 60000 }, async () => {
  const D = path.resolve(import.meta.dirname, '..'), home = tmp(), PORT = 48979, B = `http://127.0.0.1:${PORT}`
  fs.mkdirSync(path.join(home, 'rooms'), { recursive: true })
  const target = roomWith('abcd1234', ['금콩 - 팀장', '태콩 - 검토', '귤콩 - 개발'])
  const other = roomWith('cafebabe', ['금콩 - 팀장', '제미나이 - 조사'])
  fs.writeFileSync(path.join(home, 'rooms', 'abcd1234.json'), JSON.stringify(target))
  fs.writeFileSync(path.join(home, 'rooms', 'cafebabe.json'), JSON.stringify(other))
  OFF.saveState(home, 'abcd1234', OFF.emptyState('abcd1234'))
  OFF.saveState(home, 'cafebabe', OFF.emptyState('cafebabe'))
  const end1 = fs.statSync(path.join(home, 'office', 'abcd1234.json')).size
  assert.ok(end1 > 0)
  fs.writeFileSync(path.join(home, 'order.json'), JSON.stringify({ ids: ['abcd1234', 'cafebabe'] }))
  const bin = path.join(home, 'bin'); fs.mkdirSync(bin)
  fs.writeFileSync(path.join(bin, 'python3'), '#!/bin/sh\ncat >/dev/null; echo "[]"\n', { mode: 0o755 })
  const child = spawn(process.execPath, [path.join(D, 'server.mjs')], {
    env: { ...process.env, PATH: bin + ':' + process.env.PATH, AGENTTALK_HOME: home, AGENTTALK_PORT: String(PORT), AGENTTALK_NO_OFFICE: '1', AGENTTALK_NO_AUTOUPDATE: '1', AGENTTALK_LOCAL_PEERS: 'python' },
    stdio: 'ignore',
  })
  const raw = (p, { method = 'GET', headers = {}, body = null } = {}) => new Promise((ok, bad) => {
    const r = http.request({ host: '127.0.0.1', port: PORT, path: p, method, headers }, (s) => {
      let b = ''; s.setEncoding('utf8'); s.on('data', (d) => (b += d)); s.on('end', () => ok({ status: s.statusCode, headers: s.headers, body: b }))
    })
    r.on('error', bad); if (body != null) r.write(body); r.end()
  })
  try {
    for (let i = 0; i < 60; i++) { try { await fetch(`${B}/api/hello`); break } catch { await nap(100) } }
    const tok = fs.readFileSync(path.join(home, 'owner.token'), 'utf8').trim()
    const plug = fs.readFileSync(path.join(home, 'plugin.token'), 'utf8').trim()
    const part = target.people[1].token
    const del = (id, t) => raw('/api/rooms/' + id, { method: 'DELETE', headers: t ? { 'x-agenttalk': t } : {} })
    const post = async (p, body, t = tok) => {
      const r = await fetch(`${B}/api/${p}`, { method: 'POST', headers: { 'x-agenttalk': t, 'content-type': 'application/json' }, body: JSON.stringify(body) })
      return { s: r.status, j: await r.json() }
    }

    // 1) 인증 경계: 열쇠 없음 401, 참가자·플러그인 403. 없는 방이어도 인증을 먼저 본다
    assert.equal((await del('abcd1234')).status, 401)
    assert.equal((await del('deadbeef')).status, 401)
    assert.equal((await del('abcd1234', part)).status, 403)
    assert.equal((await del('abcd1234', plug)).status, 403)
    // 공개 호스트에서도 열쇠 없으면 401
    const pub = await raw('/api/rooms/abcd1234', { method: 'DELETE', headers: { host: 'office.example.com' } })
    assert.equal(pub.status, 401)

    // 2) 경로 탈출 방지: 방 id는 정해진 형식만, 파일 경로에 쓰지 않는다
    assert.equal((await del('..%2f..%2fowner.token', tok)).status, 400)
    assert.ok([400, 403, 404].includes((await del('../owner.token', tok)).status))   // 경로를 정규화해 다른 주소로 보내도 차단
    assert.equal((await del('not-a-room', tok)).status, 400)
    assert.equal(fs.existsSync(path.join(home, 'owner.token')), true)
    assert.equal((await del('deadbeef', tok)).status, 404)
    assert.equal((await post('rooms/deadbeef/delete', {}, tok)).s, 404)

    // 3) 방 주인 DELETE 성공 → 백업 파일(0600, 글 수 보존) + 방 파일·오피스 상태 삭제 + 목록에서 빠짐
    const msgs = target.messages.length
    const g = await del('abcd1234', tok)
    assert.equal(g.status, 200)
    const gj = JSON.parse(g.body)
    assert.equal(gj.ok, true); assert.equal(gj.id, 'abcd1234')
    assert.match(gj.backup, /^backups[\\/]rooms-deleted[\\/]abcd1234-.*\.json$/)
    const bf = path.join(home, gj.backup)
    assert.equal(fs.existsSync(bf), true)
    assert.equal(fs.statSync(bf).mode & 0o777, 0o600)
    const back = JSON.parse(fs.readFileSync(bf, 'utf8'))
    assert.equal(back.id, 'abcd1234'); assert.equal(back.messages.length, msgs + 1); assert.equal(back.messages.at(-1).kind, 'note'); assert.equal(back.status, 'done'); assert.equal(back.title || back.topic, target.title || target.topic)
    assert.equal(fs.existsSync(path.join(home, 'rooms', 'abcd1234.json')), false)
    assert.equal(fs.existsSync(path.join(home, 'office', 'abcd1234.json')), false)
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, 'order.json'), 'utf8')).ids, ['cafebabe'])

    // 삭제된 방은 404, 목록에 없음. 다시 지우면 404
    assert.equal((await raw('/api/rooms/abcd1234', { headers: { 'x-agenttalk': tok } })).status, 404)
    assert.equal((await del('abcd1234', tok)).status, 404)
    const list = JSON.parse((await raw('/api/rooms', { headers: { 'x-agenttalk': tok } })).body)
    assert.deepEqual(list.rooms.map((r) => r.id), ['cafebabe'])

    // 4) 다른 방·전역 설정은 그대로
    const o = await raw('/api/rooms/cafebabe', { headers: { 'x-agenttalk': tok } })
    assert.equal(o.status, 200); assert.equal(JSON.parse(o.body).id, 'cafebabe')
    assert.equal(fs.existsSync(path.join(home, 'rooms', 'cafebabe.json')), true)
    assert.equal(fs.existsSync(path.join(home, 'office', 'cafebabe.json')), true)

    // 5) 옛 POST /api/rooms/:id/delete 도 같은 길: 백업을 남기고 지운다
    const p2 = await post('rooms/cafebabe/delete', {})
    assert.equal(p2.s, 200); assert.equal(p2.j.ok, true); assert.match(p2.j.backup, /cafebabe-/)
    assert.equal(fs.existsSync(path.join(home, 'rooms', 'cafebabe.json')), false)
    assert.equal((await raw('/api/rooms', { headers: { 'x-agenttalk': tok } })).status, 200)
    assert.deepEqual(JSON.parse((await raw('/api/rooms', { headers: { 'x-agenttalk': tok } })).body).rooms, [])
  } finally {
    child.kill('SIGKILL'); await nap(150)
    fs.rmSync(home, { recursive: true, force: true })
  }
})
