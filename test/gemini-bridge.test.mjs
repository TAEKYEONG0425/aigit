// 제미나이 API 다리 시험: 키 0600 저장·화면 미노출, Gemini REST(가짜 서버) 응답·오류, 혼자 있는 방/멘션 규칙, 서버·설정 연동, 방 왕복
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { spawn } from 'node:child_process'
import {
  saveKey, readKey, clearKey, maskKey, keyShape, readModel, saveModel,
  listModels, verifyKey, generate, geminiError, shouldReply, nextChain, mentioned, HOPS, DEFAULT_MODEL,
} from '../gemini-bridge.mjs'

const D = path.resolve(import.meta.dirname, '..')
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aigit-gemini-'))
const sleep = (ms) => new Promise((k) => setTimeout(k, ms))
const KEY = 'AIzaSyTESTkey_0123456789abcdefghij'   // 시험용 가짜 키(실제 키 아님)

test('API 키는 0600 파일에만 저장하고 화면·로그에는 끝 4자만 보여 준다', () => {
  const H = tmp()
  assert.equal(readKey(H), null)
  const hint = saveKey(KEY, H)
  const f = path.join(H, 'gemini-api-key')
  assert.equal(fs.readFileSync(f, 'utf8'), KEY)
  if (process.platform !== 'win32') assert.equal(fs.statSync(f).mode & 0o777, 0o600, '키 파일은 0600이어야 함')
  assert.equal(hint, '…' + KEY.slice(-4))
  assert.ok(!hint.includes(KEY.slice(0, 12)), '가린 값에 키 앞부분이 남으면 안 됨')
  assert.equal(maskKey(KEY), hint)
  assert.equal(readKey(H), KEY)
  assert.throws(() => saveKey('short', H), /형식/)
  assert.throws(() => saveKey('AIza with space 0123456789abcdef', H), /형식/)
  assert.equal(keyShape(KEY), KEY)
  assert.equal(keyShape(''), null)
  clearKey(H)
  assert.equal(readKey(H), null)
  assert.equal(clearKey(H), false)
})

test('모델 이름은 gemini.json에 두고, 없거나 이상하면 기본 모델', () => {
  const H = tmp()
  assert.equal(readModel(H), DEFAULT_MODEL)
  assert.equal(saveModel('gemini-2.5-pro', H), 'gemini-2.5-pro')
  assert.equal(readModel(H), 'gemini-2.5-pro')
  assert.equal(fs.statSync(path.join(H, 'gemini.json')).mode & 0o777, 0o600)
  assert.throws(() => saveModel('모델 이름!!', H), /모델 이름/)
  fs.writeFileSync(path.join(H, 'gemini.json'), '{broken')
  assert.equal(readModel(H), DEFAULT_MODEL)
})

// 가짜 Gemini: 주소·머리글·본문을 기록하고 정해진 답을 준다
function fakeGemini({ status = 200, body = null } = {}) {
  const seen = []
  const srv = http.createServer(async (q, s) => {
    let raw = ''; for await (const d of q) raw += d
    const j = { method: q.method, url: q.url, key: q.headers['x-goog-api-key'] || null, body: raw ? JSON.parse(raw) : null }
    seen.push(j)
    s.setHeader('content-type', 'application/json')
    if (j.key !== KEY) { s.statusCode = 400; return s.end(JSON.stringify({ error: { code: 400, message: 'API key not valid. Please pass a valid API key.' } })) }   // 가짜 서버도 키를 본다(엉뚱한 키는 거절)
    if (status !== 200) { s.statusCode = status; return s.end(JSON.stringify(body || { error: { code: status, message: 'API key not valid. Please pass a valid API key.' } })) }
    if (q.method === 'GET' && q.url.startsWith('/v1beta/models')) return s.end(JSON.stringify({ models: [
      { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent', 'countTokens'] },
      { name: 'models/embedding-001', supportedGenerationMethods: ['embedContent'] },
    ] }))
    s.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: '제미나이 답: 안녕하세요, Gemini입니다.' }] }, finishReason: 'STOP' }] }))
  })
  return { srv, seen }
}

test('models 조회로 키를 확인한다(키는 주소가 아니라 x-goog-api-key 머리글)', async () => {
  const { srv, seen } = fakeGemini()
  await new Promise((k) => srv.listen(0, '127.0.0.1', k))
  process.env.GEMINI_API = `http://127.0.0.1:${srv.address().port}/v1beta`
  try {
    const models = await verifyKey(KEY)
    assert.deepEqual(models, ['gemini-2.5-flash'])   // generateContent가 되는 모델만
    assert.equal(seen[0].key, KEY)
    assert.ok(!seen[0].url.includes(KEY), '키가 주소에 남으면 안 됨(기록에 노출)')
  } finally { await new Promise((k) => srv.close(k)); delete process.env.GEMINI_API }
})

test('잘못된 키·한도 초과는 한국어로 알리고 키를 문장에 넣지 않는다', async () => {
  for (const [status, re] of [[400, /유효하지 않습니다/], [403, /권한/], [429, /한도/], [500, /일시적/]]) {
    const { srv } = fakeGemini({ status })
    await new Promise((k) => srv.listen(0, '127.0.0.1', k))
    process.env.GEMINI_API = `http://127.0.0.1:${srv.address().port}/v1beta`
    try {
      await assert.rejects(() => listModels(KEY), (e) => {
        assert.match(e.message, re)
        assert.ok(!e.message.includes(KEY), '오류 문장에 키 원문이 있으면 안 됨')
        return true
      })
    } finally { await new Promise((k) => srv.close(k)) }
  }
  delete process.env.GEMINI_API
  assert.match(geminiError(400, { error: { message: 'API key not valid' } }), /유효하지 않습니다/)
})

test('Gemini 응답을 방에 올릴 글로 만든다(빈 답·차단은 오류로)', async () => {
  const { srv, seen } = fakeGemini()
  await new Promise((k) => srv.listen(0, '127.0.0.1', k))
  process.env.GEMINI_API = `http://127.0.0.1:${srv.address().port}/v1beta`
  try {
    const text = await generate({ key: KEY, model: 'gemini-2.5-flash', prompt: '안녕' })
    assert.equal(text, '제미나이 답: 안녕하세요, Gemini입니다.')
    assert.equal(seen[0].body.contents[0].parts[0].text, '안녕')
    assert.ok(!seen[0].url.includes(KEY))

    const blocked = { promptFeedback: { blockReason: 'SAFETY' } }
    const srv2 = http.createServer((q, s) => { s.setHeader('content-type', 'application/json'); s.end(JSON.stringify(blocked)) })
    await new Promise((k) => srv2.listen(0, '127.0.0.1', k))
    process.env.GEMINI_API = `http://127.0.0.1:${srv2.address().port}/v1beta`
    await assert.rejects(() => generate({ key: KEY, prompt: 'x' }), /SAFETY/)
    await new Promise((k) => srv2.close(k))
  } finally { await new Promise((k) => srv.close(k)); delete process.env.GEMINI_API }
})

test('@부르기: 짧은 이름 뒤 조사·문장부호만, @all은 모두', () => {
  assert.equal(mentioned('@Gemini 이거 봐', 'Gemini - gemini-2.5-flash'), true)
  assert.equal(mentioned('@Gemini야 알려 줘', 'Gemini - gemini-2.5-flash'), true)
  assert.equal(mentioned('(@Gemini)', 'Gemini - gemini-2.5-flash'), true)
  assert.equal(mentioned('@GeminiX 는 달라', 'Gemini - gemini-2.5-flash'), false)
  assert.equal(mentioned('@geminipro', 'Gemini - gemini-2.5-flash'), false)
  assert.equal(mentioned('@모두 확인해 줘', 'Gemini - gemini-2.5-flash'), true)
  assert.equal(mentioned('@all', 'Gemini - gemini-2.5-flash'), true)
  assert.equal(mentioned('@금콩 봐', 'Gemini - gemini-2.5-flash'), false)
})

test('혼자 있는 방은 방 주인 글마다, 여럿 있는 방은 방 주인 글·나를 부른 글에만 답한다', () => {
  const owner = { from: 'owner', text: '안녕' }
  const other = { from: '금콩', text: '내가 먼저 답할게' }
  const call = { from: '금콩', text: '@Gemini 너도 봐' }
  assert.equal(shouldReply({ msgs: [owner], solo: true }), true)
  assert.equal(shouldReply({ msgs: [owner, other], solo: true }), false, '혼자 있는 방에서 끼어든 다른 글에는 답하지 않음')
  assert.equal(shouldReply({ msgs: [owner], solo: false }), true)
  assert.equal(shouldReply({ msgs: [owner, other], solo: false }), false)
  assert.equal(shouldReply({ msgs: [owner, other, call], solo: false }), true)
  assert.equal(shouldReply({ msgs: [], solo: true }), false)
  assert.equal(shouldReply({ msgs: [owner], solo: false, chain: HOPS }), false, '한 번의 방 주인 글에 HOPS번까지만')
  assert.equal(nextChain(owner, 5), 0)
  assert.equal(nextChain(other, 2), 3)
})

test('설정·서버 연동: 키는 /api/setup에 원문으로 나오지 않고, 방에서 Gemini가 답한다', { timeout: 90000 }, async () => {
  const H = tmp(), PORT = 48971
  const { srv: fake, seen } = fakeGemini()
  await new Promise((k) => fake.listen(0, '127.0.0.1', k))
  const env = { ...process.env, AGENTTALK_HOME: H, AGENTTALK_PORT: String(PORT), AGENTTALK_NO_OFFICE: '1', AGENTTALK_NO_AUTOUPDATE: '1', AGENTTALK_NO_AUTOSTART: '1', AGENTTALK_LOCAL_PEERS: 'python', GEMINI_API: `http://127.0.0.1:${fake.address().port}/v1beta`, GEMINI_REPLY_MS: '15000' }
  const srv = spawn(process.execPath, [path.join(D, 'server.mjs')], { env, stdio: 'ignore' })
  let bridge = null
  try {
    for (let i = 0; i < 60; i++) { try { await fetch(`http://127.0.0.1:${PORT}/api/hello`); break } catch { await sleep(100) } }
    const tok = fs.readFileSync(path.join(H, 'owner.token'), 'utf8').trim()
    const call = async (p, body, method) => {
      const r = await fetch(`http://127.0.0.1:${PORT}/api/${p}`, { method: method || (body ? 'POST' : 'GET'), headers: { 'x-agenttalk': tok, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
      return { status: r.status, j: await r.json().catch(() => ({})) }
    }

    // 1) 키를 넣기 전: 설정에 Gemini API가 '키 필요'로 보이고, 원문 키는 어디에도 없다
    const before = await call('setup')
    assert.equal(before.j.agents.gemini_api.ready, false)
    assert.equal(before.j.agents.gemini_api.need, 'key')
    assert.equal(before.j.gemini.keySet, false)
    assert.ok(!(await call('peers?v=2')).j.machines.flatMap((m) => m.sessions).some((x) => x.machine === 'gemini_api'), '키가 없으면 초대 목록에도 없음')

    // 2) 잘못된 키는 저장하지 않는다
    const BAD = 'AIzaSyWRONGkey_000000000000000000'
    const bad = await call('setup/gemini/key', { key: BAD })
    assert.equal(bad.status, 400)
    assert.match(bad.j.error, /유효하지 않습니다/)
    assert.ok(!JSON.stringify(bad.j).includes(BAD), '오류 응답에 키 원문이 있으면 안 됨')
    assert.equal(fs.existsSync(path.join(H, 'gemini-api-key')), false)

    // 3) 좋은 키: models 조회로 확인 → 0600 저장 → 설정 응답에는 끝 4자만
    const good = await call('setup/gemini/key', { key: KEY })
    assert.equal(good.status, 200, JSON.stringify(good.j))
    assert.equal(good.j.keySet, true)
    assert.equal(good.j.keyHint, '…' + KEY.slice(-4))
    assert.equal(good.j.model, DEFAULT_MODEL)
    assert.ok(!JSON.stringify(good.j).includes(KEY))
    const kf = path.join(H, 'gemini-api-key')
    assert.equal(fs.readFileSync(kf, 'utf8'), KEY)
    if (process.platform !== 'win32') assert.equal(fs.statSync(kf).mode & 0o777, 0o600)
    assert.equal(seen.at(-1).key, KEY)

    const after = await call('setup')
    assert.ok(!JSON.stringify(after.j).includes(KEY), '/api/setup 응답에 키 원문이 있으면 안 됨')
    assert.equal(after.j.gemini.keySet, true)
    assert.equal(after.j.gemini.keyHint, '…' + KEY.slice(-4))
    assert.equal(after.j.agents.gemini_api.ready, true)
    assert.equal(after.j.agents.gemini_api.need, null)

    // 4) 초대 목록에 Gemini가 뜨고, 방에 넣으면 혼자 있는 방으로 자리를 받는다
    const peers = (await call('peers?v=2')).j.machines.flatMap((m) => m.sessions).filter((x) => x.machine === 'gemini_api')
    assert.equal(peers.length, 1)
    assert.equal(peers[0].name, 'Gemini - ' + DEFAULT_MODEL)
    const room = (await call('rooms', { kind: 'chat', who: [{ machine: 'gemini_api', key: peers[0].key }] })).j
    assert.ok(room.id, JSON.stringify(room).slice(0, 300))

    bridge = spawn(process.execPath, [path.join(D, 'gemini-bridge.mjs'), 'run'], { env, stdio: 'ignore' })
    await call(`rooms/${room.id}/tell`, { text: '안녕, 자기소개 해 줘' })
    let got = null
    for (let i = 0; i < 80 && !got; i++) {
      await sleep(250)
      got = (await call(`rooms/${room.id}`)).j.messages.find((m) => m.kind === 'talk' && /제미나이 답/.test(m.text))
    }
    assert.ok(got, 'Gemini 답이 방에 올라와야 함')
    assert.equal(got.from, 'Gemini - ' + DEFAULT_MODEL)
    assert.match(seen.filter((x) => x.method === 'POST').at(-1).body.contents[0].parts[0].text, /안녕, 자기소개 해 줘/)

    // 5) 기록에 키가 남지 않는다
    const log = fs.readFileSync(path.join(H, 'gemini-bridge.log'), 'utf8')
    assert.ok(!log.includes(KEY), '다리 기록에 키 원문이 남으면 안 됨')
    assert.match(log, /자리 맡음/)

    // 6) 연결 해제: 다리만 끄고 키는 남긴다
    const off = await call('setup/gemini/disconnect', {})
    assert.equal(off.j.keySet, true)
    assert.equal(off.j.connected, false)
  } finally {
    try { bridge?.kill() } catch {}
    try { srv.kill() } catch {}
    await new Promise((k) => fake.close(k))
  }
})
