// 설정 화면의 Gemini API(12-09) 시험: ui-chat.html의 <script>를 작은 DOM 스텁 위에서 실제로 돌려
//  ①문법·실행 오류 없이 뜨는지 ②키 필요·연결됨(돌고 있음)·키만 있음 상태가 그려지는지
//  ③키 저장·연결 해제·키 삭제가 규격의 경로·본문(/api/setup/gemini/key|disconnect|forget)으로 나가는지
//  ③-1 키가 있을 때 키를 비우면 POST /api/setup/gemini/model로 모델만 바꾸는지, 첫 키 저장에는 model을 빼는지(12-09 보완)
//  ④화면 어디에도 키 원문이 남지 않고 keyHint(끝 4자)만 보이는지 ⑤초대 목록에 Gemini가 기존 참가자와 같게 뜨는지
//  ⑥좁은 화면(390px)에서 줄이 쌓이도록 한 CSS 규칙이 있는지.
// 실제 서버·실제 Gemini에는 붙지 않는다(fetch는 가짜).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'

const D = path.resolve(import.meta.dirname, '..')
const HTML = fs.readFileSync(path.join(D, 'ui-chat.html'), 'utf8')
const SRC = HTML.match(/<script>([\s\S]*)<\/script>/)[1]
const CSS = HTML.slice(HTML.indexOf('<style>'), HTML.indexOf('</style>'))
const KEY = 'AIzaSyTestKey-1234567890abcdefghij'   // 시험용 가짜 키(어디에도 저장하지 않는다)
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)) }

// ---- 아주 작은 DOM 스텁: 이 화면이 쓰는 만큼만(요소 만들기·붙이기·클래스·글자·querySelector) ----
function matchSel(el, sel) {
  const nots = [...sel.matchAll(/:not\(([^)]*)\)/g)].map((m) => m[1])
  const base = sel.replace(/:not\([^)]*\)/g, '')
  const tag = (base.match(/^[a-zA-Z][a-zA-Z0-9-]*/) || [])[0]
  if (tag && el.tagName !== tag.toUpperCase()) return false
  for (const m of base.matchAll(/\.([A-Za-z0-9_-]+)/g)) if (!el._cls.has(m[1])) return false
  if (base.includes(':checked') && !el.checked) return false
  if (base.includes(':disabled') && !el.disabled) return false
  for (const n of nots) if (matchSel(el, n)) return false
  return true
}
class Style { constructor() { this._p = {} } setProperty(k, v) { this._p[k] = v } removeProperty(k) { delete this._p[k] } }
function makeDom(ids) {
  const REG = []
  class El {
    constructor(tag) {
      this.tagName = String(tag || 'div').toUpperCase(); this.children = []; this.attrs = {}; this.dataset = {}; this._cls = new Set()
      this._text = ''; this.style = new Style(); this.listeners = {}; this.hidden = false; this.parent = null; this.open = false
      this.classList = { add: (...c) => c.forEach((x) => this._cls.add(x)), remove: (...c) => c.forEach((x) => this._cls.delete(x)),
        contains: (c) => this._cls.has(c), toggle: (c) => (this._cls.has(c) ? this._cls.delete(c) : this._cls.add(c)) }
      REG.push(this)
    }
    get className() { return [...this._cls].join(' ') }
    set className(v) { this._cls = new Set(String(v || '').split(/\s+/).filter(Boolean)) }
    get id() { return this.attrs.id || '' }
    set id(v) { this.attrs.id = String(v) }
    get textContent() { return this._text + this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join('') }
    set textContent(v) { this._text = v == null ? '' : String(v); this.children = [] }
    get innerText() { return this.textContent }
    set innerText(v) { this.textContent = v }
    get innerHTML() { return this._html || '' }
    set innerHTML(v) { this._html = String(v); this._text = ''; this.children = [] }   // 스텁은 그리지 않고 담아만 둔다
    get childNodes() { return this.children }
    get firstChild() { return this.children[0] }
    get value() {
      if (this.tagName === 'SELECT') { const o = this.children.find((c) => c && c.tagName === 'OPTION' && c.selected) || this.children.find((c) => c && c.tagName === 'OPTION'); return o ? o.value : '' }
      return this._val == null ? '' : this._val
    }
    set value(v) {
      if (this.tagName === 'SELECT') { this._val = String(v); for (const c of this.children) if (c && c.tagName === 'OPTION') c.selected = c.value === String(v); return }
      this._val = String(v)
    }
    get clientHeight() { return 100 } get scrollHeight() { return 100 } get scrollTop() { return 0 }
    get offsetWidth() { return 100 } get offsetHeight() { return 20 }
    append(...n) {
      for (const x of n) { if (x == null || x === false) continue; if (typeof x === 'string') { this.children.push(x); continue } x.parent = this; this.children.push(x) }
      return this
    }
    appendChild(n) { this.append(n); return n }
    prepend(...n) { this.children.unshift(...n); return this }
    replaceChildren(...n) { this.children = []; this._text = ''; return this.append(...n) }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this) }
    replaceWith(n) { const p = this.parent; if (!p) return; p.children = p.children.map((c) => (c === this ? n : c)); if (n) n.parent = p }
    contains(o) { if (o === this) return true; return this.children.some((c) => typeof c !== 'string' && c.contains && c.contains(o)) }
    setAttribute(k, v) { this.attrs[k] = String(v) }
    getAttribute(k) { return this.attrs[k] == null ? null : this.attrs[k] }
    removeAttribute(k) { delete this.attrs[k] }
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f) }
    removeEventListener() {}
    focus() { this.focused = true } select() {} scrollIntoView() {}
    cloneNode() { const e = new El(this.tagName); e._cls = new Set(this._cls); e._text = this._text; e.attrs = { ...this.attrs }; return e }
    showModal() { this.open = true } close() { this.open = false; (this.listeners.close || []).forEach((f) => f()) }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null }
    querySelectorAll(sel) { const out = []; const walk = (n) => { for (const c of n.children) { if (typeof c === 'string') continue; if (matchSel(c, sel)) out.push(c); walk(c) } }; walk(this); return out }
    getBoundingClientRect() { return { top: 0, left: 0, right: 100, bottom: 20, width: 100, height: 20 } }
  }
  const doc = {
    createElement: (t) => new El(t),
    createTextNode: (t) => ({ textContent: String(t) }),
    getElementById: (id) => { for (let i = REG.length - 1; i >= 0; i--) if (REG[i].id === id) return REG[i]; return null },   // 새로 그린 것(마지막)이 현재 화면
    querySelector: (s) => REG.find((e) => matchSel(e, s)) || null,
    querySelectorAll: (s) => REG.filter((e) => matchSel(e, s)),
    head: new El('head'), body: new El('body'), documentElement: new El('html'),
    hidden: false, title: '', addEventListener() {},
  }
  for (const id of ids) { const e = new El('div'); e.id = id }   // index.html에 있는 id를 미리 만들어 둔다
  return doc
}

// ---- 서버 대신: 경로별 가짜 응답 ----
function setupPayload(s) {
  const row = (label, extra = {}) => ({ label, connected: false, running: false, ready: false, need: 'login', why: '연결이 필요합니다', ...extra })
  return {
    server: { up: true, autostart: true, dir: '/tmp/aigit', version: '0.6.5' },
    pickles: [],
    gemini: { keySet: s.keySet, keyHint: s.keySet ? s.keyHint : null, model: s.model, models: s.models || [], connected: s.connected, running: s.running },
    agents: {
      pickle: row('피클'), muse: row('뮤즈'), aside: row('Aside'), dots: row('Dots', { need: 'token' }), dotbrowser: row('Dots (브라우저)'),
      gemini_api: { label: 'Gemini API', connected: s.connected, running: s.running, ready: s.keySet, need: s.keySet ? null : 'key', why: s.keySet ? null : 'Gemini API 키를 넣어 주세요(Google AI Studio에서 발급).' },
    },
    tools: {}, node: '22.18.0', platform: 'linux', config: '/tmp/aigit/config.json',
  }
}
function boot() {
  const state = { keySet: false, keyHint: null, model: 'gemini-2.5-flash', models: [], connected: false, running: false, replies: {} }
  const calls = []
  const base = {
    'rooms': () => ({ desk: false, profiles: {}, rooms: [] }),
    'peers?v=2': () => ({ machines: [] }),
    'setup/star': () => ({}),
    'setup': () => setupPayload(state),
    'setup/tailscale': () => ({ installed: false, running: false, serve: null, peers: [] }),
    'setup/web': () => ({ on: false, guests: [], presets: [], maxGuests: 200, funnel: null }),
    'setup/update': () => ({ pinned: true }),
    'auth/status': () => ({ hasPass: false, sessions: 0 }),
    'setup/connect': () => ({ ok: true, msg: '연결했습니다' }),
    'setup/gemini/disconnect': () => { state.connected = false; state.running = false; return { ok: true, keySet: state.keySet, connected: false, running: false } },
    'setup/gemini/forget': () => { state.keySet = false; state.keyHint = null; state.connected = false; state.running = false; return { ok: true, keySet: false, connected: false, running: false } },
    'setup/gemini/key': () => ({ ok: true, keySet: true, keyHint: '…4f2c', model: 'gemini-2.5-flash', models: ['gemini-2.5-flash', 'gemini-2.5-pro'], autostart: true, note: '' }),
    'setup/gemini/model': (b) => { state.model = b.model; return { ok: true, keySet: true, keyHint: '…4f2c', model: b.model, models: state.models.length ? state.models : ['gemini-2.5-flash', 'gemini-2.5-pro'], connected: state.connected, running: state.running } },   // 모델만 바꾸기(키 입력 없이)
  }
  const fetchStub = async (url, opt = {}) => {
    const u = String(url)
    if (u.includes('/assets/')) return { ok: false, status: 404, json: async () => ({}), text: async () => '' }
    const p = u.replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\//, '')
    const body = opt.body ? JSON.parse(opt.body) : undefined
    calls.push({ path: p, method: opt.method || 'GET', body })
    const fn = state.replies[p] || base[p]
    const j = fn ? fn(body) : {}
    if (j && j.__status) return { ok: false, status: j.__status, json: async () => j.data }
    return { ok: true, status: 200, json: async () => j }
  }
  const store = new Map()
  const ids = [...HTML.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])
  const document = makeDom(ids)
  const sandbox = {
    document, fetch: fetchStub, console,
    location: { search: '', hash: '', href: 'http://127.0.0.1:48610/', protocol: 'http:', hostname: '127.0.0.1', pathname: '/' },
    navigator: { language: 'ko' }, history: { replaceState() {} },
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    addEventListener() {}, alert() {}, confirm: () => true,
    setTimeout: (fn, ms) => { if (!ms) queueMicrotask(() => { try { fn() } catch {} }); return 0 }, clearTimeout() {},
    setInterval: () => 0, clearInterval() {}, innerWidth: 1280, innerHeight: 800,
    URL, URLSearchParams, crypto: globalThis.crypto, btoa, atob, Event: class { constructor(t) { this.type = t } },
    window: { addEventListener() {} },
  }
  sandbox.globalThis = sandbox
  const ctx = vm.createContext(sandbox)
  vm.runInContext(SRC, ctx, { filename: 'ui-chat.html' })   // 문법·실행 오류가 있으면 여기서 던진다
  const run = (code) => vm.runInContext(code, ctx)
  const text = () => run("document.getElementById('set').textContent")
  const gem = () => run("document.getElementById('gemsec')")
  const btn = (label) => { const r = gem(); return r && r.querySelectorAll('button').find((b) => b.textContent === label) }
  return { ctx, run, text, gem, btn, state, calls, document }
}
async function openPanel(app) {
  await app.run('openSet()')
  await settle()
}

test('설정 화면: Gemini API 줄이 키 필요 상태로 뜨고 입력·모델 고르기가 password로 나온다', async () => {
  const app = boot()
  await openPanel(app)
  const t = app.text()
  assert.match(t, /Gemini API/, '에이전트 칸에 Gemini API가 있어야 한다')
  assert.match(t, /API 키가 필요합니다/, '키가 없으면 「키 필요」로 보여야 한다')
  const row = app.gem()
  assert.ok(row, 'gemsec 줄이 있어야 한다')
  const input = row.querySelector('input')
  assert.equal(input.type, 'password', '키는 비밀번호 입력이어야 한다')   // 화면에 입력한 키가 드러나지 않게
  assert.match(input.placeholder, /AIza/)
  const sel = row.querySelector('select')
  assert.ok(sel, '모델 고르기가 있어야 한다')
  assert.deepEqual([...sel.children].map((o) => o.value), ['gemini-2.5-flash'], '키를 넣기 전에는 지금 모델만 고를 수 있다')
  assert.equal(sel.value, 'gemini-2.5-flash', '기본 모델이 골라져 있어야 한다')
  assert.equal(app.btn('연결')?.tagName, 'BUTTON')
})

test('설정 화면: 빈 키는 서버로 보내지 않고 안내만 한다', async () => {
  const app = boot()
  await openPanel(app)
  await app.btn('연결').onclick()
  assert.equal(app.calls.filter((c) => c.path === 'setup/gemini/key').length, 0, '빈 키는 보내지 않는다')
  assert.match(app.text(), /API 키를 넣어 주세요/)
})

test('설정 화면: 첫 키 저장은 키만 보내고(모델을 고르지 않았으면 model을 생략), 실패하면 서버 문장을 그대로 보여 준다', async () => {
  const app = boot()
  await openPanel(app)
  app.state.replies['setup/gemini/key'] = () => ({ __status: 400, data: { error: 'API 키가 유효하지 않습니다. Google AI Studio에서 발급한 키인지 확인해 주세요.' } })
  let row = app.gem()
  row.querySelector('input').value = KEY
  await app.btn('연결').onclick()
  await settle()
  const call = app.calls.filter((c) => c.path === 'setup/gemini/key').pop()
  assert.ok(call, '키 저장 요청이 나가야 한다')
  assert.equal(call.method, 'POST')
  assert.equal(call.body.key, KEY)
  assert.ok(!('model' in call.body), '모델을 고르지 않았으면 본문에서 model을 생략한다(서버가 쓸 수 있는 첫 모델을 고른다)')   // 모델 목록을 모르는 첫 저장이 models.includes 400에 걸리지 않게
  const t = app.text()
  assert.match(t, /API 키가 유효하지 않습니다/)
  assert.ok(!t.includes(KEY), '실패해도 화면 글자에 키 원문이 남지 않는다')
  row = app.gem()
  assert.equal(row.querySelector('input').value, KEY, '실패하면 넣은 키를 지우지 않는다(다시 넣지 않게)')
})

test('설정 화면: 키를 저장하면 keyHint(끝 4자)만 보이고 입력창은 비며, 모델 목록이 채워진다', async () => {
  const app = boot()
  await openPanel(app)
  app.state.replies['setup/gemini/key'] = (b) => {
    app.state.keySet = true; app.state.keyHint = '…4f2c'; app.state.connected = false; app.state.running = false
    if (b.model) app.state.model = b.model
    return { ok: true, keySet: true, keyHint: '…4f2c', model: 'gemini-2.5-pro', models: ['gemini-2.5-flash', 'gemini-2.5-pro'], autostart: false, note: '' }
  }
  app.gem().querySelector('input').value = KEY
  await app.btn('연결').onclick()
  await settle()
  const row = app.gem()
  const t = row.textContent
  assert.match(t, /…4f2c/, '끝 4자만 보여 준다')
  assert.ok(!t.includes(KEY), '키 원문은 화면에 없다')
  assert.match(t, /키 있음 · 연결 안 됨/, '키는 저장했지만 다리는 안 떠 있는 상태')
  assert.equal(row.querySelector('input'), null, '성공하면 키 입력창을 비우고 닫는다')
  app.btn('키·모델').onclick()
  await settle()
  const sel = app.gem().querySelector('select')
  assert.deepEqual([...sel.children].map((o) => o.value), ['gemini-2.5-flash', 'gemini-2.5-pro'], '키로 확인한 모델 목록을 보여 준다')
  assert.equal(sel.value, 'gemini-2.5-pro', '저장한 모델이 골라져 있다')
  assert.match(app.gem().textContent, /키를 비우고 「저장」을 누르면/, '모델만 바꿀 수 있는 길을 안내한다')
})

test('설정 화면: 키가 있을 때 키를 비우고 저장하면 POST setup/gemini/model로 모델만 바꾼다(키를 다시 넣지 않는다)', async () => {
  const app = boot()
  app.state.keySet = true; app.state.keyHint = '…4f2c'; app.state.connected = true; app.state.running = true
  app.state.models = ['gemini-2.5-flash', 'gemini-2.5-pro']
  await openPanel(app)
  await app.btn('키·모델').onclick()
  await settle()
  const before = app.calls.length
  const sel = app.gem().querySelector('select')
  assert.match(app.gem().querySelector('input').placeholder, /새 키로 바꿀 때만/, '키가 있을 때는 키 입력이 선택임을 알려 준다')
  sel.value = 'gemini-2.5-pro'; sel.onchange()   // 사용자가 모델을 고른다
  await app.btn('저장').onclick()
  await settle()
  const call = app.calls.filter((c) => c.path === 'setup/gemini/model').pop()
  assert.ok(call, '모델만 바꾸는 경로로 나가야 한다')
  assert.equal(call.method, 'POST')
  assert.deepEqual(call.body, { model: 'gemini-2.5-pro' }, '본문에는 model만 있다(키를 다시 보내지 않는다)')
  assert.equal(app.calls.filter((c) => c.path === 'setup/gemini/key').length, 0, '키 저장 경로로는 나가지 않는다')
  assert.ok(app.calls.length > before)
  const t = app.text()
  assert.match(t, /모델을 바꿨습니다/, '바꿨다는 안내를 보여 준다')
  assert.match(t, /gemini-2\.5-pro/, '바꾼 모델이 줄에 보인다')
  assert.ok(!t.includes(KEY), '화면에 키 원문은 없다')
})

test('설정 화면: 키가 있어도 새 키를 넣으면 키 저장 경로로 가고, 그때는 고른 모델을 함께 보낸다', async () => {
  const app = boot()
  app.state.keySet = true; app.state.keyHint = '…4f2c'; app.state.connected = true; app.state.running = true
  app.state.models = ['gemini-2.5-flash', 'gemini-2.5-pro']
  await openPanel(app)
  await app.btn('키·모델').onclick()
  await settle()
  const sel = app.gem().querySelector('select')
  sel.value = 'gemini-2.5-pro'; sel.onchange()
  app.gem().querySelector('input').value = KEY
  await app.btn('저장').onclick()
  await settle()
  const call = app.calls.filter((c) => c.path === 'setup/gemini/key').pop()
  assert.ok(call, '키를 넣었으면 키 저장 경로로 간다')
  assert.equal(call.body.key, KEY)
  assert.equal(call.body.model, 'gemini-2.5-pro', '사용자가 고른 모델은 함께 보낸다')
  assert.equal(app.calls.filter((c) => c.path === 'setup/gemini/model').length, 0, '모델만 바꾸는 경로로는 나가지 않는다')
})

test('설정 화면: GET setup의 gemini.models로 폼을 열기 전부터 모델 목록을 채운다', async () => {
  const app = boot()
  app.state.keySet = true; app.state.keyHint = '…4f2c'; app.state.model = 'gemini-2.5-pro'
  app.state.models = ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.5-flash-lite']
  await openPanel(app)
  assert.equal(app.calls.filter((c) => c.path === 'setup/gemini' || c.path === 'setup/gemini/key').length, 0, '목록은 setup 응답에서 온다(따로 부르지 않는다)')
  await app.btn('키·모델').onclick()
  await settle()
  const sel = app.gem().querySelector('select')
  assert.deepEqual([...sel.children].map((o) => o.value), ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.5-flash-lite'], '서버가 준 목록을 그대로 보여 준다')
  assert.equal(sel.value, 'gemini-2.5-pro', '지금 쓰는 모델이 골라져 있다')
})

test('설정 화면: 키가 없어도 서버가 준 목록이 있으면 첫 화면 폼에 모델 후보가 뜬다', async () => {
  const app = boot()
  app.state.keySet = false; app.state.models = ['gemini-2.5-flash', 'gemini-2.5-pro']   // 키를 지웠어도 확인했던 목록은 남아 있다
  await openPanel(app)
  const sel = app.gem().querySelector('select')
  assert.deepEqual([...sel.children].map((o) => o.value), ['gemini-2.5-flash', 'gemini-2.5-pro'])
})

test('설정 화면: 연결 해제(키 유지)와 키 삭제가 각각의 경로로 나가고 상태가 바뀐다', async () => {
  const app = boot()
  await openPanel(app)
  app.state.keySet = true; app.state.keyHint = '…4f2c'; app.state.connected = true; app.state.running = true
  await app.run('SET=null')
  await app.run('loadSet()')
  await settle()
  assert.match(app.gem().textContent, /연결됨 · 돌고 있음/)
  await app.btn('빼기').onclick()
  await settle()
  assert.equal(app.calls.filter((c) => c.path === 'setup/gemini/disconnect').pop()?.method, 'POST')
  let t = app.text()
  assert.match(t, /키 있음 · 연결 안 됨/, '연결만 끄고 키는 남긴다')
  assert.match(t, /…4f2c/)
  const cancel = app.btn('취소'); if (cancel) { cancel.onclick(); await settle() }
  await app.btn('키 삭제').onclick()
  await settle()
  assert.equal(app.calls.filter((c) => c.path === 'setup/gemini/forget').pop()?.method, 'POST')
  t = app.text()
  assert.match(t, /API 키가 필요합니다/, '키까지 지우면 다시 키 필요로 돌아온다')
  assert.ok(!t.includes('…4f2c'))
  assert.ok(app.gem().querySelector('input'), '키를 지우면 입력창이 다시 나온다')
})

test('초대 목록: Gemini가 기존 참가자와 같은 모양(아이콘·이름·mux)으로 뜬다', async () => {
  const app = boot()
  await openPanel(app)
  app.run("P=[{label:'이 PC',error:null,sessions:[{machine:'gemini_api',key:'gemini:Gemini - gemini-2.5-flash',name:'Gemini - gemini-2.5-flash',harness:'gemini',mux:'Gemini API',status:'idle'}]}];drawPick()")
  const pick = app.run("document.getElementById('pick')")
  const t = pick.textContent
  assert.match(t, /Gemini API/, 'mux 이름')
  assert.match(t, /Gemini - gemini-2\.5-flash/, '모델이 붙은 참가자 이름')
  assert.ok(pick.querySelector('.cb'), '고를 수 있는 체크상자가 있어야 초대된다')
  assert.ok(pick.querySelector('.hi.mono'), 'gemini 아이콘(단색 심볼)이 붙는다')
})

test('좁은 화면(390px): Gemini 줄의 입력·고르기·단추가 한 줄씩 쌓이게 하는 규칙이 있다', () => {
  assert.match(CSS, /\.set \.gform\{display:flex;flex-wrap:wrap/, '폼은 줄바꿈되는 flex여야 한다')
  const at = CSS.indexOf('@media(max-width:420px){.set .gform')
  assert.ok(at >= 0, 'Gemini 줄을 위한 420px 규칙이 있어야 한다')
  const m = CSS.slice(at, at + 400)
  assert.match(m, /\.set \.gform input\.txt,\.set \.gform select\.txt\{flex:1 1 100%/, '390px에서는 입력·고르기가 한 줄 전체를 쓴다')
  assert.match(m, /\.set \.gform \.btn\{flex:1 1 auto/, '단추도 줄에 맞춰 늘어난다')
  assert.match(CSS, /html\.glass \.set \.gform select\.txt/, '글래스 테마에서도 고르기 단추 모양을 맞춘다')
})
