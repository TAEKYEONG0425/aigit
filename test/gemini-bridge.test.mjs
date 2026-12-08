// 제미나이 API 다리 시험: 키 0600 저장·화면 미노출, Gemini REST(가짜 서버) 응답·오류, 혼자 있는 방/멘션 규칙, 서버·설정 연동, 방 왕복
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { spawn } from 'node:child_process'
import {
  saveKey, readKey, clearKey, maskKey, keyShape, readModel, saveModel, readModels, saveModels,
  listModels, verifyKey, generate, geminiError, netError, shouldReply, nextChain, mentioned, HOPS, DEFAULT_MODEL,
} from '../gemini-bridge.mjs'

const D = path.resolve(import.meta.dirname, '..')
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aigit-gemini-'))
const sleep = (ms) => new Promise((k) => setTimeout(k, ms))
const KEY = 'AIzaSyTESTkey_0123456789abcdefghij'   // 시험용 가짜 키(실제 키 아님)
const MODEL_PRO = 'gemini-2.5-pro'

function listFromServer() {   // 가짜 Gemini가 알려 주는 대화 모델(embedding은 빠진다)
  return ['gemini-2.5-flash', MODEL_PRO]
}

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
  assert.equal(saveModel(MODEL_PRO, H), MODEL_PRO)
  assert.equal(readModel(H), MODEL_PRO)
  assert.equal(fs.statSync(path.join(H, 'gemini.json')).mode & 0o777, 0o600)
  assert.throws(() => saveModel('모델 이름!!', H), /모델 이름/)
  fs.writeFileSync(path.join(H, 'gemini.json'), '{broken')
  assert.equal(readModel(H), DEFAULT_MODEL)
})

test('키로 확인한 모델 목록은 gemini.json에 남아 서버를 다시 띄워도 쓰인다', () => {
  const H = tmp()
  assert.deepEqual(readModels(H), [])
  // 이상한 이름·중복은 뺐다
  assert.deepEqual(saveModels(['gemini-2.5-flash', MODEL_PRO, 'gemini-2.5-flash', 'bad name!!', ''], H), listFromServer())
  const f = path.join(H, 'gemini.json')
  if (process.platform !== 'win32') assert.equal(fs.statSync(f).mode & 0o777, 0o600, '모델 파일은 0600이어야 함')
  assert.equal(saveModel(DEFAULT_MODEL, H), DEFAULT_MODEL)
  assert.deepEqual(readModels(H), listFromServer(), '모델만 바꿔도 확인한 목록은 남아야 함')
  assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), { models: listFromServer(), model: DEFAULT_MODEL })
  fs.writeFileSync(f, '{broken')
  assert.deepEqual(readModels(H), [])
  assert.equal(readModel(H), DEFAULT_MODEL)
})

test('시간 초과·연결 실패는 한국어 문장으로 바꾼다(영문 aborted·timeout이 화면에 나가지 않음)', async () => {
  const t = Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' })
  await assert.rejects(() => verifyKey(KEY, { fetchImpl: async () => { throw t } }), (e) => {
    assert.match(e.message, /시간 초과/)
    assert.ok(!/aborted|timeout/i.test(e.message), '영문 문장이 화면에 남으면 안 됨')
    return true
  })
  assert.match(netError(Object.assign(new Error('fetch failed'), { name: 'TypeError' })), /연결하지 못했습니다/)
  assert.ok(!/failed/i.test(netError(Object.assign(new Error('fetch failed'), { name: 'TypeError' }))))

  // 실제 시간 초과(답하지 않는 서버 + 50ms 신호)도 같은 문장, 키 원문은 문장에 없다
  const dead = http.createServer(() => {})   // 아무것도 답하지 않는다
  await new Promise((k) => dead.listen(0, '127.0.0.1', k))
  process.env.GEMINI_API = `http://127.0.0.1:${dead.address().port}/v1beta`
  try {
    await assert.rejects(() => verifyKey(KEY, { signal: AbortSignal.timeout(50) }), (e) => {
      assert.match(e.message, /시간 초과/)
      assert.ok(!e.message.includes(KEY))
      return true
    })
  } finally { dead.closeAllConnections(); await new Promise((k) => dead.close(k)); delete process.env.GEMINI_API }
})

// 가짜 Gemini: 주소·머리글·본문을 기록하고 정해진 답을 준다
function fakeGemini({ status = 200, body = null, names = listFromServer() } = {}) {   // names: 이 키로 쓸 수 있다고 알려 줄 대화 모델(요청 때마다 읽는다)
  const seen = []
  const srv = http.createServer(async (q, s) => {
    let raw = ''; for await (const d of q) raw += d
    const j = { method: q.method, url: q.url, key: q.headers['x-goog-api-key'] || null, body: raw ? JSON.parse(raw) : null }
    seen.push(j)
    s.setHeader('content-type', 'application/json')
    if (j.key !== KEY) { s.statusCode = 400; return s.end(JSON.stringify({ error: { code: 400, message: 'API key not valid. Please pass a valid API key.' } })) }   // 가짜 서버도 키를 본다(엉뚱한 키는 거절)
    if (status !== 200) { s.statusCode = status; return s.end(JSON.stringify(body || { error: { code: status, message: 'API key not valid. Please pass a valid API key.' } })) }
    if (q.method === 'GET' && q.url.startsWith('/v1beta/models')) return s.end(JSON.stringify({ models: [
      ...names.map((n) => ({ name: 'models/' + n, supportedGenerationMethods: ['generateContent'] })),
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
    assert.deepEqual(models, listFromServer())   // generateContent가 되는 모델만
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

test('@부르기: 짧은 이름 뒤 조사·문장부호만, @제미나이 별칭, @all은 모두', () => {
  assert.equal(mentioned('@Gemini 이거 봐', 'Gemini - gemini-2.5-flash'), true)
  assert.equal(mentioned('@Gemini야 알려 줘', 'Gemini - gemini-2.5-flash'), true)
  assert.equal(mentioned('(@Gemini)', 'Gemini - gemini-2.5-flash'), true)
  assert.equal(mentioned('@GeminiX 는 달라', 'Gemini - gemini-2.5-flash'), false)
  assert.equal(mentioned('@geminipro', 'Gemini - gemini-2.5-flash'), false)
  assert.equal(mentioned('@제미나이 이거 봐', 'Gemini - gemini-2.5-flash'), true)
  assert.equal(mentioned('@제미나이야 알려 줘', 'Gemini - gemini-2.5-flash'), true)
  assert.equal(mentioned('(@제미나이님) 봐', 'Gemini - gemini-2.5-flash'), true)
  assert.equal(mentioned('@제미나이X 는 달라', 'Gemini - gemini-2.5-flash'), false)
  assert.equal(mentioned('제미나이 봐', 'Gemini - gemini-2.5-flash'), false, '@ 없이 이름만 쓰면 부름 아님')
  assert.equal(mentioned('@제미나이 봐', '금콩 - x'), false, '다른 참가자는 제미나이 별칭이 없음')
  assert.equal(mentioned('@모두 확인해 줘', 'Gemini - gemini-2.5-flash'), true)
  assert.equal(mentioned('@all', 'Gemini - gemini-2.5-flash'), true)
  assert.equal(mentioned('@금콩 봐', 'Gemini - gemini-2.5-flash'), false)
})

test('혼자 있는 방은 방 주인 글마다, 여럿 있는 방은 방 주인 글·나를 부른 글에만 답한다', () => {
  const owner = { from: 'owner', text: '안녕' }
  const other = { from: '금콩', text: '내가 먼저 답할게' }
  const call = { from: '금콩', text: '@Gemini 너도 봐' }
  const callKo = { from: '금콩', text: '@제미나이 너도 봐' }
  assert.equal(shouldReply({ msgs: [owner], solo: true }), true)
  assert.equal(shouldReply({ msgs: [owner, other], solo: true }), false, '혼자 있는 방에서 끼어든 다른 글에는 답하지 않음')
  assert.equal(shouldReply({ msgs: [owner], solo: false }), true)
  assert.equal(shouldReply({ msgs: [owner, other], solo: false }), false)
  assert.equal(shouldReply({ msgs: [owner, other, call], solo: false }), true)
  assert.equal(shouldReply({ msgs: [owner, other, callKo], solo: false }), true, '@제미나이도 부름')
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

    // 2-1) 모델만 바꾸는 요청은 키가 없으면 거절
    const noKey = await call('setup/gemini/model', { model: MODEL_PRO })
    assert.equal(noKey.status, 400)
    assert.match(noKey.j.error, /키를 넣어/)

    // 2-2) 키는 좋은데 허용 목록에 없는 모델이면 키도 저장하지 않고 400
    const badModel = await call('setup/gemini/key', { key: KEY, model: 'gemini-9' })
    assert.equal(badModel.status, 400)
    assert.match(badModel.j.error, /쓸 수 없는 모델/)
    assert.ok(!JSON.stringify(badModel.j).includes(KEY), '오류 응답에 키 원문이 있으면 안 됨')
    assert.equal(fs.existsSync(path.join(H, 'gemini-api-key')), false, '모델이 틀리면 키를 저장하지 않는다')

    // 3) 좋은 키 + 목록에 있는 모델: models 조회로 확인 → 0600 저장 → 설정 응답에는 끝 4자만
    const good = await call('setup/gemini/key', { key: KEY, model: MODEL_PRO })
    assert.equal(good.status, 200, JSON.stringify(good.j))
    assert.equal(good.j.keySet, true)
    assert.equal(good.j.keyHint, '…' + KEY.slice(-4))
    assert.equal(good.j.model, MODEL_PRO)
    assert.deepEqual(good.j.models, listFromServer())
    assert.ok(!JSON.stringify(good.j).includes(KEY))
    const kf = path.join(H, 'gemini-api-key')
    assert.equal(fs.readFileSync(kf, 'utf8'), KEY)
    if (process.platform !== 'win32') assert.equal(fs.statSync(kf).mode & 0o777, 0o600)
    assert.equal(seen.at(-1).key, KEY)
    // 확인한 모델 목록은 gemini.json에 남는다(서버를 다시 띄워도 화면이 목록을 보여 줄 수 있게)
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(H, 'gemini.json'), 'utf8')).models, listFromServer())

    // 3-1) 상태 조회에도 마지막으로 확인한 models가 실리고, 키 원문은 없다
    const st = await call('setup/gemini')
    assert.deepEqual(st.j.models, listFromServer())
    assert.equal(st.j.model, MODEL_PRO)
    assert.ok(!JSON.stringify(st.j).includes(KEY))

    const after = await call('setup')
    assert.ok(!JSON.stringify(after.j).includes(KEY), '/api/setup 응답에 키 원문이 있으면 안 됨')
    assert.equal(after.j.gemini.keySet, true)
    assert.equal(after.j.gemini.keyHint, '…' + KEY.slice(-4))
    assert.deepEqual(after.j.gemini.models, listFromServer())
    assert.equal(after.j.agents.gemini_api.ready, true)
    assert.equal(after.j.agents.gemini_api.need, null)

    // 3-2) 모델만 바꾸기: 키를 다시 넣지 않고, 목록에 있을 때만 바뀐다
    const only = await call('setup/gemini/model', { model: DEFAULT_MODEL })
    assert.equal(only.status, 200, JSON.stringify(only.j))
    assert.equal(only.j.model, DEFAULT_MODEL)
    assert.equal(only.j.keySet, true)
    assert.ok(!JSON.stringify(only.j).includes(KEY))
    assert.equal((await call('setup/gemini')).j.model, DEFAULT_MODEL)
    const onlyBad = await call('setup/gemini/model', { model: 'gemini-9' })
    assert.equal(onlyBad.status, 400)
    assert.match(onlyBad.j.error, /쓸 수 없는 모델/)
    assert.equal((await call('setup/gemini')).j.model, DEFAULT_MODEL, '거절된 요청은 저장된 모델을 바꾸지 않는다')
    assert.equal(fs.readFileSync(kf, 'utf8'), KEY, '모델을 바꿔도 키는 그대로')
    const back = await call('setup/gemini/model', { model: MODEL_PRO })
    assert.equal(back.j.model, MODEL_PRO)

    // 4) 초대 목록에 Gemini가(새 모델 이름으로) 뜨고, 방에 넣으면 혼자 있는 방으로 자리를 받는다
    const peers = (await call('peers?v=2')).j.machines.flatMap((m) => m.sessions).filter((x) => x.machine === 'gemini_api')
    assert.equal(peers.length, 1)
    assert.equal(peers[0].name, 'Gemini - ' + MODEL_PRO)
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
    assert.equal(got.from, 'Gemini - ' + MODEL_PRO)
    const lastAsk = seen.filter((x) => x.method === 'POST').at(-1)
    assert.match(lastAsk.body.contents[0].parts[0].text, /안녕, 자기소개 해 줘/)
    assert.ok(lastAsk.url.includes(MODEL_PRO), '다리는 바뀐 모델로 부른다')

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

test('키만 넣으면(model 생략) 기본·저장 모델이 이 키의 목록에 없을 때 models[0]으로 폴백해 저장한다', { timeout: 90000 }, async () => {
  const H = tmp(), PORT = 48972
  const names = ['gemini-3-pro-preview', 'gemini-3.1-pro-preview']   // 기본 모델(gemini-2.5-flash)을 주지 않는 키
  const { srv: fake } = fakeGemini({ names })
  await new Promise((k) => fake.listen(0, '127.0.0.1', k))
  const env = { ...process.env, AGENTTALK_HOME: H, AGENTTALK_PORT: String(PORT), AGENTTALK_NO_OFFICE: '1', AGENTTALK_NO_AUTOUPDATE: '1', AGENTTALK_NO_AUTOSTART: '1', AGENTTALK_LOCAL_PEERS: 'python', GEMINI_API: `http://127.0.0.1:${fake.address().port}/v1beta` }
  const srv = spawn(process.execPath, [path.join(D, 'server.mjs')], { env, stdio: 'ignore' })
  try {
    for (let i = 0; i < 60; i++) { try { await fetch(`http://127.0.0.1:${PORT}/api/hello`); break } catch { await sleep(100) } }
    const tok = fs.readFileSync(path.join(H, 'owner.token'), 'utf8').trim()
    const call = async (p, body, method) => {
      const r = await fetch(`http://127.0.0.1:${PORT}/api/${p}`, { method: method || (body ? 'POST' : 'GET'), headers: { 'x-agenttalk': tok, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
      return { status: r.status, j: await r.json().catch(() => ({})) }
    }
    const cfg = () => JSON.parse(fs.readFileSync(path.join(H, 'gemini.json'), 'utf8'))

    // 1) model 생략 + 기본 모델이 목록에 없음 → models[0]으로 폴백해 저장(400으로 막히지 않는다)
    const first = await call('setup/gemini/key', { key: KEY })
    assert.equal(first.status, 200, JSON.stringify(first.j))
    assert.equal(first.j.model, names[0], '목록에 없으면 models[0]으로 저장해야 함')
    assert.equal(cfg().model, names[0])
    assert.deepEqual(cfg().models, names.slice())
    assert.equal((await call('setup/gemini')).j.model, names[0])
    assert.equal(fs.readFileSync(path.join(H, 'gemini-api-key'), 'utf8'), KEY)

    // 2) 목록에 있는 모델을 골라 두었으면, 다음에 model 없이 키를 다시 넣어도 그 모델을 그대로 둔다
    const pick = await call('setup/gemini/key', { key: KEY, model: names[1] })
    assert.equal(pick.status, 200, JSON.stringify(pick.j))
    assert.equal(pick.j.model, names[1])
    const again = await call('setup/gemini/key', { key: KEY })
    assert.equal(again.j.model, names[1], '목록에 있으면 이전에 저장한 모델을 유지')
    assert.equal(fs.readFileSync(path.join(H, 'gemini-api-key'), 'utf8'), KEY)

    // 3) 목록이 다른 키로 바꿔 model 없이 넣으면 이전 모델이 없으므로 그 키의 models[0]
    names.splice(0, names.length, 'gemini-3-flash-preview', 'gemini-2.5-pro')
    const swapped = await call('setup/gemini/key', { key: KEY })
    assert.equal(swapped.status, 200, JSON.stringify(swapped.j))
    assert.equal(swapped.j.model, 'gemini-3-flash-preview')
    assert.deepEqual(swapped.j.models, names.slice())

    // 4) 사용자가 명시한 모델이 목록에 없으면 여전히 400이고, 저장된 모델은 바뀌지 않는다
    const bad = await call('setup/gemini/key', { key: KEY, model: 'gemini-9' })
    assert.equal(bad.status, 400)
    assert.match(bad.j.error, /쓸 수 없는 모델/)
    assert.equal(cfg().model, 'gemini-3-flash-preview', '거절된 요청은 저장된 모델을 바꾸지 않는다')
  } finally {
    try { srv.kill() } catch {}
    await new Promise((k) => fake.close(k))
  }
})
