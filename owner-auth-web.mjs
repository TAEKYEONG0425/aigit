// 방 주인 로그인 화면·QR 승인·인증 API(12-09). server.mjs가 부른다.
//  - GET  /login                로그인 화면(비밀번호 + QR). 이미 방 주인이면 화면으로 보낸다
//  - POST /login                비밀번호 확인 → 세션 쿠키(ag_owner_s) → 화면으로
//  - GET  /login/approve        QR 승인 화면(로그인된 기기면 「승인」 단추, 아니면 비밀번호 확인)
//  - POST /login/approve        승인/거절
//  - POST /api/auth/qr          QR 챌린지 만들기(로그인 전에도 부를 수 있다)
//  - GET  /api/auth/qr          승인됐는지 확인 → 승인됐으면 세션 쿠키를 준다(1회용)
//  - GET  /api/auth/status      설정 화면: 비밀번호를 정했는지·로그인된 기기 수(방 주인만)
//  - POST /api/auth/web-session 앱 내장 WebView용 세션 쿠키 값(방 주인 열쇠 헤더·쿠키로만) — 새 세션 하나
//  - POST /api/auth/password    비밀번호 정하기·바꾸기(방 주인만)
//  - POST /api/auth/logout      이 기기/모든 기기 로그아웃(방 주인만)
import { cookieOf } from './owner-login.mjs'

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const kst = (t) => { const d = new Date(t + 9 * 3600e3), z = (x) => String(x).padStart(2, '0'); return `${d.getUTCFullYear()}-${z(d.getUTCMonth() + 1)}-${z(d.getUTCDate())} ${z(d.getUTCHours())}:${z(d.getUTCMinutes())}` }
const tries = new Map()   // IP별 비밀번호 대입 횟수(10분에 10번까지). 메모리에만 둔다
const made = new Map()    // IP별 QR 만든 횟수(1분에 10번까지)
const THROTTLE_MS = 10 * 60e3, THROTTLE_N = 10
const ipOf = (q) => String(String(q.headers['x-forwarded-for'] || '').split(',')[0].trim() || q.socket?.remoteAddress || '').slice(0, 60)
const blocked = (ip) => { const x = tries.get(ip); if (!x) return false; if (Date.now() - x.at > THROTTLE_MS) { tries.delete(ip); return false } return x.n >= THROTTLE_N }
const fail = (ip) => { const x = tries.get(ip); if (!x || Date.now() - x.at > THROTTLE_MS) tries.set(ip, { n: 1, at: Date.now() }); else x.n++ }
const clear = (ip) => tries.delete(ip)
const tooManyQr = (ip) => { const x = made.get(ip); if (!x || Date.now() - x.at > 60e3) { made.set(ip, { n: 1, at: Date.now() }); return false } x.n++; return x.n > 10 }

const CSS = `:root{color-scheme:light dark;--bg:#fafafa;--fg:#111;--mut:#666;--line:#e3e3e3;--card:#fff;--acc:#111;--accfg:#fff}
@media(prefers-color-scheme:dark){:root{--bg:#0d0d0d;--fg:#eee;--mut:#999;--line:#262626;--card:#161616;--acc:#eee;--accfg:#111}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.6 -apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Pretendard",sans-serif;word-break:keep-all}
main{max-width:520px;margin:0 auto;padding:28px 18px 48px}h1{font-size:21px;margin:0 0 2px}h2{font-size:15px;margin:26px 0 6px}.mut{color:var(--mut);font-size:13px}
section{border:1px solid var(--line);border-radius:14px;padding:14px 16px;margin:12px 0;background:var(--card)}
label{display:block;font-size:13px;color:var(--mut);margin:10px 0 4px}input{width:100%;font:inherit;color:inherit;background:var(--bg);border:1px solid var(--line);border-radius:10px;padding:10px 12px}
button{font:inherit;font-weight:600;background:var(--acc);color:var(--accfg);border:0;border-radius:999px;padding:9px 18px;margin-top:10px;cursor:pointer}
button.ghost{background:transparent;color:inherit;border:1px solid var(--line)}
.bad{color:#d23}.warn{border:1px solid #d9a;background:rgba(221,34,51,.06);border-radius:12px;padding:10px 12px;font-size:13px;margin:12px 0}
.qr{display:flex;justify-content:center;align-items:center;min-height:190px;padding:8px}.qr svg{width:190px;height:190px;background:#fff;border-radius:8px;padding:4px}
.facts{font-size:13px;color:var(--mut);margin:8px 0}.facts b{color:var(--fg);font-weight:600}
.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}`

const page = (title, body, script = '') => `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title><style>${CSS}</style></head><body><main>${body}</main>${script ? `<script>${script}</script>` : ''}</body></html>`

export function loginPage({ host, origin, err, next = '/', hasPass = true, secure = true }) {
  const notice = !hasPass
    ? `<div class="warn">아직 방 주인 비밀번호를 정하지 않았습니다. 이 대화방이 도는 컴퓨터에서 노르 화면 → 설정 → 「방 주인 로그인」에서 먼저 정해 주세요. 그전에는 비밀번호·QR 로그인을 쓸 수 없습니다(${esc(host)} 안에서 열면 그대로 쓸 수 있습니다).</div>`
    : ''
  const insecure = !secure ? `<div class="warn">지금 주소가 HTTPS가 아닙니다. https:// 주소로 열어야 비밀번호와 로그인 쿠키가 안전하게 오갑니다.</div>` : ''
  const script = hasPass ? `
const box=document.getElementById('qrbox'),btn=document.getElementById('qrnew');
let cur=null,timer=null;
const txt=(t,bad)=>{const s=document.createElement('span');s.className=bad?'bad':'mut';s.textContent=t;return s};
function stop(){if(timer){clearInterval(timer);timer=null}}
async function make(){stop();cur=null;box.replaceChildren(txt('QR 만드는 중…'));btn.hidden=true;
  try{const r=await fetch('/api/auth/qr',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});const j=await r.json();
    if(!r.ok||!j.svg)throw new Error(j.error||'QR을 만들지 못했습니다');
    cur=j;box.innerHTML=j.svg;timer=setInterval(poll,2000);}
  catch(e){box.replaceChildren(txt(e.message,1));btn.hidden=false}}
async function poll(){if(!cur)return;
  try{const r=await fetch('/api/auth/qr?id='+encodeURIComponent(cur.id)+'&s='+encodeURIComponent(cur.secret),{cache:'no-store'});const j=await r.json();
    if(r.ok&&j.ok){stop();location.replace('/');return}
    if(j.state==='expired'||j.state==='used'||j.state==='unknown'){stop();box.replaceChildren(txt('QR이 만료되었습니다. 새 QR을 만들어 주세요.'));btn.hidden=false;cur=null}}
  catch(e){}}
btn.onclick=make;make();` : ''
  return page('NORR 로그인', `
<h1>NORR</h1><div class="mut">${esc(host)} · 노르 대화방</div>
${notice}${insecure}
${err ? `<div class="bad">${esc(err)}</div>` : ''}
${hasPass ? `<section><h2>휴대폰·다른 컴퓨터의 QR로 로그인</h2>
<p class="mut">이미 로그인해 둔 휴대폰이나 PC로 아래 QR을 찍고 「승인」을 누르면 이 컴퓨터가 바로 로그인됩니다. QR은 3분 동안 한 번만 쓸 수 있습니다.</p>
<div class="qr" id="qrbox"><span class="mut">QR 만드는 중…</span></div>
<button class="ghost" id="qrnew" hidden>새 QR 만들기</button></section>` : ''}
<section><h2>비밀번호로 로그인</h2>
<form method="post" action="/login"><input type="hidden" name="next" value="${esc(next)}">
<label for="pass">방 주인 비밀번호</label><input id="pass" name="pass" type="password" autocomplete="current-password" required>
<button type="submit">로그인</button></form>
<p class="mut" style="margin-top:12px">방 주인 열쇠(48자)를 알고 있으면 비밀번호 자리에 그대로 넣어도 됩니다. Tailscale·SSH로 이 컴퓨터에 직접 붙었을 때는 지금처럼 열쇠 링크(?k=)를 쓰면 됩니다.</p></section>
<p class="mut">이 화면은 이 컴퓨터의 노르(NORR) 대화방입니다. 방 주인이 아닌 사람은 들어올 수 없습니다.</p>`, script)
}

export function approvePage({ id, secret, host, info, needPass, err, action = '/login/approve' }) {
  const facts = info ? `<div class="facts">요청한 기기: <b>${esc(String(info.ua || '').slice(0, 90) || '알 수 없음')}</b><br>주소: <b>${esc(info.ip || '알 수 없음')}</b><br>시각: <b>${esc(kst(info.at || Date.now()))}</b></div>` : ''
  const pass = needPass ? `<label for="pass">방 주인 비밀번호</label><input id="pass" name="pass" type="password" autocomplete="current-password" required>` : ''
  return page('NORR 로그인 승인', `
<h1>로그인 승인</h1><div class="mut">${esc(host)} · 노르 대화방</div>
${err ? `<div class="bad">${esc(err)}</div>` : ''}
<section><h2>다른 컴퓨터가 로그인하려 합니다</h2>
<p class="mut">아래 기기가 방 주인으로 들어오려고 합니다. 방 주인이 맞을 때만 승인해 주세요.</p>
${facts}
<form method="post" action="${esc(action)}">
<input type="hidden" name="id" value="${esc(id)}"><input type="hidden" name="s" value="${esc(secret)}">
${pass}
<div class="row"><button type="submit" name="act" value="yes">승인</button><button class="ghost" type="submit" name="act" value="no">승인하지 않음</button></div>
</form></section>`, '')
}

export function donePage({ ok, host, msg }) {
  return page('NORR 로그인', `<h1>${ok ? '승인했습니다' : '승인하지 않았습니다'}</h1><div class="mut">${esc(host)} · 노르 대화방</div>
<section><p>${esc(msg)}</p></section>`)
}

export async function authRoutes({ q, s, u, seg, OA, isOwner, session, origin, host, secure, ownerName }) {
  const isLogin = seg[0] === 'login', isApi = seg[0] === 'api' && seg[1] === 'auth'
  if (!isLogin && !isApi) return false
  const json = (c, j, h = {}) => { s.writeHead(c, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...h }); s.end(JSON.stringify(j)) }
  const html = (c, t, h = {}) => { s.writeHead(c, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'", 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', ...h }); s.end(t) }
  const go = (to, h = {}) => { s.writeHead(303, { location: to, 'cache-control': 'no-store', ...h }); s.end() }
  const readRaw = async (limit) => { const bs = []; let n = 0; for await (const d of q) { n += d.length; if (n > limit) throw Object.assign(new Error('글이 너무 깁니다'), { c: 413 }); bs.push(d) } return Buffer.concat(bs).toString('utf8') }
  const readForm = async () => Object.fromEntries(new URLSearchParams(await readRaw(20000)))
  const readJson = async () => { const t = await readRaw(40000); try { return JSON.parse(t || '{}') } catch { throw Object.assign(new Error('잘못된 요청'), { c: 400 }) } }
  const ip = ipOf(q), ua = String(q.headers['user-agent'] || '')
  const safeNext = (n) => { const t = String(n || '/'); return /^\/(?!\/)[^\s\\]*$/.test(t) ? t : '/' }
  const pageArgs = { host: host || 'NORR', origin, secure, ownerName }

  // ── 화면 ────────────────────────────────────────────────
  if (q.method === 'GET' && seg[0] === 'login' && !seg[1]) {
    if (isOwner) return go('/')
    const st = OA.status()
    return html(200, loginPage({ ...pageArgs, hasPass: st.hasPass, next: safeNext(u.searchParams.get('next')) }))
  }
  if (q.method === 'POST' && seg[0] === 'login' && !seg[1]) {
    const f = await readForm(), next = safeNext(f.next)
    if (blocked(ip)) return html(429, loginPage({ ...pageArgs, hasPass: OA.status().hasPass, next, err: '비밀번호를 여러 번 틀렸습니다. 10분 뒤에 다시 해 주세요.' }))
    let ok = false
    try { ok = await OA.checkSecret(f.pass) } catch { ok = false }
    if (!ok) { fail(ip); await new Promise((k) => setTimeout(k, 700)); return html(401, loginPage({ ...pageArgs, hasPass: OA.status().hasPass, next, err: '비밀번호가 맞지 않습니다.' })) }
    clear(ip)
    return go(next, { 'set-cookie': OA.cookieSet(OA.login(ua)) })
  }
  if (seg[0] === 'login' && seg[1] === 'approve') {
    if (q.method === 'GET') {
      const id = String(u.searchParams.get('id') || ''), secret = String(u.searchParams.get('s') || '')
      const info = OA.inspect(id, secret)
      if (info.state === 'approved') return html(200, donePage({ ok: true, host, msg: '이미 승인했습니다. 그 컴퓨터가 곧 로그인됩니다. 이 창은 닫아도 됩니다.' }))
      if (info.state !== 'pending') return html(410, donePage({ ok: false, host, msg: 'QR이 만료되었거나 이미 사용되었습니다. 그 컴퓨터에서 새 QR을 만들어 다시 찍어 주세요.' }))
      return html(200, approvePage({ id, secret, host, info, needPass: !isOwner }))
    }
    if (q.method === 'POST') {
      const f = await readForm(), id = String(f.id || ''), secret = String(f.s || '')
      const deny = String(f.act || '') === 'no'
      const info = OA.inspect(id, secret)
      if (info.state !== 'pending') return html(410, donePage({ ok: false, host, msg: 'QR이 만료되었거나 이미 사용되었습니다. 그 컴퓨터에서 새 QR을 만들어 다시 찍어 주세요.' }))
      if (deny) { OA.cancel(id, secret); return html(200, donePage({ ok: false, host, msg: '승인하지 않았습니다. 그 컴퓨터는 로그인되지 않습니다.' })) }
      let token = null
      if (!isOwner) {
        if (blocked(ip)) return html(429, approvePage({ id, secret, host, info, needPass: true, err: '비밀번호를 여러 번 틀렸습니다. 10분 뒤에 다시 시도해 주세요.' }))
        let ok = false
        try { ok = await OA.checkSecret(f.pass) } catch { ok = false }
        if (!ok) { fail(ip); await new Promise((k) => setTimeout(k, 700)); return html(401, approvePage({ id, secret, host, info, needPass: true, err: '비밀번호가 맞지 않습니다.' })) }
        clear(ip); token = OA.login(ua)   // 승인한 기기도 함께 로그인시킨다(다음부터 QR 승인만 누르면 되게)
      }
      if (!OA.approve(id, secret)) return html(410, donePage({ ok: false, host, msg: 'QR이 만료되었습니다. 그 컴퓨터에서 새 QR을 만들어 다시 찍어 주세요.' }))
      return html(200, donePage({ ok: true, host, msg: '승인했습니다. 그 컴퓨터가 곧 로그인됩니다. 이 창은 닫아도 됩니다.' }), token ? { 'set-cookie': OA.cookieSet(token) } : {})
    }
  }

  // ── API ────────────────────────────────────────────────
  if (!isApi) return html(404, donePage({ ok: false, host, msg: '없는 주소입니다.' }))
  const segs = seg.slice(2)   // auth 뒤
  if (q.method === 'POST' && segs[0] === 'qr' && !segs[1]) {
    if (!OA.status().hasPass) return json(409, { error: '방 주인 비밀번호를 먼저 정해 주세요' })
    if (blocked(ip) || tooManyQr(ip)) return json(429, { error: '잠시 뒤에 다시 시도해 주세요' })
    try { const c = OA.newQr({ origin, ua, ip }); return json(200, { id: c.id, secret: c.secret, url: c.url, svg: c.svg, ttl: c.ttl }) }
    catch (e) { return json(400, { error: e.message }) }
  }
  if (q.method === 'GET' && segs[0] === 'qr' && !segs[1]) {
    const id = String(u.searchParams.get('id') || ''), secret = String(u.searchParams.get('s') || '')
    const r = OA.take(id, secret)
    if (r.token) return json(200, { ok: true }, { 'set-cookie': OA.cookieSet(r.token) })
    return json(200, { ok: false, state: r.state })
  }
  if (!isOwner) return json(401, { error: '권한 없음' })
  // 앱 내장 WebView(금콩 앱)가 자기 WebView 쿠키에 넣을 세션 하나를 받는다(12-22).
  // 주소(?k=)에 방 주인 열쇠를 싣지 않게 — 이미 방 주인으로 인증한 요청(열쇠 헤더/세션 쿠키)에만 준다.
  if (q.method === 'POST' && segs[0] === 'web-session' && !segs[1]) {
    const b = await readJson().catch(() => ({}))
    const s = OA.appSession(b && b.client)
    return json(200, { ok: true, name: 'ag_owner_s', token: s.token, maxAge: s.maxAge, expiresAt: s.expiresAt })
  }
  if (q.method === 'GET' && segs[0] === 'status' && !segs[1]) {
    const st = OA.status()
    return json(200, { hasPass: st.hasPass, sessions: st.sessions, updatedAt: st.updatedAt, via: session ? 'cookie' : 'key', host: host || null })
  }
  if (q.method === 'POST' && segs[0] === 'password' && !segs[1]) {
    const b = await readJson()
    try { OA.setPass(b.pass); return json(200, { ok: true, hasPass: true }) }
    catch (e) { return json(e.c || 400, { error: e.message }) }
  }
  if (q.method === 'POST' && segs[0] === 'logout' && !segs[1]) {
    const b = await readJson().catch(() => ({}))
    if (b.all) OA.logoutAll(); else OA.logout(cookieOf(q.headers.cookie))
    return json(200, { ok: true }, { 'set-cookie': OA.cookieClear() })
  }
  return json(404, { error: '없는 주소' })
}
