// @이름 자동완성(12-22 지시: 「이름 자동완성 넣고 이름 써지면 자동으로 띄어쓰기 되게해줘」)
// ui-chat.html의 <script>를 작은 DOM 스텁 위에서 실제로 돌려 확인한다.
//  ①@를 치면 방 참가자 + 공통(전체·피클·all·모두) + 방 주인(태경)이 뜬다(중복 없이)
//  ②치는 대로(한글 조합 중간 포함) 걸러진다 ③↑↓·Enter·Tab로 고르고 Escape로 닫는다
//  ④고르면 @<이름> + 띄어쓰기 한 칸이 붙고 커서는 그 뒤, Enter는 보내지 않고 선택만 한다
//  ⑤마우스·터치(pointerdown/mousedown) 탭으로도 고른다 ⑥이미 부른 이름은 목록에서 빠진다
//  ⑦이름에 HTML이 들어 있어도 글자로만 그려진다
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'

const D = path.resolve(import.meta.dirname, '..')
const HTML = fs.readFileSync(path.join(D, 'ui-chat.html'), 'utf8')
const SRC = HTML.match(/<script>([\s\S]*)<\/script>/)[1]
const settle = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)) }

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
      this._text = ''; this._html = ''; this._val = ''; this._selStart = 0; this._selEnd = 0; this.focused = false
      this.style = new Style(); this.listeners = {}; this.hidden = false; this.parent = null; this.open = false
      this.classList = { add: (...c) => c.forEach((x) => this._cls.add(x)), remove: (...c) => c.forEach((x) => this._cls.delete(x)),
        contains: (c) => this._cls.has(c), toggle: (c) => (this._cls.has(c) ? this._cls.delete(c) : this._cls.add(c)) }
      REG.push(this)
    }
    get className() { return [...this._cls].join(' ') }
    set className(v) { this._cls = new Set(String(v || '').split(/\s+/).filter(Boolean)) }
    get id() { return this.attrs.id || '' }
    set id(v) { this.attrs.id = String(v) }
    get textContent() { return this._text + this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join('') }
    set textContent(v) { this._text = v == null ? '' : String(v); this.children = []; this._html = '' }
    get innerText() { return this.textContent }
    set innerText(v) { this.textContent = v }
    get innerHTML() { return this._html || '' }
    set innerHTML(v) { this._html = String(v); this._text = ''; this.children = [] }
    get childNodes() { return this.children }
    get firstChild() { return this.children[0] }
    get value() { return this._val == null ? '' : this._val }
    set value(v) { this._val = String(v == null ? '' : v); this._selStart = this._selEnd = this._val.length }
    get selectionStart() { return this._selStart }
    set selectionStart(v) { this._selStart = Math.max(0, Math.min(this._val.length, Number(v) || 0)) }
    get selectionEnd() { return this._selEnd }
    set selectionEnd(v) { this._selEnd = Math.max(0, Math.min(this._val.length, Number(v) || 0)) }
    setSelectionRange(a, b) { this._selStart = Math.max(0, Math.min(this._val.length, Number(a) || 0)); this._selEnd = Math.max(0, Math.min(this._val.length, Number(b == null ? a : b) || 0)) }
    get clientHeight() { return 100 } get scrollHeight() { return 100 } get scrollTop() { return 0 }
    get offsetWidth() { return 100 } get offsetHeight() { return 20 }
    append(...n) { for (const x of n) { if (x == null || x === false) continue; if (typeof x === 'string') { this.children.push(x); continue } x.parent = this; this.children.push(x) } return this }
    appendChild(n) { this.append(n); return n }
    prepend(...n) { this.children.unshift(...n); return this }
    replaceChildren(...n) { this.children = []; this._text = ''; this._html = ''; return this.append(...n) }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this) }
    replaceWith(n) { const p = this.parent; if (!p) return; p.children = p.children.map((c) => (c === this ? n : c)); if (n) n.parent = p }
    contains(o) { if (o === this) return true; return this.children.some((c) => typeof c !== 'string' && c.contains && c.contains(o)) }
    setAttribute(k, v) { this.attrs[k] = String(v) }
    getAttribute(k) { return this.attrs[k] == null ? null : this.attrs[k] }
    removeAttribute(k) { delete this.attrs[k] }
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f) }
    removeEventListener() {}
    dispatchEvent(ev) {
      ev = ev || {}; if (!ev.target) ev.target = this; if (!ev.preventDefault) ev.preventDefault = () => { ev.defaultPrevented = true }
      const fs = [...((this.listeners[ev.type] || []).slice())]
      if (typeof this['on' + ev.type] === 'function') fs.push(this['on' + ev.type])
      for (const f of fs) f.call(this, ev)
      return !ev.defaultPrevented
    }
    focus() { this.focused = true; doc.activeElement = this } select() {} scrollIntoView() {}
    cloneNode() { const e = new El(this.tagName); e._cls = new Set(this._cls); e._text = this._text; e.attrs = { ...this.attrs }; return e }
    showModal() { this.open = true } close() { this.open = false; (this.listeners.close || []).forEach((f) => f()) }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null }
    querySelectorAll(sel) { const out = []; const walk = (n) => { for (const c of n.children) { if (typeof c === 'string') continue; if (matchSel(c, sel)) out.push(c); walk(c) } }; walk(this); return out }
    getBoundingClientRect() { return { top: 0, left: 0, right: 100, bottom: 20, width: 100, height: 20 } }
    requestSubmit() { if (typeof this.onsubmit === 'function') return this.onsubmit({ type: 'submit', target: this, preventDefault() {} }) }
  }
  const doc = {
    createElement: (t) => new El(t),
    createTextNode: (t) => ({ textContent: String(t) }),
    getElementById: (id) => { for (let i = REG.length - 1; i >= 0; i--) if (REG[i].id === id) return REG[i]; return null },
    querySelector: (s) => REG.find((e) => matchSel(e, s)) || null,
    querySelectorAll: (s) => REG.filter((e) => matchSel(e, s)),
    head: new El('head'), body: new El('body'), documentElement: new El('html'),
    hidden: false, title: '', activeElement: null, addEventListener() {},
  }
  for (const id of ids) { const e = new El('div'); e.id = id }
  return doc
}

const PEOPLE = [
  { id: 'p1', name: '금콩', machine: 'pickle', harness: 'pickle', state: 'joined', error: null },
  { id: 'p2', name: '태콩', machine: 'pickle', harness: 'pickle', state: 'joined', error: null },
  { id: 'p3', name: '귤콩', machine: 'pickle', harness: 'pickle', state: 'joined', error: null },
  { id: 'p4', name: '병석 - Dot 브라우저', machine: 'dotbrowser', harness: 'dots', state: 'joined', error: null },
]

function boot(people = PEOPLE) {
  const state = { tells: [] }
  const room = { id: 'd60adc3d', kind: 'chat', topic: '피클방', title: '피클방', status: 'talking', createdAt: Date.now(), turn: null, typing: [], messages: [], people }
  const row = { id: 'd60adc3d', topic: '피클방', title: '피클방', archived: false, pin: false, plugins: false, lastAt: Date.now(), unread: 0, status: 'talking', createdAt: Date.now(), count: people.filter((p) => p.state !== 'left').length, hs: ['pickle'] }
  const base = {
    'rooms': () => ({ desk: false, profiles: {}, rooms: [row] }),
    'rooms/d60adc3d': () => room,
    'rooms/d60adc3d/tell': (b) => { state.tells.push(b && b.text); return { ok: true } },
    'setup/star': () => ({}),
  }
  const calls = []
  const fetchStub = async (url, opt = {}) => {
    const u = String(url)
    if (u.includes('/assets/')) return { ok: false, status: 404, json: async () => ({}), text: async () => '' }
    const p = u.replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\//, '')
    const body = opt.body ? JSON.parse(opt.body) : undefined
    calls.push({ path: p, method: opt.method || 'GET', body })
    const fn = base[p]
    const j = fn ? fn(body) : {}
    return { ok: true, status: 200, json: async () => j }
  }
  const store = new Map()
  const ids = [...HTML.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])
  const document = makeDom(ids)
  class Event { constructor(t) { this.type = t } }
  const sandbox = {
    document, fetch: fetchStub, console,
    location: { search: '', hash: '', href: 'http://127.0.0.1:48610/', protocol: 'http:', hostname: '127.0.0.1', pathname: '/' },
    navigator: { language: 'ko' }, history: { replaceState() {} },
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    addEventListener() {}, alert() {}, confirm: () => true,
    setTimeout: (fn, ms) => { if (!ms) queueMicrotask(() => { try { fn() } catch {} }); return 0 }, clearTimeout() {},
    setInterval: () => 0, clearInterval() {}, innerWidth: 1280, innerHeight: 800,
    URL, URLSearchParams, crypto: globalThis.crypto, btoa, atob, Event,
    window: { addEventListener() {} },
  }
  sandbox.globalThis = sandbox
  const ctx = vm.createContext(sandbox)
  vm.runInContext(SRC, ctx, { filename: 'ui-chat.html' })
  const run = (code) => vm.runInContext(code, ctx)
  const el = (id) => document.getElementById(id)
  return { ctx, run, el, document, state, calls }
}

async function openRoom(app) {
  await settle()
  app.run("pick('d60adc3d')")
  await settle()
  assert.equal(app.run('cur'), 'd60adc3d')
  assert.ok(app.run('R') && app.run('R.kind') === 'chat')
}
function typeText(app, value, caret) {
  const t = app.el('text')
  t.value = value
  const p = caret == null ? value.length : caret
  t.setSelectionRange(p, p)
  t.dispatchEvent({ type: 'input' })
}
function pressKey(app, key, extra = {}) {
  const ev = { type: 'keydown', key, shiftKey: false, isComposing: false, ...extra }
  app.el('text').dispatchEvent(ev)
  return ev
}
function menu(app) {
  const m = app.el('mn')
  return { hidden: m.hidden, raw: m, items: m.children.map((b, k) => ({ k, el: b, name: b.children[1] ? b.children[1].textContent : '', note: b.children[2] ? b.children[2].textContent : '', on: b._cls.has('on') })) }
}
const names = (app) => menu(app).items.map((x) => x.name)

test('@를 치면 참가자 + 전체·피클·all·모두 + 태경이 중복 없이 뜬다', async () => {
  const app = boot(); await openRoom(app)
  typeText(app, '@')
  const m = menu(app)
  assert.equal(m.hidden, false)
  assert.deepEqual(names(app), ['금콩', '태콩', '귤콩', '병석', '전체', '피클', 'all', '모두', '태경'])
  assert.equal(new Set(names(app)).size, names(app).length, '이름은 겹치지 않는다')
  // 문장 첫머리·띄어쓰기 뒤에서 뜨고, 낱말 가운데 @에서는 안 뜬다
  typeText(app, '안녕 @'); assert.equal(menu(app).hidden, false)
  typeText(app, 'abc@'); assert.equal(menu(app).hidden, true)
})

test('치는 대로 걸러진다 — 한글 조합 중간(ㅌ→태)과 부분 일치', async () => {
  const app = boot(); await openRoom(app)
  typeText(app, '@ㅌ'); assert.deepEqual(names(app), ['태콩', '태경'])
  typeText(app, '@ㄱ'); assert.deepEqual(names(app), ['금콩', '귤콩', '태경'])   // 초성 검색(태경의 경도 ㄱ)
  typeText(app, '@ㅍ'); assert.deepEqual(names(app), ['피클'])
  typeText(app, '@태'); assert.deepEqual(names(app), ['태콩', '태경'])
  typeText(app, '@태경'); assert.deepEqual(names(app), ['태경'])
  typeText(app, '@피'); assert.deepEqual(names(app), ['피클'])
  typeText(app, '@전'); assert.deepEqual(names(app), ['전체'])
  typeText(app, '@모'); assert.deepEqual(names(app), ['모두'])
  typeText(app, '@a'); assert.deepEqual(names(app), ['all'])
  typeText(app, '@콩'); assert.deepEqual(names(app), ['금콩', '태콩', '귤콩'])
  // 한글 조합이 끝난 뒤에도(compositionend) 목록이 맞게 남는다
  app.el('text').dispatchEvent({ type: 'compositionend' }); assert.deepEqual(names(app), ['금콩', '태콩', '귤콩'])
})

test('Enter는 보내지 않고 고른 이름을 @이름 + 띄어쓰기 한 칸으로 넣는다', async () => {
  const app = boot(); await openRoom(app)
  typeText(app, '@태')
  pressKey(app, 'ArrowDown')
  assert.equal(menu(app).items[1].on, true, '↓로 태경이 골라진다')
  pressKey(app, 'Enter')
  const t = app.el('text')
  assert.equal(t.value, '@태경 ')
  assert.equal(t.selectionStart, '@태경 '.length, '커서는 띄어쓰기 바로 뒤')
  assert.equal(t.selectionEnd, '@태경 '.length)
  assert.equal(menu(app).hidden, true, '고른 뒤 목록은 닫힌다')
  assert.equal(app.state.tells.length, 0, '고르는 Enter로 글을 보내지 않는다')
  assert.equal(t.focused, true, '입력칸에 초점이 남는다')
  // 목록이 닫힌 뒤의 Enter는 평소처럼 보낸다
  pressKey(app, 'Enter'); await settle()
  assert.deepEqual(app.state.tells, ['@태경'])
})

test('Tab로 고르고, ↑↓는 돌고, Escape는 닫는다(보내지 않음)', async () => {
  const app = boot(); await openRoom(app)
  typeText(app, '안녕 @금')
  pressKey(app, 'Tab')
  const t = app.el('text')
  assert.equal(t.value, '안녕 @금콩 ')
  assert.equal(t.selectionStart, t.value.length)
  assert.equal(app.state.tells.length, 0)
  // Escape
  typeText(app, '@')
  assert.equal(menu(app).hidden, false)
  pressKey(app, 'Escape')
  assert.equal(menu(app).hidden, true)
  assert.equal(app.el('text').value, '@')
  // 위/아래 순환
  typeText(app, '@')
  pressKey(app, 'ArrowUp')
  assert.equal(menu(app).items[8].on, true, '맨 위에서 ↑는 맨 아래(태경)로 돈다')
  pressKey(app, 'ArrowDown')
  assert.equal(menu(app).items[0].on, true)
})

test('이미 띄어쓰기를 붙인 이름 뒤에 공백이 있어도 공백은 한 칸만, 커서는 그 뒤', async () => {
  const app = boot(); await openRoom(app)
  typeText(app, '@금 봐', 2)   // 커서가 @금 바로 뒤
  assert.deepEqual(names(app), ['금콩'])
  pressKey(app, 'Enter')
  const t = app.el('text')
  assert.equal(t.value, '@금콩 봐')
  assert.equal(t.selectionStart, '@금콩 '.length, '커서는 「@금콩 」 바로 뒤, 봐 앞')
  // 문장 중간에서도
  typeText(app, '앞 @태 뒤', 4)
  pressKey(app, 'ArrowDown'); pressKey(app, 'Enter')
  assert.equal(t.value, '앞 @태경 뒤')
  assert.equal(t.selectionStart, '앞 @태경 '.length)
})

test('마우스·터치 탭(pointerdown/mousedown)으로도 고르고 두 번 들어 가지 않는다', async () => {
  const app = boot(); await openRoom(app)
  typeText(app, '@')
  const target = menu(app).items.find((x) => x.name === '피클').el
  const pd = { type: 'pointerdown' }; target.dispatchEvent(pd)
  assert.equal(pd.defaultPrevented, true, '초점을 뺏지 않는다')
  assert.equal(app.el('text').value, '@피클 ')
  target.dispatchEvent({ type: 'mousedown' })   // 같은 단추의 이어지는 mousedown — 또 넣지 않는다
  assert.equal(app.el('text').value, '@피클 ')

  typeText(app, '@전')
  const t2 = menu(app).items[0].el
  t2.dispatchEvent({ type: 'mousedown' })
  assert.equal(app.el('text').value, '@전체 ')

  // 손가락 탭: pointerdown으로 스크롤을 막지 않고, 뗄 때(pointerup) 고른다
  typeText(app, '@')
  let touch = menu(app).items.find((x) => x.name === '금콩').el
  const td = { type: 'pointerdown', pointerType: 'touch' }
  assert.equal(touch.dispatchEvent(td), true, 'pointerdown의 기본 동작을 막지 않는다(스크롤 가능)')
  assert.equal(app.el('text').value, '@', '뗄 때까지는 넣지 않는다')
  touch.dispatchEvent({ type: 'pointerup', pointerType: 'touch' })
  assert.equal(app.el('text').value, '@금콩 ')

  // 스크롤이 시작되면(pointercancel) 고르지 않고 목록이 남는다
  typeText(app, '@')
  touch = menu(app).items.find((x) => x.name === '태콩').el
  touch.dispatchEvent({ type: 'pointerdown', pointerType: 'touch' })
  touch.dispatchEvent({ type: 'pointercancel' })
  assert.equal(app.el('text').value, '@')
  assert.equal(menu(app).hidden, false)
})

test('이미 부른 이름은 목록에서 빠지고, 전체를 부른 뒤에도 다른 이름은 남는다', async () => {
  const app = boot(); await openRoom(app)
  typeText(app, '@태콩 @')
  let n = names(app)
  assert.ok(!n.includes('태콩'), '이미 부른 태콩은 빠진다')
  assert.ok(n.includes('태경') && n.includes('금콩') && n.includes('전체'))
  typeText(app, '@전체 @')
  n = names(app)
  assert.ok(!n.includes('전체'), '이미 부른 전체는 빠진다')
  assert.ok(n.includes('금콩') && n.includes('모두') && n.includes('태경'), '목록 전체가 비지 않는다')
})

test('참가자와 같은 이름의 공통 항목은 겹쳐 넣지 않는다', async () => {
  const people = [...PEOPLE, { id: 'p5', name: '태경', machine: 'local', harness: 'claude', state: 'joined' }, { id: 'p6', name: '금콩 - 둘째', machine: 'local', harness: 'claude', state: 'joined' }]
  const app = boot(people); await openRoom(app)
  typeText(app, '@태')
  assert.deepEqual(names(app), ['태콩', '태경'])
  typeText(app, '@')
  const all = names(app)
  assert.equal(all.filter((x) => x === '태경').length, 1, '태경은 참가자로 한 번만')
  assert.equal(all.filter((x) => x === '금콩').length, 1, '같은 짧은 이름(금콩)은 한 번만')
})

test('이름에 HTML이 들어 있어도 글자로만 그려지고 값도 그대로 들어간다', async () => {
  const evil = '<img/src=x/onerror=alert(1)>'
  const app = boot([{ id: 'e1', name: evil + ' - 위험', machine: 'local', harness: 'claude', state: 'joined' }])
  await openRoom(app)
  typeText(app, '@<')
  const m = menu(app)
  assert.equal(m.hidden, false)
  const item = m.items[0]
  assert.equal(item.name, evil)
  assert.equal(item.el.children[1].innerHTML, '', '이름을 innerHTML로 넣지 않는다(textContent)')
  const walk = (e, out = []) => { out.push(e); for (const c of e.children || []) if (typeof c !== 'string') walk(c, out); return out }
  assert.ok(walk(m.raw).every((e) => !String(e.innerHTML || '').includes('onerror')), '목록 안에 onerror HTML이 없다')
  pressKey(app, 'Enter')
  assert.equal(app.el('text').value, '@' + evil + ' ')
  assert.equal(app.state.tells.length, 0)
})
