// 피클 남은 한도(12-10): 피클 서버가 주는 CreditUsage에서 「남은 한도 %」를 계산한다.
// 값은 두 길로 온다 — ①다리(pickle-bridge.mjs)가 시작할 때·2분마다 부르는 POST /api/session의 credits
//  ②다리가 열어 둔 이벤트 줄기(GET /api/events)의 usage 이벤트(kind 'credits' / 'plan').
// 계산식은 공식 피클 앱과 같다(vendor/openpickle의 원본 Rust profile.rs, used_percent):
//   usedPct      = allowance > 0 ? clamp(floor((allowance - remaining) * 100 / allowance), 0, 100) : null
//   remainingPct = usedPct === null ? null : 100 - usedPct
//   exhausted === true → usedPct 100, remainingPct 0
// 공식 앱(UsageSnapshot::from_credits)도 allowance·remaining 두 값만 쓰고 bonus는 퍼센트에 넣지 않는다.
//  → bonus(보너스 한도)는 quota에 숫자로만 함께 담고 계산에는 넣지 않는다(서버가 주는 remaining을 그대로 쓴다).
// 퍼센트를 모르면(allowance가 없거나 0) 만들지 않는다(NaN·Infinity 금지). 퍼센트는 0~100 정수.
// tickets / ticket_credits(12-10 링콩 연동): 숫자일 때만 담는다. 문자열 숫자는 받고, 그 밖의 값은 null.
const num = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v === 'string' && v.trim() !== '') { const n = Number(v); return Number.isFinite(n) ? n : null }
  return null
}
const clampPct = (n) => Math.max(0, Math.min(100, Math.round(n)))
const nonNeg = (n) => (n === null ? null : Math.max(0, n))

// 공식 앱과 같은 퍼센트. allowance·remaining만 본다(bonus는 넣지 않는다).
// 공식은 used를 0~allowance로 자른 뒤 정수 나눗셈(버림)한다 → 반올림하지 않는다(예: 2/3 사용 = 66%)
export function pctOf(allowance, remaining, exhausted) {
  if (exhausted === true) return { usedPct: 100, remainingPct: 0 }
  if (allowance === null || remaining === null || allowance <= 0) return { usedPct: null, remainingPct: null }
  const used = Math.max(0, Math.min(allowance, allowance - remaining))   // 보너스로 남은 값이 allowance보다 커도 0% 쪽으로 자른다
  const usedPct = Math.max(0, Math.min(100, Math.floor((used * 100) / allowance)))
  return { usedPct, remainingPct: 100 - usedPct }
}

// CreditUsage(또는 plan 이벤트의 credits) → 화면·서버가 쓰는 quota. 쓸 수 있는 숫자가 없으면 null(가짜 숫자를 만들지 않는다)
export function quotaOf(usage, now = Date.now()) {
  if (!usage || typeof usage !== 'object' || Array.isArray(usage)) return null
  const allowance = nonNeg(num(usage.allowance))
  const used = nonNeg(num(usage.used))
  let remaining = nonNeg(num(usage.remaining))
  if (remaining === null && allowance !== null && used !== null) remaining = Math.max(0, allowance - used)
  const exhausted = typeof usage.exhausted === 'boolean' ? usage.exhausted : remaining !== null && remaining <= 0
  const { usedPct, remainingPct } = pctOf(allowance, remaining, exhausted)
  if (remainingPct === null && allowance === null && used === null && remaining === null) return null
  const tickets = nonNeg(num(usage.tickets))   // 남은 티켓 수(초기화 티켓 등). 없거나 숫자가 아니면 null
  const ticketCredits = nonNeg(num(usage.ticket_credits))   // 티켓이 대신해 줄 크레딧 양. 없거나 숫자가 아니면 null
  const bonus = nonNeg(num(usage.bonus))   // 보너스 한도(참고 값). 퍼센트에는 넣지 않는다(공식 앱과 같다)
  const resetAt = typeof usage.reset_at === 'string' && usage.reset_at.trim() ? usage.reset_at.trim().slice(0, 40) : null
  return { remainingPct, usedPct, remaining, allowance, used, bonus, tickets, ticketCredits, exhausted, resetAt, updatedAt: new Date(now).toISOString() }
}

// 서버가 다리에서 받은(또는 파일에서 읽은) quota를 다시 검사한다. 숫자가 하나도 없으면 null(저장하지 않는다).
// 토큰·세션 값은 담지 않는다 — 허용한 숫자·참거짓·짧은 문자열만 남긴다.
// 퍼센트는 받은 usedPct를 믿지 않고 다시 센다: allowance·remaining이 있으면 공식 식으로, 없으면 받은 remainingPct에서.
export function cleanQuota(q, now = Date.now()) {
  if (!q || typeof q !== 'object' || Array.isArray(q)) return null
  const inPct = num(q.remainingPct)
  const allowance = nonNeg(num(q.allowance))
  const used = nonNeg(num(q.used))
  const remaining = nonNeg(num(q.remaining))
  if (inPct === null && allowance === null && used === null && remaining === null) return null
  const exhausted = typeof q.exhausted === 'boolean' ? q.exhausted : remaining !== null && remaining <= 0
  let { usedPct, remainingPct } = pctOf(allowance, remaining, exhausted)
  if (remainingPct === null && inPct !== null) { remainingPct = clampPct(inPct); usedPct = 100 - remainingPct }
  const at = typeof q.updatedAt === 'string' && !Number.isNaN(Date.parse(q.updatedAt)) ? q.updatedAt : new Date(now).toISOString()
  const resetAt = typeof q.resetAt === 'string' && q.resetAt.trim() ? q.resetAt.trim().slice(0, 40) : null
  return {
    remainingPct,
    usedPct,
    remaining,
    allowance,
    used,
    bonus: nonNeg(num(q.bonus)),
    tickets: nonNeg(num(q.tickets)),
    ticketCredits: nonNeg(num(q.ticketCredits ?? q.ticket_credits)),
    exhausted,
    resetAt,
    updatedAt: at,
  }
}
