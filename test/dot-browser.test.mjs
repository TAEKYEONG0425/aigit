// 닷 브라우저 다리(2026-12-09): 가짜 브라우저(DOT_BROWSER_FAKE=1)로 실제 OpenAI에 붙지 않고
// ① 설정·초대 목록에 「Dots - 브라우저」가 뜨고 ② 방에 초대되어 방 주인 글에 답을 올리고
// ③ 세션이 풀리면 크래시 대신 방에 재로그인 안내를 올리고 ④ 쿠키 값이 기록·상태 파일에 남지 않는지 본다.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { spawn, spawnSync } from 'node:child_process'
import { parseCookies } from '../dot-browser-bridge.mjs'

const D = path.resolve(import.meta.dirname, '..'), nap = (ms) => new Promise((k) => setTimeout(k, ms))

test('닷 브라우저 다리: 초대 → 방 주인 글 → 답 게시 → 세션 만료 안내 → 비밀 미기록', { timeout: 90000 }, async () => {
  const H = fs.mkdtempSync(path.join(os.tmpdir(), 'aigit-dotb-')), PORT = 48971
  fs.mkdirSync(path.join(H, 'dot-browser'), { recursive: true, mode: 0o700 })
  fs.writeFileSync(path.join(H, 'dot-browser', 'state.json'), JSON.stringify({ status: 'ready', name: '닷', url: 'https://chatgpt.com/', at: Date.now() }))
  const env = { ...process.env, AGENTTALK_HOME: H, AGENTTALK_PORT: String(PORT), AGENTTALK_NO_OFFICE: '1', AGENTTALK_NO_AUTOUPDATE: '1', AGENTTALK_LOCAL_PEERS: 'python', DOT_BROWSER_FAKE: '1', DOT_BROWSER_FAKE_EXPIRE_AFTER: '1', DOT_BROWSER_FAKE_SENT: path.join(H, 'sent.jsonl') }
  const srv = spawn(process.execPath, [path.join(D, 'server.mjs')], { env, stdio: 'ignore' })
  let br = null
  try {
    for (let i = 0; i < 60; i++) { try { await fetch(`http://127.0.0.1:${PORT}/api/hello`); break } catch { await nap(100) } }
    const tok = fs.readFileSync(path.join(H, 'owner.token'), 'utf8').trim()
    const call = async (p, body) => (await fetch(`http://127.0.0.1:${PORT}/api/${p}`, { method: body ? 'POST' : 'GET', headers: { 'x-agenttalk': tok }, body: body && JSON.stringify(body) })).json()

    // ① 설정 화면·초대 목록
    const set = await call('setup')
    assert.ok(set.agents.dotbrowser, '설정에 dotbrowser 줄이 있어야 함')
    assert.equal(set.agents.dotbrowser.ready, true, '로그인된 프로필이면 ready')
    assert.equal(set.agents.dotbrowser.label, 'Dots (브라우저)')
    const peers = (await call('peers?v=2')).machines.flatMap((m) => m.sessions.filter((s) => s.machine === 'dotbrowser'))
    assert.equal(peers.length, 1, '초대 목록에 닷 브라우저가 하나')
    assert.equal(peers[0].name, '닷 - Dot 브라우저'); assert.equal(peers[0].key, 'dotb')

    // ② 방 초대 → 방 주인 글(@ 없이) → 답을 방에 올린다
    const r = await call('rooms', { kind: 'chat', who: [{ machine: 'dotbrowser', key: 'dotb' }] })
    br = spawn(process.execPath, [path.join(D, 'dot-browser-bridge.mjs'), 'run'], { env, stdio: 'ignore' })
    await call(`rooms/${r.id}/tell`, { text: '연결 시험이야' })
    let got
    for (let i = 0; i < 80 && !got; i++) { await nap(300); got = (await call(`rooms/${r.id}`)).messages.find((m) => m.kind === 'talk' && /닷\(시험\) 답/.test(m.text)) }
    assert.ok(got, '닷 답이 방에 올라와야 함')
    assert.match(got.text, /^닷\(시험\) 답:/)
    const sent = fs.readFileSync(path.join(H, 'sent.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l).text)   // 닷 화면에 실제로 들어간 글
    assert.equal(sent.length, 1)
    assert.match(sent[0], /^\[NORR 대화방에서 온 글\]/)   // 방 글에 붙는 규칙(되돌릴 수 없는 일은 방 주인에게)
    assert.match(sent[0], /연결 시험이야$/)                 // 방 주인 글이 그대로 들어간다

    // ③ 세션 만료: 크래시하지 않고 방에 재로그인 안내를 올리고 차례를 넘긴다(두 번째 답은 없다)
    await call(`rooms/${r.id}/tell`, { text: '@닷 계속해 줘' })
    let notice
    for (let i = 0; i < 80 && !notice; i++) { await nap(300); notice = (await call(`rooms/${r.id}`)).messages.find((m) => m.kind === 'talk' && /재로그인이 필요합니다/.test(m.text)) }
    assert.ok(notice, '@닷 호출 뒤 재로그인 안내가 방에 올라와야 함')
    const answered = (await call(`rooms/${r.id}`)).messages.filter((m) => m.kind === 'talk' && /닷\(시험\) 답/.test(m.text))
    assert.equal(answered.length, 1, '세션이 풀린 뒤에는 답하지 않아야 함')
    assert.equal(fs.readFileSync(path.join(H, 'sent.jsonl'), 'utf8').trim().split('\n').length, 1, '풀린 뒤에는 닷 화면에 넣지도 않는다')

    // 상태 파일은 로그인 여부만 남긴다(쿠키·토큰 없음)
    const st = JSON.parse(fs.readFileSync(path.join(H, 'dot-browser', 'state.json'), 'utf8'))
    assert.equal(st.status, 'login_required')
    for (const k of Object.keys(st)) assert.ok(['status', 'name', 'url', 'at', 'account'].includes(k), `상태 파일에 이상한 항목: ${k}`)
    const logTxt = fs.readFileSync(path.join(H, 'dotbrowser-bridge.log'), 'utf8')
    assert.match(logTxt, /세션 상태/)
    assert.doesNotMatch(logTxt, /SECRET-COOKIE-VALUE/)

    // ④ import-session: 쿠키 값은 프로필로만 가고 상태 파일·기록에 남지 않는다(여기서는 크로미움 대신 /bin/true라 여는 단계에서 멈춘다)
    const cf = path.join(H, 'cookies.json')
    fs.writeFileSync(cf, JSON.stringify([{ name: '__Secure-next-auth.session-token', value: 'SECRET-COOKIE-VALUE', domain: '.chatgpt.com', secure: true, httpOnly: true, sameSite: 'lax' }]))
    const run = spawnSync(process.execPath, [path.join(D, 'dot-browser-bridge.mjs'), 'import-session', cf], { env: { ...env, DOT_BROWSER_CHROME: '/bin/true' }, encoding: 'utf8' })
    assert.notEqual(run.status, 0, '브라우저가 없으면 import-session은 실패한다')
    assert.ok(!fs.readFileSync(path.join(H, 'dot-browser', 'state.json'), 'utf8').includes('SECRET-COOKIE-VALUE'), '상태 파일에 쿠키 값이 남으면 안 됨')
    assert.ok(!fs.readFileSync(path.join(H, 'dotbrowser-bridge.log'), 'utf8').includes('SECRET-COOKIE-VALUE'), '기록에 쿠키 값이 남으면 안 됨')
  } finally { br?.kill(); srv.kill() }
})

test('쿠키/세션 JSON 읽기: Chrome 내보내기·storageState·sessionToken을 프로필 쿠키로 바꾼다', () => {
  const c = parseCookies(JSON.stringify([{ name: '__Secure-next-auth.session-token', value: 'v1', domain: 'chatgpt.com', sameSite: 'lax', expires: 1900000000 }]))
  assert.equal(c.length, 1)
  assert.deepEqual({ name: c[0].name, domain: c[0].domain, path: c[0].path, secure: c[0].secure, sameSite: c[0].sameSite, expires: c[0].expires },
    { name: '__Secure-next-auth.session-token', domain: '.chatgpt.com', path: '/', secure: true, sameSite: 'Lax', expires: 1900000000 })
  const s = parseCookies(JSON.stringify({ cookies: [{ name: 'a', value: 'b' }] }))   // Playwright storageState
  assert.equal(s[0].domain, '.chatgpt.com')
  const t = parseCookies(JSON.stringify({ sessionToken: 'tok' }))
  assert.equal(t[0].name, '__Secure-next-auth.session-token'); assert.equal(t[0].value, 'tok')
  assert.throws(() => parseCookies('not json'))
})
