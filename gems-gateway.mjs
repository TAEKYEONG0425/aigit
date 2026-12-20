// GEMS 집 PC 원격 제어 게이트웨이 상태(12-20): 링콩 v4.9.4 「GEMS 원격 연결 상태」가
// GET /api/gems/snapshot 응답의 meta.gateway 에서 읽는다.
//
// 지키는 것
//  ① 열쇠(GEMS_UPSTREAM_CONTROL_TOKEN 또는 GEMS_CONTROL_TOKEN)와 주소(GEMS_UPSTREAM_URL)는
//     응답·로그에 싣지 않는다.
//  ② 상태 확인은 집 PC의 POST /api/v1/swing/control 에 「start/stop이 아닌」 동작 하나만 보내
//     인증(401)과 동작 거부(400 INVALID_ACTION)를 가르는 방식이다 — 실제 켜기/끄기는 보내지 않는다.
//  ③ 결과는 TTL(기본 20초) 동안 캐시하고, 동시에 여러 요청이 와도 왕복은 한 번만 한다.
//  ④ 시간 초과(기본 2초)·연결 실패는 예외를 밖으로 던지지 않는다 — 스냅샷은 늘 정상으로 내려간다.
//  ⑤ POST /api/gems/control 의 실제 결과도 상태에 반영한다(성공·인증 거절·시간 초과·연결 실패).
import { validUpstreamUrl } from './gems-single-review.mjs'
import { UPSTREAM_PATH } from './gems-control.mjs'

export const GATEWAY_STATUS_VERSION = 'gems-gateway-1'
export const DEFAULT_PROBE_TIMEOUT_MS = 2000
export const DEFAULT_CACHE_TTL_MS = 20000
export const PROBE_ACTION = '__gateway_probe__'   // 절대 start/stop이 아니다 — 집 PC가 400으로 거부한다
export const PROBE_PATH = UPSTREAM_PATH

const iso = (t) => (t ? new Date(t).toISOString() : null)

// 집 PC가 돌려준 HTTP 상태 → 게이트웨이 상태. 400(INVALID_ACTION)은 「닿았고 인증도 통과」다.
export function interpretProbeStatus(status) {
  if (!Number.isFinite(status)) return { reachable: false, authOk: null, code: 'gems_upstream_error', error: '집 PC 응답을 읽지 못했습니다' }
  if ([401, 403, 407].includes(status)) return { reachable: true, authOk: false, code: 'gems_upstream_auth', error: '집 PC 인증에 실패했습니다(업스트림 열쇠 확인)' }
  if (status >= 200 && status < 300) return { reachable: true, authOk: true, code: null, error: null }
  if (status >= 400 && status < 500) {
    if (status === 404) return { reachable: true, authOk: null, code: 'gems_upstream_not_found', error: '집 PC에 중계 경로가 없습니다' }
    if (status === 405) return { reachable: true, authOk: null, code: 'gems_upstream_method', error: '집 PC가 상태 확인 요청을 받지 않습니다' }
    if (status === 408 || status === 429) return { reachable: true, authOk: null, code: 'gems_upstream_error', error: `집 PC 오류(${status})` }
    return { reachable: true, authOk: true, code: null, error: null }   // 400 INVALID_ACTION 등: 인증은 통과했다
  }
  if (status >= 300 && status < 400) return { reachable: true, authOk: null, code: 'gems_upstream_redirect', error: '집 PC가 다른 주소로 보냈습니다(업스트림 주소 확인)' }
  return { reachable: true, authOk: null, code: 'gems_upstream_error', error: `집 PC 오류(${status})` }
}

export function createGatewayProbe({
  upstreamUrl, upstreamToken, timeoutMs, cacheTtlMs, fetchImpl, now = () => Date.now(),
} = {}) {
  const base = validUpstreamUrl(upstreamUrl)
  const token = String(upstreamToken || '').trim()
  const timeout = Math.max(50, Math.min(10000, Number(timeoutMs) || DEFAULT_PROBE_TIMEOUT_MS))
  const rawTtl = Number(cacheTtlMs)
  const ttl = Number.isFinite(rawTtl) ? Math.max(0, Math.min(300000, rawTtl)) : DEFAULT_CACHE_TTL_MS
  const doFetch = fetchImpl || globalThis.fetch

  let cached = null      // { reachable, authOk, code, error, checkedAt(ms) }
  let lastOkAt = 0       // 마지막으로 「닿았고 인증됨」 확인한 때(ms)
  let inflight = null

  const view = (s) => ({
    reachable: s.reachable,
    auth_ok: s.authOk,
    code: s.code,
    error: s.error,
    checkedAt: iso(s.checkedAt),
    lastOkAt: iso(lastOkAt),
  })
  const set = (next, at) => {
    if (next.reachable === true && next.authOk === true) lastOkAt = at
    cached = { ...next, checkedAt: at }
    return cached
  }
  const unconfigured = () => set({
    reachable: false, authOk: null, code: 'unconfigured',
    error: '집 PC 게이트웨이 주소가 설정되지 않았습니다(GEMS_UPSTREAM_URL)',
  }, now())

  async function probeOnce() {
    const t = now()
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), timeout)
    timer.unref?.()
    let res
    try {
      res = await doFetch(`${base}${PROBE_PATH}`, {
        method: 'POST',
        redirect: 'manual',   // PC 밖으로 튀는 리다이렉트를 따라가지 않는다
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ action: PROBE_ACTION }),   // start/stop이 아닌 값 — 상태 변화 없음
        signal: ac.signal,
      })
    } catch (e) {
      if (ac.signal.aborted || (e && (e.name === 'AbortError' || e.name === 'TimeoutError'))) {
        return set({ reachable: false, authOk: null, code: 'gems_upstream_timeout', error: '집 PC 응답이 시간 안에 오지 않았습니다' }, t)
      }
      return set({ reachable: false, authOk: null, code: 'gems_upstream_unreachable', error: '집 PC에 연결하지 못했습니다' }, t)
    } finally {
      clearTimeout(timer)
    }
    try { await res.text?.() } catch {}
    return set(interpretProbeStatus(res.status), t)
  }

  // 캐시가 남았으면 그대로, 아니면 한 번만 확인한다(동시 요청은 같은 약속을 기다린다).
  async function check() {
    if (!base) return view(unconfigured())
    const t = now()
    if (cached && ttl > 0 && t - cached.checkedAt < ttl) return view(cached)
    if (!inflight) {
      inflight = probeOnce()
        .catch(() => set({ reachable: false, authOk: null, code: 'gems_upstream_error', error: '게이트웨이 상태를 확인하지 못했습니다' }, now()))
        .finally(() => { inflight = null })
    }
    return view(await inflight)
  }

  // POST /api/gems/control 결과 반영. ok=true면 「닿았고 인증도 통과」. 실패는 code로 가른다.
  function observeControl({ ok = false, code = null, error = null, status = null } = {}) {
    if (!base) return view(unconfigured())
    const t = now()
    if (ok) return view(set({ reachable: true, authOk: true, code: null, error: null }, t))
    if (code === 'gems_upstream_auth') return view(set({ reachable: true, authOk: false, code, error: error || '집 PC 인증에 실패했습니다(업스트림 열쇠 확인)' }, t))
    if (code === 'gems_upstream_timeout') return view(set({ reachable: false, authOk: null, code, error: error || '집 PC 응답이 시간 안에 오지 않았습니다' }, t))
    if (code === 'gems_upstream_unreachable') return view(set({ reachable: false, authOk: null, code, error: error || '집 PC에 연결하지 못했습니다' }, t))
    if (['gems_upstream_error', 'gems_upstream_invalid', 'gems_upstream_too_large'].includes(code)) {
      return view(set({ reachable: true, authOk: null, code, error: error || (status ? `집 PC 오류(${status})` : '집 PC 오류') }, t))
    }
    return cached ? view(cached) : null   // 모르는 코드(로컬 검증 오류 등)는 상태를 바꾸지 않는다
  }

  return {
    get configured() { return !!base },
    get timeoutMs() { return timeout },
    get cacheTtlMs() { return ttl },
    get probePath() { return PROBE_PATH },
    check, observeControl,
    version: GATEWAY_STATUS_VERSION,
  }
}
