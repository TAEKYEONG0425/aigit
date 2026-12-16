// GEMS 단일종목 AI 분석 중계(12-16): 링콩의 「이 종목 AI 분석 요청」을 오라클 서버를 거쳐
// 집 PC 사설 게이트웨이(`POST|GET /api/v1/swing/single-review/{day}/{symbol}`)로 「중계만」 한다.
//
// 지키는 것
//  ① 전용 열쇠(GEMS_SINGLE_REVIEW_TOKEN)만 받는다 — 조회용 GEMS_RELAY_TOKEN·방 주인 열쇠·참가자 열쇠로는 못 들어온다.
//  ② 전용 열쇠가 없거나 다른 열쇠와 같게 잘못 설정되면 503 (fail-closed). 집 PC 주소(GEMS_UPSTREAM_URL)가 없어도 503.
//  ③ 날짜(실제 달력의 YYYY-MM-DD)와 종목(영숫자 1~20자)을 엄격히 검증한다 — 경로 탐색·인젝션 차단.
//  ④ 열어 주는 길은 단일종목 분석 중계 하나뿐이다. 주문·계좌 제어·키움 호출 같은 다른 PC 경로는 절대 열지 않는다.
//  ⑤ 업스트림 오류·연결 실패·시간 초과는 502/504 JSON 오류로 감싼다(열쇠·내부 주소를 응답에 싣지 않는다).
import { timingSafeEqual } from 'node:crypto'

export const SINGLE_REVIEW_VERSION = 'gems-single-review-1'
export const MAX_REQUEST_BYTES = 256 * 1024
export const MAX_RESPONSE_BYTES = 2 * 1024 * 1024
export const DEFAULT_TIMEOUT_MS = 15000

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/
const SYMBOL_RE = /^[A-Za-z0-9]{1,20}$/   // 6자리 종목코드·영숫자 티커. 점·슬래시·물결 같은 경로 문자 금지

// 실제 달력 날짜인지(2026-02-30·2026-13-01 거부). 표준시 파싱은 날짜가 굴러갈 수 있어 KST 자정으로 대조한다.
export function validDay(v) {
  if (typeof v !== 'string' || !DAY_RE.test(v)) return false
  const t = Date.parse(v + 'T00:00:00+09:00')
  return !Number.isNaN(t) && new Date(t + 9 * 3600e3).toISOString().slice(0, 10) === v
}
export const validSymbol = (v) => typeof v === 'string' && SYMBOL_RE.test(v)

// http/https 절대 주소만. 사용자·비밀번호가 붙은 주소는 받지 않는다(열쇠가 주소에 새지 않게).
export function validUpstreamUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null
  let u
  try { u = new URL(raw.trim()) } catch { return null }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
  if (u.username || u.password) return null
  if (!u.hostname) return null
  return u.href.replace(/[?#].*$/, '').replace(/\/+$/, '')
}

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a ?? '')), y = Buffer.from(String(b ?? ''))
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y)
}
const fail = (status, code, message) => Object.assign(new Error(message || code), { status, code })

export function createSingleReviewProxy({
  token, upstreamUrl, upstreamToken, timeoutMs, fetchImpl, otherTokens = [],
} = {}) {
  const key = String(token || '').trim()
  const base = validUpstreamUrl(upstreamUrl)
  const upKey = String(upstreamToken || key || '').trim()
  // 전용 열쇠가 비었거나, 조회용·방 주인·플러그인 열쇠와 같은 값이면 꺼진다(분리 실패를 열어 두지 않는다).
  const clash = !!key && otherTokens.some((t) => t && safeEqual(key, String(t).trim()))
  const offCode = !key ? 'gems_single_review_off' : clash ? 'gems_single_review_misconfigured' : !base ? 'gems_upstream_off' : null
  const on = !offCode
  const timeout = Math.max(50, Math.min(60000, Number(timeoutMs) || DEFAULT_TIMEOUT_MS))
  const doFetch = fetchImpl || globalThis.fetch

  // Authorization: Bearer <전용 열쇠>, 또는 X-Gems-Single-Review-Token 헤더. 방 주인·세션·참가자 열쇠는 받지 않는다.
  function auth(headers = {}) {
    if (!on) return false
    const h = headers || {}
    const bearer = (/^Bearer\s+(\S+)$/i.exec(String(h.authorization || '').trim()) || [])[1] || ''
    const direct = String(h['x-gems-single-review-token'] || h['X-Gems-Single-Review-Token'] || '').trim()
    return [bearer, direct].some((t) => !!t && safeEqual(t, key))
  }

  // 업스트림으로 한 번 중계한다. 돌려주는 값: { status, body(문자열) }
  async function forward({ method = 'GET', day, symbol, body = '', search = '' } = {}) {
    if (!on) throw fail(503, offCode, offCode === 'gems_upstream_off' ? 'GEMS 업스트림 주소가 설정되지 않았습니다(GEMS_UPSTREAM_URL)' : '단일종목 분석 중계가 꺼져 있습니다')
    if (!validDay(day)) throw fail(400, 'gems_day_invalid', '거래일이 올바르지 않습니다(YYYY-MM-DD)')
    if (!validSymbol(symbol)) throw fail(400, 'gems_symbol_invalid', '종목 형식이 올바르지 않습니다(영숫자 1~20자)')
    const m = String(method || '').toUpperCase()
    if (m !== 'POST' && m !== 'GET') throw fail(405, 'gems_single_review_method', 'GET 또는 POST만 받습니다')
    if (body && Buffer.byteLength(body) > MAX_REQUEST_BYTES) throw fail(413, 'gems_too_large', `본문이 너무 큽니다(상한 ${MAX_REQUEST_BYTES}바이트)`)

    const url = `${base}/api/v1/swing/single-review/${encodeURIComponent(day)}/${encodeURIComponent(symbol)}${m === 'GET' && search ? search : ''}`
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), timeout)
    timer.unref?.()
    let res
    try {
      res = await doFetch(url, {
        method: m,
        redirect: 'manual',   // PC 밖으로 튀는 리다이렉트를 따라가지 않는다
        headers: {
          authorization: `Bearer ${upKey}`,
          accept: 'application/json',
          ...(m === 'POST' ? { 'content-type': 'application/json' } : {}),
        },
        body: m === 'POST' ? (body || '{}') : undefined,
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
    throw fail(502, res.status >= 500 ? 'gems_upstream_error' : 'gems_upstream_error', `집 PC 오류(${res.status})`)
  }

  return {
    get on() { return on },
    get offCode() { return offCode },
    get upstream() { return base },
    get timeoutMs() { return timeout },
    auth, forward, validDay, validSymbol,
    version: SINGLE_REVIEW_VERSION,
  }
}
