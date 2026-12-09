// 닷 브라우저 이름 바꾸기(12-09): 설정 화면(`Dots - 브라우저`)에서 「닷」 대신 방에서 부를 이름(예: 병석)을 바꾼다.
//  ① setup 함수: 앞뒤 공백 제거 · dot-browser.json의 다른 항목(url) 보존 · 빈 값/너무 긴 이름/줄바꿈 거부 · state.json 이름 갱신
//  ② 서버 API POST /api/setup/dotb/name: 설정 화면·초대 목록·이미 들어와 있는 방 참가자 이름이 새 이름으로 바뀐다
//  ③ 도는 다리(dot-browser-bridge.mjs): 설정 파일을 다시 읽어 다시 띄우지 않고 상태 파일 이름을 새로 쓴다
// 실제 OpenAI·크로미움에는 붙지 않는다(DOT_BROWSER_FAKE=1).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { spawn } from 'node:child_process'

const D = path.resolve(import.meta.dirname, '..'), nap = (ms) => new Promise((k) => setTimeout(k, ms))
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'))

test('setup: 이름 저장 — 공백 제거·url 보존·빈 값과 긴 이름 거부·상태 파일 이름 갱신', async () => {
  const H = fs.mkdtempSync(path.join(os.tmpdir(), 'aigit-dotn-'))
  process.env.AGENTTALK_HOME = H   // setup.mjs는 불러올 때 HOME을 정한다 → 다른 시험 파일과 같은 프로세스에서도 임시 폴더를 쓴다
  const S = await import('../setup.mjs')
  const cfgF = path.join(H, 'dot-browser.json'), stF = path.join(H, 'dot-browser', 'state.json')

  assert.equal(S.dotBrowserName(), '닷', '설정 파일이 없으면 기본 이름')
  assert.equal(S.dotBrowserConfig().name, undefined)
  fs.mkdirSync(path.join(H, 'dot-browser'), { recursive: true, mode: 0o700 })
  fs.writeFileSync(stF, JSON.stringify({ status: 'ready', name: '닷', url: 'https://chatgpt.com/', at: 1, account: 'a@b.c' }), { mode: 0o600 })
  fs.writeFileSync(cfgF, JSON.stringify({ url: 'https://chatgpt.com/g/g-test-dot', name: '닷' }), { mode: 0o600 })

  const r = S.setDotBrowserName('  병석  ')
  assert.deepEqual(r, { name: '병석', max: 24 })
  const cfg = readJson(cfgF)
  assert.deepEqual(cfg, { url: 'https://chatgpt.com/g/g-test-dot', name: '병석' }, 'url은 그대로 두고 name만 바꾼다')
  assert.equal(fs.statSync(cfgF).mode & 0o777, 0o600, '설정 파일은 0600')
  assert.equal(S.dotBrowserName(), '병석')
  const st = readJson(stF)
  assert.equal(st.name, '병석', '다리가 멈춰 있어도 설정 화면·초대 목록이 새 이름을 본다')
  assert.deepEqual({ status: st.status, url: st.url, at: st.at, account: st.account }, { status: 'ready', url: 'https://chatgpt.com/', at: 1, account: 'a@b.c' }, '상태 파일의 다른 항목은 건드리지 않는다')

  assert.throws(() => S.setDotBrowserName(''), /비어 있습니다/)
  assert.throws(() => S.setDotBrowserName('   '), /비어 있습니다/)
  assert.throws(() => S.setDotBrowserName('가'.repeat(25)), /24자/)
  assert.throws(() => S.setDotBrowserName('병석\n둘째 줄'), /줄바꿈/)
  assert.equal(readJson(cfgF).name, '병석', '실패한 저장은 파일을 바꾸지 않는다')

  assert.equal(S.setDotBrowserName('😀'.repeat(24)).name, '😀'.repeat(24), '24자(코드 포인트)까지 된다')
  assert.throws(() => S.setDotBrowserName(undefined), /비어 있습니다/)
})

test('서버 API·다리: 설정·초대 목록·방 이름이 바뀌고, 도는 다리가 설정 파일을 다시 읽는다', { timeout: 120000 }, async () => {
  const H = fs.mkdtempSync(path.join(os.tmpdir(), 'aigit-dotn-api-')), PORT = 48974
  const stateF = path.join(H, 'dot-browser', 'state.json'), cfgF = path.join(H, 'dot-browser.json')
  fs.mkdirSync(path.join(H, 'dot-browser'), { recursive: true, mode: 0o700 })
  fs.writeFileSync(stateF, JSON.stringify({ status: 'ready', name: '닷', url: 'https://chatgpt.com/', at: Date.now() }), { mode: 0o600 })
  fs.writeFileSync(cfgF, JSON.stringify({ url: 'https://chatgpt.com/g/g-test-dot', name: '닷' }), { mode: 0o600 })
  const env = { ...process.env, AGENTTALK_HOME: H, AGENTTALK_PORT: String(PORT), AGENTTALK_NO_AUTOSTART: '1', AGENTTALK_NO_OFFICE: '1', AGENTTALK_NO_AUTOUPDATE: '1', AGENTTALK_LOCAL_PEERS: 'python', DOT_BROWSER_FAKE: '1' }
  const srv = spawn(process.execPath, [path.join(D, 'server.mjs')], { env, stdio: 'ignore' })
  let br = null
  try {
    for (let i = 0; i < 80; i++) { try { await fetch(`http://127.0.0.1:${PORT}/api/hello`); break } catch { await nap(100) } }
    const tok = fs.readFileSync(path.join(H, 'owner.token'), 'utf8').trim()
    const raw = (p, body) => fetch(`http://127.0.0.1:${PORT}/api/${p}`, { method: 'POST', headers: { 'x-agenttalk': tok, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const call = async (p, body) => (await fetch(`http://127.0.0.1:${PORT}/api/${p}`, { method: body ? 'POST' : 'GET', headers: { 'x-agenttalk': tok }, body: body && JSON.stringify(body) })).json()

    // ① 처음 상태: 기본 이름이 설정 화면과 초대 목록에 뜬다
    const s0 = await call('setup')
    assert.equal(s0.agents.dotbrowser.name, '닷'); assert.equal(s0.agents.dotbrowser.nameMax, 24)
    const peers0 = (await call('peers?v=2')).machines.flatMap((m) => m.sessions.filter((s) => s.machine === 'dotbrowser'))
    assert.equal(peers0[0].name, '닷 - Dot 브라우저')

    // ② 빈 이름은 400이고 파일을 만들지 않는다
    const bad = await raw('setup/dotb/name', { name: '   ' })
    assert.equal(bad.status, 400)
    assert.match((await bad.json()).error, /비어 있습니다/)
    assert.equal(readJson(cfgF).name, '닷', '빈 이름으로는 바뀌지 않는다')

    // ③ 이름 저장: 앞뒤 공백을 빼고 url은 그대로 둔다
    const ok = await call('setup/dotb/name', { name: '  병석  ' })
    assert.equal(ok.name, '병석'); assert.equal(ok.max, 24)
    assert.deepEqual(readJson(cfgF), { url: 'https://chatgpt.com/g/g-test-dot', name: '병석' })
    assert.equal(readJson(stateF).name, '병석'); assert.equal(readJson(stateF).status, 'ready', '로그인 상태는 그대로')
    assert.equal((await call('setup')).agents.dotbrowser.name, '병석', '설정 화면이 새 이름을 본다')
    const peers1 = (await call('peers?v=2')).machines.flatMap((m) => m.sessions.filter((s) => s.machine === 'dotbrowser'))
    assert.equal(peers1[0].name, '병석 - Dot 브라우저', '초대 목록도 새 이름')

    // ④ 이미 방에 들어와 있는 닷 자리 이름도 바뀐다
    const r = await call('rooms', { kind: 'chat', who: [{ machine: 'dotbrowser', key: 'dotb' }] })
    const inRoom = async () => (await call(`rooms/${r.id}`)).people.find((p) => p.machine === 'dotbrowser')
    assert.equal((await inRoom()).name, '병석 - Dot 브라우저')
    assert.equal((await call('setup/dotb/name', { name: '귤콩' })).name, '귤콩')
    assert.equal((await inRoom()).name, '귤콩 - Dot 브라우저', '방 참가자 이름도 바로 바뀐다')

    // ⑤ 도는 다리: 다시 띄우지 않고 설정 파일을 다시 읽어 상태 파일 이름을 새로 쓴다(방 차례를 한 번 받아 상태를 남긴 뒤)
    br = spawn(process.execPath, [path.join(D, 'dot-browser-bridge.mjs'), 'run'], { env, stdio: 'ignore' })
    await call(`rooms/${r.id}/tell`, { text: '이름 시험이야' })
    let answered = null
    for (let i = 0; i < 80 && !answered; i++) { await nap(300); answered = (await call(`rooms/${r.id}`)).messages.find((m) => m.kind === 'talk' && /귤콩\(시험\) 답/.test(m.text)) }
    assert.ok(answered, '새 이름으로 닷 답이 방에 올라와야 함')
    assert.equal(readJson(stateF).name, '귤콩', '다리가 상태 파일에 새 이름을 적는다')

    fs.writeFileSync(cfgF, JSON.stringify({ url: 'https://chatgpt.com/g/g-test-dot', name: '병석이' }), { mode: 0o600 })   // 설정 화면 없이 파일만 바꿔도
    let synced = ''
    for (let i = 0; i < 40 && synced !== '병석이'; i++) { await nap(300); synced = readJson(stateF).name }
    assert.equal(synced, '병석이', '도는 다리가 설정 파일을 다시 읽어 상태 파일 이름을 고친다(다시 띄우지 않음)')
    assert.match(fs.readFileSync(path.join(H, 'dotbrowser-bridge.log'), 'utf8'), /이름 바뀜 병석이/)

    // ⑥ 너무 긴 이름은 400이고 그대로 둔다
    const long = await raw('setup/dotb/name', { name: '가'.repeat(25) })
    assert.equal(long.status, 400); assert.match((await long.json()).error, /24자/)
    assert.equal(readJson(cfgF).name, '병석이')
  } finally { br?.kill(); srv.kill() }
})
