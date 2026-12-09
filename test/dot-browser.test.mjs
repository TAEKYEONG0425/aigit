// 닷 브라우저 다리(2026-12-09): 가짜 브라우저(DOT_BROWSER_FAKE=1)로 실제 OpenAI에 붙지 않고
// ① 설정·초대 목록에 「Dots - 브라우저」가 뜨고 ② 방에 초대되어 방 주인 글에 답을 올리고
// ③ 세션이 풀리면 크래시 대신 방에 재로그인 안내를 올리고 ④ 쿠키 값이 기록·상태 파일에 남지 않는지 본다.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { spawn, spawnSync } from 'node:child_process'; import vm from 'node:vm'
import { parseCookies, READ, SEND_TARGET, DRAFT, submit, answerChanged } from '../dot-browser-bridge.mjs'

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
    this.parentElement = null
  }
  add(...kids) { for (const k of kids) { k.parentElement = this; this.children.push(k) } return this }
  *walk() { for (const c of this.children) { yield c; yield* c.walk() } }
  all() { return [...this.walk()] }
  querySelectorAll(sel) { const parts = selParts(sel); return this.all().filter((el) => parts.some((p) => matches(el, p))) }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null }
  matches(sel) { return selParts(sel).some((p) => matches(this, p)) }   // 브라우저처럼 요소 하나가 선택자에 걸리는지
  getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null }
  contains(el) { for (let p = el; p; p = p.parentElement) if (p === this) return true; return false }
  path() { const p = []; for (let n = this; n; n = n.parentElement) p.unshift(n); return p }
  compareDocumentPosition(other) {   // 표준 값: FOLLOWING=4, PRECEDING=2, CONTAINS=8, CONTAINED_BY=16
    if (!other || other === this) return 0
    if (this.contains(other)) return 20
    if (other.contains(this)) return 10
    const a = this.path(), b = other.path()
    if (a[0] !== b[0]) return 1
    for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) {
      const sibs = a[i].parentElement.children
      return sibs.indexOf(a[i]) < sibs.indexOf(b[i]) ? 4 : 2
    }
    return 0
  }
  getBoundingClientRect() { return this.rect || { left: 0, top: 0, width: 0, height: 0 } }
  scrollIntoView() {}
  get innerText() { return this.text + this.children.map((c) => c.innerText).join('') }
}
const runScript = (src, root) => vm.runInNewContext(src, {
  document: { title: 'ChatGPT', readyState: 'complete', querySelectorAll: (s) => root.querySelectorAll(s), querySelector: (s) => root.querySelector(s) },
  location: { href: 'https://chatgpt.com/' },
})
const runRead = (root) => runScript(READ, root)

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

// 새 화면(12-09)의 실제 구조: 답 칸([data-conversation-role="assistant"])은 「ChatGPT said:」 제목(h4)만이고,
// 본문([data-response-body])은 그 부모(말풍선) 안 형제로 온다. 답 칸 안만 찾으면 「ChatGPT said:」(13자)만 읽힌다.
test('새 화면: h4 답 칸만 있고 본문은 부모(말풍선) 안 형제에 있어도 본문을 읽는다', () => {
  const root = new El('main')
  const userTurn = new El('div', { 'data-conversation-role': 'user' })
  userTurn.add(new El('div', { 'data-response-body': '' }, '첫 질문이야'))
  const turn = new El('div', { class: 'assistant-turn' })
  turn.add(
    new El('h4', { 'data-conversation-role': 'assistant' }, 'ChatGPT said:'),
    new El('div', { 'data-response-body': '' }, '실제 답변 본문입니다'),
  )
  root.add(userTurn, turn)

  const r = runRead(root)
  assert.equal(r.count, 1, '답 칸(h4) 하나만 센다(방 주인 글은 빼고)')
  assert.equal(r.text, '실제 답변 본문입니다', '부모 안 [data-response-body]의 본문을 읽는다')
  assert.doesNotMatch(r.text, /ChatGPT said:/, '제목만 읽으면 안 된다')
})

test('새 화면: 앞선 답까지 든 넓은 그릇에서는 앞 답을 이번 답으로 읽지 않는다', () => {
  const root = new El('main')
  const convo = new El('div', { class: 'conversation' })
  const first = new El('div', { 'data-conversation-role': 'assistant' })
  first.add(new El('div', { 'data-response-body': '' }, '첫 번째 답'))
  const userTurn = new El('div', { 'data-conversation-role': 'user' })
  userTurn.add(new El('div', { 'data-response-body': '' }, '두 번째 질문'))
  const turn = new El('div', { class: 'assistant-turn' })
  turn.add(new El('h4', { 'data-conversation-role': 'assistant' }, 'ChatGPT said:'))   // 이번 답: 본문이 아직 없다
  convo.add(first, userTurn, turn)
  root.add(convo)

  const r = runRead(root)
  assert.equal(r.count, 2)
  assert.doesNotMatch(r.text, /첫 번째 답|두 번째 질문/, '앞선 답·방 주인 글을 이번 답으로 읽지 않는다')
  assert.equal(r.text, '', '본문을 못 찾고 머리말만 남으면 빈 글로 둔다(머리말을 답으로 올리지 않는다)')
})

test('새 화면: 같은 그릇에 방 주인 글 본문이 있어도 답으로 읽지 않는다', () => {
  const root = new El('main')
  const box = new El('div', { class: 'bubble' })
  const u = new El('div', { 'data-conversation-role': 'user' })
  u.add(new El('div', { 'data-response-body': '' }, '방 주인 질문'))
  box.add(u, new El('h4', { 'data-conversation-role': 'assistant' }, 'ChatGPT said:'))
  root.add(box)

  const r = runRead(root)
  assert.doesNotMatch(r.text, /방 주인 질문/, 'role=user 안의 본문은 답 본문이 아니다')
})

// ---- 닷 직통 화면(chatgpt.com/dots, 12-09): 답 칸에는 「ChatGPT said:」 머리말만 있고 본문에는 표식이 없다.
// 본문은 같은 말풍선(부모) 안 형제 블록의 맨 글로 오고, 그 옆에 단추(「Copy」)와 방 주인 글이 같이 있다.
test('닷 화면: 표식 없는 본문을 머리말·단추·앞선 답·방 주인 글을 빼고 읽는다', () => {
  const root = new El('main')
  const convo = new El('div', { class: 'conversation' })
  const q1 = new El('div', { 'data-conversation-role': 'user' }, '닷아 첫 질문이야')
  const a1 = new El('div', { class: 'assistant-turn' })
  a1.add(new El('h4', { 'data-conversation-role': 'assistant' }, 'ChatGPT said:'), new El('div', { class: 'bubble' }, '첫 번째 답'))
  const q2 = new El('div', { 'data-conversation-role': 'user' }, '오늘 대구 날씨 알려 줘')
  const a2 = new El('div', { class: 'assistant-turn' })   // 최신 답: 머리말만 있고 본문 표식이 없다
  a2.add(
    new El('h4', { 'data-conversation-role': 'assistant' }, 'ChatGPT said:'),
    new El('div', { class: 'bubble' }, '오늘 대구는 흐리고 낮 최고 7도입니다.'),
    new El('button', { 'aria-label': 'Copy' }, 'Copy'),
  )
  convo.add(q1, a1, q2, a2)
  root.add(convo)

  const r = runRead(root)
  assert.equal(r.count, 2, '답 턴은 두 개(방 주인 글은 세지 않는다)')
  assert.equal(r.text, '오늘 대구는 흐리고 낮 최고 7도입니다.', '표식이 없어도 최신 답 본문을 읽는다')
  assert.doesNotMatch(r.text, /ChatGPT said:|Copy|첫 번째 답|날씨 알려 줘/, '머리말·단추·앞선 답·방 주인 글은 답 본문이 아니다')
})

test('닷 화면: 머리말과 본문이 같은 답 칸 안에 있으면 머리말만 빼고 읽는다', () => {
  const root = new El('main')
  const a = new El('div', { 'data-conversation-role': 'assistant' })
  a.add(new El('h6', {}, 'ChatGPT said:'), new El('div', { class: 'body' }, '본문이 답 칸 안에 옵니다'))
  root.add(a)

  const r = runRead(root)
  assert.equal(r.text, '본문이 답 칸 안에 옵니다')
  assert.doesNotMatch(r.text, /ChatGPT said:/)
})

test('닷 화면: 표식 있는 본문([data-response-body])이 있으면 그쪽을 먼저 읽는다(기존 화면 그대로)', () => {
  const root = new El('main')
  const turn = new El('div', { class: 'assistant-turn' })
  turn.add(
    new El('h4', { 'data-conversation-role': 'assistant' }, 'ChatGPT said:'),
    new El('div', { 'data-response-body': '' }, '표식 있는 본문'),
    new El('div', { class: 'bubble' }, '표식 없는 다른 글'),
  )
  root.add(turn)
  assert.equal(runRead(root).text, '표식 있는 본문')
})

// ---- 닷 직통(codex-web) 실제 DOM(12-09 실측): 방 주인 글은 article.message-row.self, 닷 답변은
// article.message-row[data-dot-message="true"], 본문은 그 안 .message-bubble-content.
// 같은 행에 [data-message-timestamp] 시각과 복사/평가 단추가 붙어 있어 행 글을 통째로 읽으면 섞인다.
const codexRow = ({ self = false, body = null, stamp = '오후 2:31' } = {}) => {
  const row = new El('article', self ? { class: 'message-row self' } : { class: 'message-row', 'data-dot-message': 'true' })
  const bubble = new El('div', { class: 'message-bubble' })
  if (body != null) bubble.add(new El('div', { class: 'message-bubble-content' }, body))
  bubble.add(new El('div', { 'data-message-timestamp': '2026-12-09T05:31:00.000Z' }, stamp))
  const actions = new El('div', { class: 'message-actions' })
  actions.add(new El('button', { 'aria-label': 'Copy' }, 'Copy'), new El('button', { 'aria-label': 'Good response' }, 'Good response'))
  bubble.add(actions)
  row.add(bubble)
  return row
}

test('닷 직통(codex-web) 화면: article.message-row 행에서 .message-bubble-content만 읽고 시각·단추는 뺀다', () => {
  const root = new El('main')
  const list = new El('div', { class: 'message-list' })
  list.add(
    codexRow({ self: true, body: '초록등대 739 알려 줘' }),
    codexRow({ body: '첫 번째 답입니다' }),
    codexRow({ self: true, body: '오늘 대구 날씨는?' }),
    codexRow({ body: '초록등대 739' }),   // 실제 화면 검증에서 읽힌 마지막 답
  )
  root.add(list)

  const r = runRead(root)
  assert.equal(r.count, 2, '닷 답변 행만 센다(방 주인 글 행 article.message-row.self는 빼고)')
  assert.equal(r.text, '초록등대 739', '마지막 답의 .message-bubble-content 글')
  assert.doesNotMatch(r.text, /오후 2:31|Copy|Good response|날씨는|알려 줘/, '시각·단추·방 주인 글은 답 본문이 아니다')
  assert.equal(r.stop, false)

  root.add(new El('button', { 'data-testid': 'stop-button' }))
  assert.equal(runRead(root).stop, true, '닷 직통 화면에서도 스트리밍(중지 단추)을 감지한다')
})

test('닷 직통 화면: 본문 칸(.message-bubble-content)이 없으면 행 글에서 시각·단추를 빼고 읽는다', () => {
  const root = new El('main')
  const row = new El('article', { class: 'message-row', 'data-dot-message': 'true' })
  row.add(
    new El('div', { class: 'body' }, '본문이 행 안에 바로 옵니다'),
    new El('span', { 'data-message-timestamp': '2026-12-09T05:31:00.000Z' }, '오후 2:31'),
    new El('button', { 'aria-label': 'Copy' }, 'Copy'),
  )
  root.add(row)

  const r = runRead(root)
  assert.equal(r.text, '본문이 행 안에 바로 옵니다')
  assert.doesNotMatch(r.text, /오후 2:31|Copy/)
})

// ---- 시각(타임스탬프) 제거(12-09 오라클 실측): 답 맨 앞줄에 「3:06 AM」·「3:07 AM」이 붙어 올라왔다.
// ① 본문 칸 안 시각 요소(<time>·[class*="timestamp"]·[data-message-timestamp])는 글에서 빼고
// ② 표식을 못 가려낸 단독 시각 줄은 안전망으로 지운다(본문이 시작된 뒤의 시간 표현은 건드리지 않는다).
// 12-09 오라클 실화면: 본문 칸(.message-bubble-content) 안에
// <div class="message-meta" data-markdown-copy="exclude"><time data-markdown-copy="exclude" datetime="...">3:07 AM</time></div>가
// 직접 들어 있어서 예전 [data-message-timestamp]로는 안 걸러졌다. .message-meta·time·[data-markdown-copy="exclude"]로 건다.
test('답 앞줄의 시각: 본문 칸 안 .message-meta 그릇에 든 <time>3:07 AM</time>은 답으로 읽지 않는다', () => {
  const root = new El('main')
  const row = new El('article', { class: 'message-row', 'data-dot-message': 'true' })
  const body = new El('div', { class: 'message-bubble-content' })
  const meta = new El('div', { class: 'message-meta', 'data-markdown-copy': 'exclude' })   // 오라클 실화면 구조 그대로
  meta.add(new El('time', { 'data-markdown-copy': 'exclude', datetime: '2026-12-08T18:07:00.000Z' }, '3:07 AM'))
  body.add(meta, new El('p', {}, '오라클 방에 올릴 순수 답변입니다.'))
  row.add(body)
  root.add(row)

  const r = runRead(root)
  assert.equal(r.text, '오라클 방에 올릴 순수 답변입니다.')
  assert.doesNotMatch(r.text, /3:07 AM/)
})

test('답 앞줄의 시각: 본문 칸 안 <time>·[class*="timestamp"]·[data-message-timestamp] 요소는 답으로 읽지 않는다', () => {
  const root = new El('main')
  const row = new El('article', { class: 'message-row', 'data-dot-message': 'true' })
  const body = new El('div', { class: 'message-bubble-content' })
  body.add(
    new El('time', { class: 'bubble-clock' }, '3:06 AM'),
    new El('div', { class: 'message-timestamp' }, '3:07 AM'),
    new El('span', { 'data-message-timestamp': '2026-12-09T05:31:00.000Z' }, '오후 2:31'),
    new El('p', {}, '오늘 대구는 흐리고 낮 최고 7도입니다.'),
  )
  row.add(body)
  root.add(row)

  const r = runRead(root)
  assert.equal(r.text, '오늘 대구는 흐리고 낮 최고 7도입니다.')
  assert.doesNotMatch(r.text, /3:06 AM|3:07 AM|오후 2:31/)
})

test('답 앞줄의 시각: 본문 글에 남은 단독 시각 줄("3:06 AM"·"오후 3:07")과 앞쪽 빈 줄을 지우고 본문 속 시간은 그대로 둔다', () => {
  const read = (text) => {
    const root = new El('main')
    const row = new El('article', { class: 'message-row', 'data-dot-message': 'true' })
    row.add(new El('div', { class: 'message-bubble-content' }, text))
    root.add(row)
    return runRead(root)
  }
  assert.equal(read('\n\n3:06 AM\n오늘 대구는 흐립니다.\n15:00\n회의가 있습니다.').text,
    '오늘 대구는 흐립니다.\n15:00\n회의가 있습니다.', '앞줄 시각만 지우고 본문 가운데 단독 시각(15:00)은 남긴다')
  assert.equal(read('오후 3:07\n내일은 맑겠습니다.').text, '내일은 맑겠습니다.', '한국어 오전·오후 표기')
  assert.equal(read('3:06:15 pm\n소문자·초 단위 표기도 지운다.').text, '소문자·초 단위 표기도 지운다.')
  assert.equal(read('3:06 AM\n3:07 AM\n두 줄 다 시각이면 둘 다 지운다.').text, '두 줄 다 시각이면 둘 다 지운다.')
  assert.equal(read('보통 답변입니다.\n3:06 AM').text, '보통 답변입니다.\n3:06 AM', '본문이 시작된 뒤의 시각 줄은 건드리지 않는다')
  assert.equal(read('3시 6분에 시작합니다.').text, '3시 6분에 시작합니다.', '본문 속 시간 표현은 그대로')
})

test('답 앞줄의 시각: 표식 없는 닷 화면에서도 본문 옆 타임스탬프 블록([class*="timestamp"])을 답으로 읽지 않는다', () => {
  const root = new El('main')
  const turn = new El('div', { class: 'assistant-turn' })
  turn.add(
    new El('h4', { 'data-conversation-role': 'assistant' }, 'ChatGPT said:'),
    new El('div', { class: 'message-timestamp' }, '3:06 AM'),
    new El('div', { class: 'bubble' }, '본문만 남습니다.'),
  )
  root.add(turn)

  const r = runRead(root)
  assert.equal(r.text, '본문만 남습니다.')
  assert.doesNotMatch(r.text, /3:06 AM|ChatGPT said:/)
})

test('닷 직통 화면: 새 답 행이 생기면 답 턴 수 변화로, 같은 행이 자라면 글 변화로 시작을 잡는다', () => {
  const root = new El('main')
  const list = new El('div', { class: 'message-list' })
  list.add(codexRow({ self: true, body: '질문' }), codexRow({ body: '첫 번째 답' }))
  root.add(list)
  const before = runRead(root)
  assert.equal(before.count, 1)
  assert.equal(before.text, '첫 번째 답')

  root.add(codexRow({ self: true, body: '두 번째 질문' }), codexRow({ body: '' }))   // 새 답 행: 본문이 아직 비었다
  const started = runRead(root)
  assert.equal(started.count, 2, '새 답 행이 생기면 답 턴 수가 는다')
  assert.equal(started.text, '', '본문이 비면 「ChatGPT said:」 같은 껍데기 대신 빈 글')
  assert.equal(answerChanged(before, started), true, '답 턴 수 변화로 새 답 시작을 잡는다')

  const grown = (() => {   // 마지막 답 행의 말풍선에 본문이 붙은 상태
    const r2 = new El('main')
    const l2 = new El('div', { class: 'message-list' })
    l2.add(codexRow({ self: true, body: '질문' }), codexRow({ body: '첫 번째 답' }), codexRow({ self: true, body: '두 번째 질문' }), codexRow({ body: '두 번째 답입니다' }))
    r2.add(l2)
    return runRead(r2)
  })()
  assert.equal(grown.text, '두 번째 답입니다')
  assert.equal(answerChanged(started, grown), true, '답 턴 수는 그대로여도 본문이 차면 변화')
  assert.equal(answerChanged(grown, { ...grown }), false, '같은 화면을 다시 읽으면 변화 없음(조용해지면 완료)')
})

// 완료 판정: 본문 표식 개수가 그대로여도(닷 화면) 최신 답 턴 수·글 변화로 시작을 잡는다.
test('완료·변화 판정: 본문 표식 개수만이 아니라 답 턴 수·답 글·스트리밍 변화를 함께 본다', () => {
  const base = { count: 1, text: '첫 번째 답', stop: false }
  assert.equal(answerChanged(base, { ...base }), false, '아무 변화가 없으면 거짓')
  assert.equal(answerChanged(base, { ...base, text: '첫 번째 답입' }), true, '표식 개수가 같아도 답 글이 자라면 변화')
  assert.equal(answerChanged(base, { ...base, count: 2 }), true, '답 턴 수가 늘면 변화(글이 아직 비어도)')
  assert.equal(answerChanged(base, { ...base, count: 1, text: '', stop: true }), true, '스트리밍(중지 단추)만 있어도 시작으로 본다')
  assert.equal(answerChanged({ count: 0, text: '' }, { count: 1, text: '' }), true, '빈 답에서 머리말 턴이 생겨도 변화')
  assert.equal(answerChanged(null, base), false)
})

test('닷 화면: 머리말만 읽히던 상태에서 본문이 붙으면 변화로 잡는다', () => {
  const root = new El('main')
  const turn = new El('div', { class: 'assistant-turn' })
  turn.add(new El('h4', { 'data-conversation-role': 'assistant' }, 'ChatGPT said:'))
  root.add(turn)
  const before = runRead(root)
  assert.equal(before.count, 1)
  assert.equal(before.text, '', '머리말만 있을 때는 빈 글(「ChatGPT said:」를 답으로 올리지 않는다)')
  assert.doesNotMatch(before.text, /ChatGPT said:/)

  turn.add(new El('div', { class: 'bubble' }, '이제 본문이 왔습니다'))
  const now = runRead(root)
  assert.equal(now.text, '이제 본문이 왔습니다')
  assert.equal(answerChanged(before, now), true, '답 턴 수가 같아도 글 변화로 새 답을 잡는다')
  assert.equal(answerChanged(now, { ...now }), false, '같은 화면을 두 번 읽으면 변화 없음(조용해지면 완료)')
})

// ---- 보내기: 새 화면의 보내기 단추는 b.click()만으로는 안 눌리고 초안만 남는다(12-09).
// 좌표를 구해 CDP 실제 마우스 이벤트로 누르고 초안이 비었는지로 확인, 안 되면 Enter(text:'\r')로 대체한다.
function screen({ button = true, disabled = false, mouseSends = true, enterSends = true } = {}) {
  const root = new El('main')
  const composer = new El('div', { contenteditable: 'true' }, '보낼 글')
  root.add(composer)
  if (button) {
    const b = new El('button', { 'aria-label': 'Send' })
    b.rect = { left: 100, top: 200, width: 40, height: 40 }   // 가운데 (120, 220)
    if (disabled) b.disabled = true
    root.add(b)
  }
  const calls = []
  const page = {
    calls, root, composer,
    async evaluate(src) { return runScript(src, root) },
    async call(method, params = {}) {
      calls.push({ method, params })
      if (method === 'Input.dispatchMouseEvent' && params.type === 'mouseReleased' && mouseSends) composer.text = ''
      if (method === 'Input.dispatchKeyEvent' && params.type === 'keyDown' && enterSends) composer.text = ''
      return {}
    },
  }
  return page
}

test('보내기: 단추 좌표를 구해 CDP 마우스(mousePressed/mouseReleased)로 누르고 초안이 비면 전송 성공', async () => {
  const p = screen()
  const t0 = runScript(SEND_TARGET, p.root)
  assert.deepEqual(JSON.parse(JSON.stringify(t0)), { ok: true, x: 120, y: 220 }, '보내기 단추 가운데 좌표')
  const r = await submit(p)
  assert.equal(r.sent, true); assert.equal(r.how, 'mouse')
  const types = p.calls.filter((c) => c.method === 'Input.dispatchMouseEvent').map((c) => c.params.type)
  assert.deepEqual(types, ['mouseMoved', 'mousePressed', 'mouseReleased'], '실제 마우스 이벤트로 누른다')
  for (const c of p.calls.filter((c) => c.method === 'Input.dispatchMouseEvent')) assert.deepEqual({ x: c.params.x, y: c.params.y }, { x: 120, y: 220 })
  assert.equal(p.calls.filter((c) => c.method === 'Input.dispatchKeyEvent').length, 0, '마우스로 전송되면 Enter를 누르지 않는다')
  assert.equal(p.composer.innerText, '', '초안이 비었다')
})

test('보내기: 단추가 없거나 잠겨 있으면 Enter 경로(keyDown text \\r)로 보낸다', async () => {
  for (const opt of [{ button: false }, { disabled: true }]) {
    const p = screen(opt)
    assert.equal(runScript(SEND_TARGET, p.root).ok, false, '좌표를 못 구한다')
    const r = await submit(p)
    assert.equal(r.how, 'enter'); assert.equal(r.sent, true)
    assert.equal(p.calls.filter((c) => c.method === 'Input.dispatchMouseEvent').length, 0, '단추를 못 찾으면 마우스를 쏘지 않는다')
    const down = p.calls.find((c) => c.method === 'Input.dispatchKeyEvent' && c.params.type === 'keyDown')
    assert.equal(down.params.key, 'Enter'); assert.equal(down.params.windowsVirtualKeyCode, 13)
    assert.equal(down.params.text, '\r', '새 화면은 keyDown에 text:\\r이 있어야 전송된다')
  }
})

test('보내기: 단추를 눌러도 초안이 남으면 Enter로 대체하고, 그래도 안 되면 보내지 못했다고 알린다', async () => {
  const p = screen({ mouseSends: false })
  const r = await submit(p)
  assert.equal(r.how, 'enter'); assert.equal(r.sent, true, '마우스가 안 되면 Enter로 보낸다')
  assert.ok(p.calls.some((c) => c.method === 'Input.dispatchMouseEvent'))

  const p2 = screen({ mouseSends: false, enterSends: false })
  const r2 = await submit(p2)
  assert.deepEqual({ sent: r2.sent, how: r2.how }, { sent: false, how: 'enter' }, '초안이 안 비면 전송 실패로 남긴다')
})
