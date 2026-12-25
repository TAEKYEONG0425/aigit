// GEMS 시장 심리 라이브 확인(12-25): 공개 자료원(CNN·Yahoo·네이버증권·Google News)에 실제로 닿는지
// `node scripts/check-market-sentiment.mjs [symbols]` 로 한 번 불러 요약을 찍는다. 열쇠 필요 없음(서버 밖 직접 조회).
import { createMarketSentiment, CACHE_TTL_SEC } from '../gems-market-sentiment.mjs'

const symbols = process.argv[2] || '490470'
const m = createMarketSentiment()
const t0 = Date.now()
const r = await m.get({ symbols })
const ms = Date.now() - t0

const ind = Object.fromEntries(r.indicators.map((x) => [x.key, `${x.value} [${x.signal}]`]))
const summary = {
  elapsedMs: ms,
  ok: r.ok,
  updatedAt: r.updatedAt,
  cacheTtlSec: r.cacheTtlSec,
  us: r.fearGreed.us,
  kr: r.fearGreed.kr,
  verdict: r.verdict,
  indicators: ind,
  news: { tone: r.news.tone, toneLabel: r.news.toneLabel, items: r.news.items.length, summary: r.news.summary },
  watchlist: r.watchlist,
}
console.log(JSON.stringify(summary, null, 2))

const checks = [
  ['cacheTtlSec=300', r.cacheTtlSec === CACHE_TTL_SEC],
  ['fearGreed.us 조회됨', r.fearGreed.us.source === 'CNN Fear & Greed'],
  ['KR 합성 조회됨', /KOSPI·USD\/KRW·VIX 합성(?! \()/.test(r.fearGreed.kr.source) || r.fearGreed.kr.source === 'KOSPI·USD/KRW·VIX 합성'],
  ['지표 4종', r.indicators.length === 4 && r.indicators.every((x) => x.value !== '확인 불가')],
  ['뉴스 헤드라인', r.news.items.length > 0],
  ['관심종목 시세', r.watchlist.every((x) => x.price > 0 && x.signal !== 'unknown')],
]
for (const [name, pass] of checks) console.log(`${pass ? 'PASS' : 'FAIL'} ${name}`)
process.exit(checks.every(([, pass]) => pass) ? 0 : 1)
