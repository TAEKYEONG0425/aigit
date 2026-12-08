// 닷 브라우저 다리(2026-12-09): 가짜 브라우저(DOT_BROWSER_FAKE=1)로 실제 OpenAI에 붙지 않고
// ① 설정·초대 목록에 「Dots - 브라우저」가 뜨고 ② 방에 초대되어 방 주인 글에 답을 올리고
// ③ 세션이 풀리면 크래시 대신 방에 재로그인 안내를 올리고 ④ 쿠키 값이 기록·상태 파일에 남지 않는지 본다.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { spawn, spawnSync } from 'node:child_process'; import vm from 'node:vm'
import { parseCookies, READ } from '../dot-browser-bridge.mjs'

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

// ---- 화면 읽기(READ) 시험용 아주 작은 DOM 스텁: 문서 순서·querySelector·innerText가 쓰는 만큼만.
// 실제 배포된 chatgpt.com에는 붙지 않고, 구조만 흉내 내 본다(2026-12-09 새 구조 fallback 확인).
function selParts(sel) { return String(sel).split(',').map((s) => s.trim()).filter(Boolean) }
function matches(el, sel) {
  const m = /^([a-zA-Z][\w-]*)?((?:\[[^\]]*\]|\.[\w-]+)*)$/.exec(sel)
  if (!m) return false
  const [, tag, rest] = m
  if (tag && el.tagName !== tag.toUpperCase()) return false
  for (const t of rest.matchAll(/\[([\w-]+)(?:([*^$]?=)"([^"]*)")?\]/g)) {
    const [, name, op, v] = t, have = el.attrs[name]
    if (op === undefined) { if (have === undefined) return false }
    else if (op === '*=') { if (!String(have ?? '').includes(v)) return false }
    else if (op === '=') { if (have !== v) return false }
    else return false   // ^=·$=는 이 스크립트가 쓰지 않는다
  }
  for (const t of rest.replace(/\[[^\]]*\]/g, '').matchAll(/\.([\w-]+)/g)) if (!el.classes.has(t[1])) return false
  return true
}
class El {
  constructor(tag, attrs = {}, text = '') {
    this.tagName = String(tag || 'div').toUpperCase(); this.attrs = attrs; this.text = text
    this.classes = new Set(String(attrs.class || '').split(/\s+/).filter(Boolean)); this.children = []
  }
  add(...kids) { for (const k of kids) this.children.push(k); return this }
  *walk() { for (const c of this.children) { yield c; yield* c.walk() } }
  all() { return [...this.walk()] }
  querySelectorAll(sel) { const parts = selParts(sel); return this.all().filter((el) => parts.some((p) => matches(el, p))) }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null }
  get innerText() { return this.text + this.children.map((c) => c.innerText).join('') }
}
const runRead = (root) => vm.runInNewContext(READ, {
  document: { title: 'ChatGPT', readyState: 'complete', querySelectorAll: (s) => root.querySelectorAll(s), querySelector: (s) => root.querySelector(s) },
  location: { href: 'https://chatgpt.com/' },
})

// 새 구조(2026-12-09): 답시지 [data-conversation-role="assistant"], 본문 [data-response-body]. 예전 구조와 함께 읽는다
test('새 화면 구조([data-conversation-role]/[data-response-body])에서도 답 목록·마지막 답·스트리밍을 읽는다', () => {
  const root = new El('main')
  const user = new El('div', { 'data-conversation-role': 'user' })
  user.add(new El('div', { 'data-response-body': '' }, '첫 질문이야'))
  const a1 = new El('div', { 'data-conversation-role': 'assistant' })
  a1.add(new El('div', { 'data-response-body': '' }, '첫 번째 답'))
  const a2 = new El('div', { 'data-conversation-role': 'assistant' })
  a2.add(new El('div', { 'data-response-body': '' }, '두 번째 답입니다'))
  root.add(user, a1, a2)

  const r = runRead(root)
  assert.equal(r.count, 2, '답 메시지 수(사용자 글은 빼고)')
  assert.equal(r.text, '두 번째 답입니다', '마지막 답의 [data-response-body] 글')
  assert.equal(r.stop, false)
  assert.equal(r.login, false)

  root.add(new El('button', { 'data-testid': 'stop-button' }))
  assert.equal(runRead(root).stop, true, '새 화면 구조에서도 스트리밍(중지 단추)을 감지한다')
})

test('예전 화면 구조([data-message-author-role] + .markdown)도 그대로 읽는다', () => {
  const root = new El('main')
  const a = new El('div', { class: 'agent-turn', 'data-message-author-role': 'assistant' })
  a.add(new El('div', { class: 'markdown prose' }, '예전 구조 답'))
  root.add(a)
  const r = runRead(root)
  assert.equal(r.count, 1)
  assert.equal(r.text, '예전 구조 답')
})

test('두 구조가 섞여 있어도 같은 답을 두 번 세지 않고, 본문 칸이 없으면 답 칸 글을 그대로 읽는다', () => {
  const root = new El('main')
  const both = new El('div', { 'data-message-author-role': 'assistant', 'data-conversation-role': 'assistant' })
  both.add(new El('div', { 'data-response-body': '' }, '섞인 구조 답'))
  const plain = new El('div', { 'data-conversation-role': 'assistant' }, '본문 칸 없는 답')
  root.add(both, plain)
  const r = runRead(root)
  assert.equal(r.count, 2, '두 선택자에 같이 걸리는 답은 한 번만 센다')
  assert.equal(r.text, '본문 칸 없는 답', '본문 선택자가 없으면 답 칸 자체의 글')
})
