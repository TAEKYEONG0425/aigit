// 피클 남은 한도(12-10): 피클 앱이 보내는 사용량(usage) 이벤트의 CreditUsage로 「남은 한도 %」를 계산한다.
// 피클 서버를 새로 부르지 않는다 — 다리(pickle-bridge.mjs)가 이미 열어 둔 이벤트 줄기(GET /api/events)의
// usage 이벤트(kind 'credits' / 'plan')만 쓴다. startSession(POST /api/session)은 앱 세션·LiveKit 통화 자리를
// 새로 여는 호출이라 다리에서 부르지 않는다(휴대폰 앱의 다중 기기 세션을 건드릴 수 있음).
// 계산 규칙: allowance가 없거나 0이면 나눗셈을 하지 않는다(NaN·Infinity 금지). 퍼센트는 0~100 정수로 자른다.
// tickets / ticket_credits(12-10 링콩 연동): 있으면 숫자일 때만 담는다. 문자열 숫자는 받고, 그 밖의 값은 null.
// usedPct는 remainingPct에서 바로 계산한다(usedPct = 100 - remainingPct). remainingPct를 모르면 usedPct도 null.
const num = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v === 'string' && v.trim() !== '') { const n = Number(v); return Number.isFinite(n) ? n : null }
  return null
}
const pct = (n) => Math.max(0, Math.min(100, Math.round(n)))
const nonNeg = (n) => (n === null ? null : Math.max(0, n))

// CreditUsage(또는 plan 이벤트의 credits) → 화면·서버가 쓰는 quota. 쓸 수 있는 숫자가 없으면 null(가짜 숫자를 만들지 않는다)
export function quotaOf(usage, now = Date.now()) {
  if (!usage || typeof usage !== 'object' || Array.isArray(usage)) return null
  const allowance = nonNeg(num(usage.allowance))
  const used = nonNeg(num(usage.used))
  let remaining = nonNeg(num(usage.remaining))
  if (remaining === null && allowance !== null && used !== null) remaining = Math.max(0, allowance - used)
  const exhausted = typeof usage.exhausted === 'boolean' ? usage.exhausted : remaining !== null && remaining <= 0
  let remainingPct = remaining !== null && allowance !== null && allowance > 0 ? pct((remaining / allowance) * 100) : null
  if (exhausted) remainingPct = 0   // 다 쓴 것으로 왔으면 남은 숫자가 있어도 소진으로 본다(화면이 강조한다)
  if (remainingPct === null && allowance === null && used === null && remaining === null) return null
  const tickets = nonNeg(num(usage.tickets))   // 남은 티켓 수(초기화 티켓 등). 없거나 숫자가 아니면 null
  const ticketCredits = nonNeg(num(usage.ticket_credits))   // 티켓이 대신해 줄 크레딧 양. 없거나 숫자가 아니면 null
  const resetAt = typeof usage.reset_at === 'string' && usage.reset_at.trim() ? usage.reset_at.trim().slice(0, 40) : null
  return { remainingPct, usedPct: remainingPct === null ? null : 100 - remainingPct, remaining, allowance, used, tickets, ticketCredits, exhausted, resetAt, updatedAt: new Date(now).toISOString() }
}

// 서버가 다리에서 받은(또는 파일에서 읽은) quota를 다시 검사한다. 숫자가 하나도 없으면 null(저장하지 않는다).
// 토큰·세션 값은 담지 않는다 — 허용한 숫자·참거짓·짧은 문자열만 남긴다.
export function cleanQuota(q, now = Date.now()) {
  if (!q || typeof q !== 'object' || Array.isArray(q)) return null
  const remainingPct = num(q.remainingPct)
  const allowance = nonNeg(num(q.allowance))
  const used = nonNeg(num(q.used))
  const remaining = nonNeg(num(q.remaining))
  if (remainingPct === null && allowance === null && used === null && remaining === null) return null
  const at = typeof q.updatedAt === 'string' && !Number.isNaN(Date.parse(q.updatedAt)) ? q.updatedAt : new Date(now).toISOString()
  const resetAt = typeof q.resetAt === 'string' && q.resetAt.trim() ? q.resetAt.trim().slice(0, 40) : null
  const remPct = remainingPct === null ? null : Math.max(0, Math.min(100, Math.round(remainingPct)))
  return {
    remainingPct: remPct,
    usedPct: remPct === null ? null : 100 - remPct,   // 받은 값(usedPct)을 믿지 않고 remainingPct에서 다시 센다
    remaining,
    allowance,
    used,
    tickets: nonNeg(num(q.tickets)),
    ticketCredits: nonNeg(num(q.ticketCredits ?? q.ticket_credits)),
    exhausted: typeof q.exhausted === 'boolean' ? q.exhausted : remaining !== null && remaining <= 0,
    resetAt,
    updatedAt: at,
  }
}
