// GEMS 실거래 켜기/끄기 중계(12-17): 링콩 앱의 「실거래 켜기 / 끄기」를 오라클 서버를 거쳐
// 집 PC 사설 게이트웨이(`POST /api/v1/swing/control`)로 「중계만」 한다.
//
// 지키는 것
//  ① 전용 열쇠(GEMS_CONTROL_TOKEN)만 받는다 — 조회용 GEMS_RELAY_TOKEN·단일종목 열쇠·방 주인 열쇠·참가자 열쇠로는 못 들어온다.
//  ② 전용 열쇠가 없거나 다른 열쇠와 같게 잘못 설정되면 503 (fail-closed). 집 PC 주소(GEMS_UPSTREAM_URL)가 없어도 503.
//  ③ 본문은 {"action":"start"|"stop"} 하나뿐이다 — 그 밖의 값은 400으로 거부하고 집 PC를 부르지 않는다.
//  ④ 집 PC로 넘기는 것도 action 하나뿐이다. 주문·계좌 제어·출금·키움 호출 같은 다른 PC 경로는 절대 열지 않는다.
//  ⑤ 업스트림 오류·연결 실패·시간 초과는 502/504 JSON 오류로 감싼다(열쇠·내부 주소를 응답에 싣지 않는다).
import { timingSafeEqual } from 'node:crypto'
import { validUpstreamUrl } from './gems-single-review.mjs'   // 집 PC 주소 규칙은 단일종목 중계와 같은 것을 쓴다

export const CONTROL_VERSION = 'gems-control-1'
export const MAX_REQUEST_BYTES = 4 * 1024
export const MAX_RESPONSE_BYTES = 1024 * 1024
export const DEFAULT_TIMEOUT_MS = 15000
export const UPSTREAM_PATH = '/api/v1/swing/control'

// 허용하는 동작은 둘뿐이다. 대소문자·다른 낱말·숫자·객체는 모두 거부한다.
export const ACTIONS = ['start', 'stop']
export function validAction(v) {
  if (typeof v !== 'string') return false
  const a = v.trim()
  return ACTIONS.includes(a)
}
export const normalizeAction = (v) => String(v).trim()

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a ?? '')), y = Buffer.from(String(b ?? ''))
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y)
}
const fail = (status, code, message) => Object.assign(new Error(message || code), { status, code })

export function createControlProxy({
  token, upstreamUrl, upstreamToken, timeoutMs, fetchImpl, otherTokens = [],
} = {}) {
  const key = String(token || '').trim()
  const base = validUpstreamUrl(upstreamUrl)
  const upKey = String(upstreamToken || '').trim() || key
  // 전용 열쇠가 비었거나, 조회용·단일종목·방 주인·플러그인 열쇠와 같은 값이면 꺼진다(분리 실패를 열어 두지 않는다).
  const clash = !!key && otherTokens.some((t) => t && safeEqual(key, String(t).trim()))
  const offCode = !key ? 'gems_control_off' : clash ? 'gems_control_misconfigured' : !base ? 'gems_upstream_off' : null
  const on = !offCode
  const timeout = Math.max(50, Math.min(60000, Number(timeoutMs) || DEFAULT_TIMEOUT_MS))
  const doFetch = fetchImpl || globalThis.fetch

  // Authorization: Bearer <전용 열쇠>, 또는 X-Gems-Control-Token 헤더. 방 주인·세션·참가자 열쇠는 받지 않는다.
  function auth(headers = {}) {
    if (!on) return false
    const h = headers || {}
    const bearer = (/^Bearer\s+(\S+)$/i.exec(String(h.authorization || '').trim()) || [])[1] || ''
    const direct = String(h['x-gems-control-token'] || h['X-Gems-Control-Token'] || '').trim()
    return [bearer, direct].some((t) => !!t && safeEqual(t, key))
  }

  const offMessage = () => offCode === 'gems_upstream_off'
    ? 'GEMS 업스트림 주소가 설정되지 않았습니다(GEMS_UPSTREAM_URL)'
    : offCode === 'gems_control_misconfigured'
      ? 'GEMS 실거래 제어 중계가 꺼져 있습니다(GEMS_CONTROL_TOKEN이 다른 열쇠와 같은 값)'
      : 'GEMS 실거래 제어 중계가 꺼져 있습니다(GEMS_CONTROL_TOKEN 미설정)'

  // 업스트림으로 한 번 중계한다. 돌려주는 값: { status, json }
  async function forward({ action } = {}) {
    if (!on) throw fail(503, offCode, offMessage())
    if (!validAction(action)) throw fail(400, 'gems_action_invalid', '동작은 "start" 또는 "stop"만 됩니다')
    const act = normalizeAction(action)

    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), timeout)
    timer.unref?.()
    let res
    try {
      res = await doFetch(`${base}${UPSTREAM_PATH}`, {
        method: 'POST',
        redirect: 'manual',   // PC 밖으로 튀는 리다이렉트를 따라가지 않는다
        headers: {
          authorization: `Bearer ${upKey}`,
          accept: 'application/json',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ action: act }),   // 넘기는 것은 action 하나뿐(다른 필드는 집 PC로 가지 않는다)
        signal: ac.signal,
      })
    } catch (e) {
      if (ac.signal.aborted || (e && (e.name === 'AbortError' || e.name === 'TimeoutError'))) {
        throw fail(504, 'gems_upstream_timeout', '집 PC 응답이 시간 안에 오지 않았습니다')
      }
      throw fail(502, 'gems_upstream_unreachable', '집 PC에 연결하지 못했습니다')
    } finally {
      clearTimeout(timer)
    }

    let text = ''
    try { text = await res.text() } catch (e) {
      if (ac.signal.aborted) throw fail(504, 'gems_upstream_timeout', '집 PC 응답이 시간 안에 오지 않았습니다')
      throw fail(502, 'gems_upstream_error', '집 PC 응답을 읽지 못했습니다')
    }
    if (Buffer.byteLength(text) > MAX_RESPONSE_BYTES) throw fail(502, 'gems_upstream_too_large', '집 PC 응답이 상한을 넘습니다')

    let json
    try { json = JSON.parse(text) } catch { json = undefined }

    // 2xx: 집 PC가 준 JSON(또는 본문)을 뜻을 바꾸지 않고 그대로 전달한다
    if (res.status >= 200 && res.status < 300) {
      if (json === undefined && text.trim()) throw fail(502, 'gems_upstream_invalid', '집 PC 응답이 JSON이 아닙니다')
      return { status: res.status, json: json === undefined ? {} : json }
    }
    // 400·404·409·422 같은 요청 오류는 집 PC의 뜻을 그대로 전한다(열쇠 오류는 감춘다)
    if (res.status >= 400 && res.status < 500 && ![401, 403, 407].includes(res.status)) {
      const out = json && typeof json === 'object' && !Array.isArray(json) ? json : { ok: false, code: 'gems_upstream_error', error: '집 PC가 요청을 거부했습니다', upstreamStatus: res.status }
      return { status: res.status, json: out }
    }
    if ([401, 403, 407].includes(res.status)) throw fail(502, 'gems_upstream_auth', '집 PC 인증에 실패했습니다(업스트림 열쇠 확인)')
    throw fail(502, 'gems_upstream_error', `집 PC 오류(${res.status})`)
  }

  return {
    get on() { return on },
    get offCode() { return offCode },
    get upstream() { return base },
    get timeoutMs() { return timeout },
    get upstreamPath() { return UPSTREAM_PATH },
    auth, forward, validAction,
    version: CONTROL_VERSION,
  }
}
