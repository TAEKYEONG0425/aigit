// GEMS 시장 심리(12-25): GET /api/gems/market-sentiment — 미국·한국 공포탐욕, 핵심 지표 4종,
// 뉴스 톤, 관심종목(기본 490470), 종합 타이밍 판정. 공개 데이터 직접 조회·5분 캐시·부분 실패 fallback.
// 보는 것: ①등급·RSI·이평·합성 점수·뉴스 톤·기호 목록 순수 함수
// ②모의 자료로 계약 모양(필드 이름·구조)과 값 ③부분 실패(CNN·지수·뉴스·종목·전부 실패)에서도 200 + fallback 표시
// ④5분 캐시 히트·조합별 캐시·동시 요청 한 번·시간 초과 ⑤서버 인증 401·503·405·400, 기존 스냅샷 무회귀
import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'
import http from 'node:http'
import { spawn } from 'node:child_process'
import {
  createMarketSentiment, ratingOfScore, computeRsi14, sma, seriesStats, vixScore, fxScore, kospiScore, krComposite,
  scoreHeadlineTone, summarizeNews, parseSymbols, parseRssItems, watchItem, failedWatchItem,
  CACHE_TTL_SEC, DEFAULT_SYMBOLS, MAX_SYMBOLS, DEFAULT_TIMEOUT_MS, SOURCES,
} from '../gems-market-sentiment.mjs'

const MOCK = 'https://mock.test'
const URLS = {
  cnnUrl: `${MOCK}/cnn`,
  yahooBase: `${MOCK}/yahoo/`,
  naverQuoteBase: `${MOCK}/stock/`,
  naverHistoryUrl: `${MOCK}/siseJson`,
  newsUrl: `${MOCK}/rss`,
}

// ── 모의 자료 ────────────────────────────────────────────────────────────────
const KS_BASE = Array.from({ length: 90 }, (_, i) => 5000 + i * 3 - (i % 5 === 0 ? 45 : 0))     // 상승 추세·RSI 60
const KS_BULL = Array.from({ length: 90 }, (_, i) => 4800 + i * 5 - (i % 4 === 0 ? 30 : 0))     // 강한 상승
const KS_BEAR = Array.from({ length: 90 }, (_, i) => 6000 - i * 8 + (i % 5 === 0 ? 60 : 0))     // 하락 추세
const VIX_BASE = Array.from({ length: 80 }, (_, i) => (i < 79 ? 16 + (i % 3) * 0.5 : 14.8))     // 14.82 안정
const VIX_CALM = Array.from({ length: 80 }, (_, i) => (i < 79 ? 14 + (i % 3) * 0.5 : 11))       // 11.0
const VIX_PANIC = Array.from({ length: 80 }, (_, i) => (i < 79 ? 20 + (i % 3) : 40))            // 40 공포
const FX_BASE = Array.from({ length: 90 }, (_, i) => (i < 70 ? 1320 + (i % 5) : 1320 + (i - 70) * 1.5))      // 20일 +1.85% 원화 약세
const FX_STRONG = Array.from({ length: 90 }, (_, i) => (i < 70 ? 1350 : 1350 - (i - 70) * 2.7))  // 20일 -1.8% 원화 강세
const H490 = Array.from({ length: 70 }, (_, i) => 14966 + i * 16 - (i % 5 === 0 ? 200 : 0))      // 마지막 16070·정배열·RSI 61.5
const H005 = Array.from({ length: 70 }, (_, i) => 201150 - i * 250 + (i % 5 === 0 ? 3000 : 0))   // 마지막 183900·역배열
const AAPL = Array.from({ length: 70 }, (_, i) => 300 + i * 0.5 - (i % 4 === 0 ? 4 : 0))

function siseText(closes) {
  const t0 = Date.UTC(2026, 6, 1)
  const rows = closes.map((c, i) => {
    const d = new Date(t0 + i * 86400e3)
    const ymd = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`
    return `["${ymd}", ${c}, ${c + 5}, ${c - 5}, ${c}, 12345, 1.0]`
  })
  return `\n [['날짜', '시가', '고가', '저가', '종가', '거래량', '외국인소진율'],\n${rows.join(',\n\t\t\n')}\n]\n`
}

function yahooPayload(symbol, closes, name = symbol) {
  const last = closes[closes.length - 1]
  return {
    chart: {
      result: [{
        meta: { symbol, shortName: name, longName: name, regularMarketPrice: last, regularMarketChangePercent: 0.5 },
        timestamp: closes.map((_, i) => 1700000000 + i * 86400),
        indicators: { quote: [{ close: closes }] },
      }],
      error: null,
    },
  }
}

const NEWS_GOOD = [
  ['코스피, 0.44% 상승 마감…5,246선 - 연합뉴스', 'https://news.test/1'],
  ['외국인 순매수·반도체 강세에 코스피 훈풍 - 한국경제', 'https://news.test/2'],
  ['현대차 급등, 코스피 사상 최대 돌파 - 매일경제', 'https://news.test/3'],
  ['코스피 2% 하락…환율 우려 확산 - 조선일보', 'https://news.test/4'],
  ['증권사들, 내년 증시 전망 특집 방송 - 디지털데일리', 'https://news.test/5'],
  ['코스피 마감 시황 - 연합인포맥스', 'https://news.test/6'],
]
const rssXml = (items) => `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>뉴스</title>${items.map(([t, u]) => `<item><title>${t}</title><link>${u}</link><pubDate>Fri, 25 Dec 2026 01:00:00 GMT</pubDate></item>`).join('')}</channel></rss>`

function baseData() {
  return {
    cnn: { fear_and_greed: { score: 54.2857, rating: 'neutral', timestamp: '2026-12-24T23:59:55+00:00', previous_close: 48.7 } },
    yahoo: { '^VIX': VIX_BASE, '^KS11': KS_BASE, 'KRW=X': FX_BASE, AAPL },
    yahooNames: { AAPL: 'Apple Inc.' },
    quotes: {
      '490470': { stockName: '세미파이브', closePrice: '16,070', compareToPreviousClosePrice: '-30', fluctuationsRatio: '-0.19' },
      '005930': { stockName: '삼성전자', closePrice: '183,900', compareToPreviousClosePrice: '3,100', fluctuationsRatio: '1.71' },
    },
    histories: { '490470': H490, '005930': H005 },
    rss: rssXml(NEWS_GOOD),
  }
}

// 주소(모의 서버 공통) → 어떤 자료인지
function routeOf(u, data) {
  const p = u.pathname
  if (p === '/cnn') return { key: 'cnn', body: JSON.stringify(data.cnn), ct: 'application/json' }
  if (p.startsWith('/yahoo/')) {
    const sym = decodeURIComponent(p.slice('/yahoo/'.length))
    const k = sym === '^VIX' ? 'vix' : sym === '^KS11' ? 'kospi' : sym === 'KRW=X' ? 'fx' : `yahoo:${sym}`
    const closes = data.yahoo?.[sym]
    if (!closes) return { key: k, status: 404, body: '{}', ct: 'application/json' }
    return { key: k, body: JSON.stringify(yahooPayload(sym, closes, data.yahooNames?.[sym] || sym)), ct: 'application/json' }
  }
  if (p.startsWith('/stock/')) {
    const code = decodeURIComponent(p.split('/')[2] || '')
    const q = data.quotes?.[code]
    return q ? { key: `quote:${code}`, body: JSON.stringify(q), ct: 'application/json' } : { key: `quote:${code}`, status: 404, body: '{}', ct: 'application/json' }
  }
  if (p === '/siseJson') {
    const code = u.searchParams.get('symbol') || ''
    const h = data.histories?.[code]
    return h ? { key: `history:${code}`, body: siseText(h), ct: 'text/plain; charset=utf-8' } : { key: `history:${code}`, status: 404, body: '', ct: 'text/plain' }
  }
  if (p === '/rss') return { key: 'news', body: data.rss, ct: 'application/rss+xml' }
  return { key: 'unknown', status: 404, body: '{}', ct: 'application/json' }
}

function makeFetcher(data, { fail = [], delayMs = 0 } = {}) {
  const failSet = new Set(fail)
  const calls = []
  const fetchImpl = async (url, opts) => {
    const u = new URL(String(url))
    const r = routeOf(u, data)
    calls.push(r.key)
    if (delayMs) await new Promise((k) => setTimeout(k, delayMs))
    if (failSet.has(r.key) || failSet.has(r.key.split(':')[0])) return new Response('fail', { status: 503 })
    return new Response(r.body, { status: r.status || 200, headers: { 'content-type': r.ct || 'application/json' } })
  }
  return { fetchImpl, calls }
}

const mk = (data, opts = {}) => {
  const { fetchImpl, calls } = makeFetcher(data, opts)
  const clock = { t: Date.parse('2026-12-25T02:00:00Z') }
  const m = createMarketSentiment({ ...URLS, fetchImpl, now: () => clock.t, ...(opts.sentiment || {}) })
  return { m, calls, clock }
}
const count = (calls, key) => calls.filter((k) => k === key).length

// ── ① 순수 함수 ──────────────────────────────────────────────────────────────
test('등급: 점수 경계(25·45·56·76)와 모르는 값', () => {
  assert.deepEqual(ratingOfScore(0), { rating: 'extreme fear', label: '극단적 공포' })
  assert.equal(ratingOfScore(24.9).rating, 'extreme fear')
  assert.equal(ratingOfScore(25).rating, 'fear')
  assert.equal(ratingOfScore(44.9).rating, 'fear')
  assert.equal(ratingOfScore(45).rating, 'neutral')
  assert.equal(ratingOfScore(55).rating, 'neutral')
  assert.equal(ratingOfScore(55.9).rating, 'neutral')
  assert.equal(ratingOfScore(56).rating, 'greed')
  assert.equal(ratingOfScore(75).rating, 'greed')
  assert.equal(ratingOfScore(75.9).rating, 'greed')
  assert.equal(ratingOfScore(76).rating, 'extreme greed')
  assert.equal(ratingOfScore(100).label, '극단적 탐욕')
  assert.deepEqual(ratingOfScore(NaN), { rating: 'unknown', label: '자료 없음' })
  assert.equal(ratingOfScore(null).rating, 'unknown')
})

test('RSI(14): Wilder 표준값과 상승·하락·보합 극단', () => {
  const wilder = [44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.10, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61, 46.28, 46.28]
  assert.ok(Math.abs(computeRsi14(wilder) - 70.4641) < 0.01)   // 고전 Wilder 예제 첫 값 70.46
  assert.equal(computeRsi14(Array.from({ length: 20 }, (_, i) => 100 + i)), 100)
  assert.equal(computeRsi14(Array.from({ length: 20 }, (_, i) => 200 - i)), 0)
  assert.equal(computeRsi14(Array(20).fill(50)), 50)
  assert.equal(computeRsi14(wilder.slice(0, 14)), null)        // 15개 미만
  assert.equal(computeRsi14([]), null)
  assert.equal(computeRsi14(null), null)
})

test('SMA·시리즈 통계: 이평선·등락률·부족한 자료', () => {
  assert.equal(sma([1, 2, 3, 4, 5], 3), 4)
  assert.equal(sma([1, 2], 3), null)
  assert.equal(sma(null, 3), null)
  const s = seriesStats(Array.from({ length: 70 }, (_, i) => 100 + i))
  assert.equal(s.price, 169)
  assert.ok(Math.abs(s.change20dPct - ((169 - 149) / 149) * 100) < 1e-9)
  assert.equal(s.sma20, 159.5)
  assert.equal(s.sma60, 139.5)
  assert.equal(s.rsi14, 100)
  assert.equal(seriesStats([100]), null)
  assert.equal(seriesStats([]), null)
})

test('합성 점수: VIX·환율·코스피 성분과 가중 평균(자료 있는 것만 재정규화)', () => {
  assert.equal(vixScore(10), 100)
  assert.equal(vixScore(20), 65)
  assert.equal(vixScore(40), 0)
  assert.equal(vixScore(5), 100)
  assert.equal(vixScore(NaN), null)
  assert.equal(fxScore(0), 50)
  assert.equal(fxScore(2), 34)
  assert.equal(fxScore(-2), 66)
  assert.equal(fxScore(null), null)
  assert.equal(kospiScore(0, 0), 50)
  assert.ok(kospiScore(1, 2) > 50)
  assert.equal(kospiScore(null), null)
  assert.equal(krComposite({ kospi: 50, fx: 50, vix: 50 }), 50)
  assert.equal(krComposite({ kospi: 80 }), 80)
  assert.equal(krComposite({ kospi: 60, vix: 40 }), 52)        // (0.45*60 + 0.30*40) / 0.75 = 52
  assert.equal(krComposite({}), null)
})

test('뉴스 톤: 키워드 사전·매체명 제외·집계 규칙', () => {
  assert.equal(scoreHeadlineTone('코스피, 0.44% 상승 마감 - 연합뉴스').tone, 'positive')
  assert.equal(scoreHeadlineTone('코스피 2% 급락…우려 확산').tone, 'negative')
  assert.equal(scoreHeadlineTone('코스피 마감 시황').tone, 'neutral')
  assert.equal(scoreHeadlineTone('코스피 상승 - 하락일보').tone, 'positive')   // 매체 이름의 '하락'은 세지 않는다
  const good = summarizeNews(NEWS_GOOD.map(([title, url]) => ({ title, url })))
  assert.equal(good.tone, 'positive')
  assert.equal(good.toneLabel, '긍정적')
  assert.equal(good.items.length, 6)
  assert.deepEqual(Object.keys(good.items[0]), ['title', 'url', 'tone'])
  assert.match(good.summary, /긍정 3·부정 1·중립 2/)
  const bad = summarizeNews(Array.from({ length: 12 }, (_, i) => ({ title: `코스피 하락 우려 ${i}`, url: `u${i}` })))
  assert.equal(bad.tone, 'negative')
  assert.equal(bad.items.length, 10)                            // 최대 10건
  assert.equal(summarizeNews([]), null)
  assert.equal(summarizeNews([{ title: '  ' }]), null)
})

test('RSS 파싱: 엔티티·CDATA·개수 제한', () => {
  const xml = `<rss><channel><item><title><![CDATA[코스피 &quot;상승&quot;]]></title><link>https://a/1</link></item><item><title>환율 &amp; 금리 우려</title><link>https://a/2</link></item></channel></rss>`
  const items = parseRssItems(xml, 10)
  assert.equal(items.length, 2)
  assert.equal(items[0].title, '코스피 "상승"')
  assert.equal(items[0].url, 'https://a/1')
  assert.equal(items[1].title, '환율 & 금리 우려')
  assert.equal(parseRssItems(xml, 1).length, 1)
  assert.deepEqual(parseRssItems('not xml'), [])
})

test('기호 목록: 기본 490470·쉼표 구분·대문자·중복 제거·잘못된 값 거르기·최대 10개', () => {
  assert.deepEqual(parseSymbols(undefined), [...DEFAULT_SYMBOLS])
  assert.deepEqual(parseSymbols(''), ['490470'])
  assert.deepEqual(parseSymbols('  , ,'), ['490470'])
  assert.deepEqual(parseSymbols('490470, 005930,490470'), ['490470', '005930'])
  assert.deepEqual(parseSymbols('aapl'), ['AAPL'])
  assert.deepEqual(parseSymbols('^gspc,BRK-B,KRW=X'), ['^GSPC', 'BRK-B', 'KRW=X'])
  assert.deepEqual(parseSymbols(['005930', 'AAPL']), ['005930', 'AAPL'])
  assert.deepEqual(parseSymbols('<script>,12345,abcdefghijklmnop,AAPL'), ['AAPL'])
  const many = Array.from({ length: 15 }, (_, i) => `00${String(i).padStart(4, '0')}`).join(',')
  assert.equal(parseSymbols(many).length, MAX_SYMBOLS)
})

test('종목 한 줄: 정배열·역배열·과열·자료 부족', () => {
  const good = watchItem('490470', '세미파이브', { price: 16070, changePct: -0.19, closes: H490 })
  assert.equal(good.name, '세미파이브')
  assert.equal(good.price, 16070)
  assert.equal(good.changePct, -0.19)
  assert.equal(good.rsi14, 61.5)
  assert.equal(good.maStatus, '정배열 (20일선 위)')
  assert.equal(good.signal, 'good')
  const hot = watchItem('X', 'X', { price: 1000, changePct: 1, closes: Array.from({ length: 70 }, (_, i) => 1000 + i * 10) })
  assert.equal(hot.signal, 'caution')                          // RSI 100 과열
  const few = watchItem('Y', 'Y', { price: 100, changePct: 0, closes: [90, 95, 100] })
  assert.equal(few.maStatus, '데이터 없음')
  assert.equal(few.signal, 'unknown')
  assert.equal(few.rsi14, 0)
  assert.deepEqual(watchItem('Z', 'Z', {}), failedWatchItem('Z'))
  assert.equal(failedWatchItem('490470').name, '세미파이브')   // 기본 종목 이름은 실패해도 안다
  assert.equal(failedWatchItem('005930').name, '005930')
})

// ── ② 모의 자료로 계약 모양·값 ────────────────────────────────────────────────
test('계약 모양: 고정 JSON 계약의 필드 이름·구조와 값(기본 490470)', async () => {
  const { m } = mk(baseData())
  const r = await m.get({})
  assert.deepEqual(Object.keys(r), ['ok', 'updatedAt', 'fearGreed', 'verdict', 'indicators', 'news', 'watchlist', 'cacheTtlSec'])
  assert.equal(r.ok, true)
  assert.ok(!Number.isNaN(Date.parse(r.updatedAt)))
  assert.equal(r.cacheTtlSec, 300)
  assert.equal(r.updatedAt, '2026-12-25T02:00:00.000Z')

  assert.deepEqual(Object.keys(r.fearGreed), ['us', 'kr'])
  for (const k of ['us', 'kr']) assert.deepEqual(Object.keys(r.fearGreed[k]), ['score', 'label', 'rating', 'source'])
  assert.equal(r.fearGreed.us.score, 54.3)                     // CNN 54.2857 → 54.3
  assert.equal(r.fearGreed.us.rating, 'neutral')
  assert.equal(r.fearGreed.us.label, '중립')
  assert.equal(r.fearGreed.us.source, 'CNN Fear & Greed')
  assert.ok(r.fearGreed.kr.score > 0 && r.fearGreed.kr.score < 100)
  assert.match(r.fearGreed.kr.source, /KOSPI·USD\/KRW·VIX 합성/)

  assert.deepEqual(Object.keys(r.verdict), ['score', 'action', 'label', 'reason'])
  assert.ok(['buy', 'watch', 'caution'].includes(r.verdict.action))
  assert.equal(r.verdict.action, 'watch')                      // 기본 자료는 혼조 → 관망
  assert.equal(r.verdict.label, '관망')
  assert.match(r.verdict.reason, /미국 54\.3\(중립\)/)
  assert.match(r.verdict.reason, /VIX 14\.80/)

  assert.deepEqual(r.indicators.map((x) => x.key), ['vix', 'usdkrw', 'ma_trend', 'rsi'])
  for (const ind of r.indicators) {
    assert.deepEqual(Object.keys(ind), ['key', 'label', 'value', 'signal', 'note'])
    assert.ok(['good', 'neutral', 'caution'].includes(ind.signal), ind.key)
    assert.equal(typeof ind.value, 'string')
  }
  const byKey = Object.fromEntries(r.indicators.map((x) => [x.key, x]))
  assert.equal(byKey.vix.value, '14.80')
  assert.equal(byKey.vix.signal, 'good')
  assert.equal(byKey.usdkrw.value, '1348.50원')
  assert.equal(byKey.usdkrw.signal, 'caution')                 // 20일 +1.85%
  assert.equal(byKey.ma_trend.value, '정배열 (20일선 위)')
  assert.equal(byKey.ma_trend.signal, 'good')
  assert.equal(byKey.rsi.value, '60.0')
  assert.equal(byKey.rsi.signal, 'neutral')

  assert.deepEqual(Object.keys(r.news), ['tone', 'toneLabel', 'summary', 'items'])
  assert.equal(r.news.tone, 'positive')
  assert.equal(r.news.toneLabel, '긍정적')
  assert.equal(r.news.items.length, 6)
  for (const it of r.news.items) {
    assert.deepEqual(Object.keys(it), ['title', 'url', 'tone'])
    assert.ok(['positive', 'neutral', 'negative'].includes(it.tone))
  }

  assert.equal(r.watchlist.length, 1)
  assert.deepEqual(Object.keys(r.watchlist[0]), ['symbol', 'name', 'price', 'changePct', 'rsi14', 'maStatus', 'signal'])
  assert.deepEqual(r.watchlist[0], { symbol: '490470', name: '세미파이브', price: 16070, changePct: -0.19, rsi14: 61.5, maStatus: '정배열 (20일선 위)', signal: 'good' })
})

test('강세 자료 → verdict buy, 약세 자료 → verdict caution', async () => {
  const bull = baseData()
  bull.cnn = { fear_and_greed: { score: 80, rating: 'greed' } }
  bull.yahoo['^VIX'] = VIX_CALM
  bull.yahoo['^KS11'] = KS_BULL
  bull.yahoo['KRW=X'] = FX_STRONG
  const { m: m1 } = mk(bull)
  const r1 = await m1.get({})
  assert.equal(r1.verdict.action, 'buy')
  assert.equal(r1.verdict.label, '매수 적기')
  assert.ok(r1.verdict.score >= 65)

  const bear = baseData()
  bear.cnn = { fear_and_greed: { score: 12, rating: 'extreme fear' } }
  bear.yahoo['^VIX'] = VIX_PANIC
  bear.yahoo['^KS11'] = KS_BEAR
  bear.yahoo['KRW=X'] = Array.from({ length: 90 }, (_, i) => (i < 70 ? 1300 : 1300 + (i - 70) * 3.5))   // 환율 +3.8%
  const { m: m2 } = mk(bear)
  const r2 = await m2.get({})
  assert.equal(r2.verdict.action, 'caution')
  assert.equal(r2.fearGreed.us.rating, 'extreme fear')
  assert.equal(r2.indicators.find((x) => x.key === 'vix').signal, 'caution')
})

test('symbols 여러 종목·다른 종목: 순서 유지, 국내(네이버)·해외(야후) 모두', async () => {
  const { m } = mk(baseData())
  const r = await m.get({ symbols: '005930, aapl , 490470' })
  assert.deepEqual(r.watchlist.map((x) => x.symbol), ['005930', 'AAPL', '490470'])
  assert.equal(r.watchlist[0].name, '삼성전자')
  assert.equal(r.watchlist[0].price, 183900)
  assert.equal(r.watchlist[0].changePct, 1.71)
  assert.equal(r.watchlist[0].maStatus, '역배열 (20일선 아래)')
  assert.equal(r.watchlist[0].signal, 'caution')
  assert.equal(r.watchlist[1].name, 'Apple Inc.')
  assert.equal(r.watchlist[1].price, AAPL[AAPL.length - 1])
  assert.equal(r.watchlist[2].name, '세미파이브')
})

test('부분 실패: CNN 실패 → VIX 기반 대체 추정, 나머지는 그대로 200', async () => {
  const { m } = mk(baseData(), { fail: ['cnn'] })
  const r = await m.get({})
  assert.equal(r.ok, true)
  assert.match(r.fearGreed.us.source, /VIX 기반 대체 추정/)
  assert.equal(r.fearGreed.us.score, 83.2)                    // vixScore(14.8) = 100 - 3.5*4.8
  assert.equal(r.fearGreed.us.label, '극단적 탐욕')
  assert.equal(r.fearGreed.us.rating, 'extreme greed')
  assert.ok(r.fearGreed.kr.score > 0)
  assert.equal(r.indicators.find((x) => x.key === 'vix').value, '14.80')
  assert.equal(r.watchlist[0].price, 16070)
  assert.equal(r.news.items.length, 6)
})

test('부분 실패: 코스피 지수 실패 → ma_trend·rsi 확인 불가, kr 합성은 2/3 지표', async () => {
  const { m } = mk(baseData(), { fail: ['kospi'] })
  const r = await m.get({})
  assert.equal(r.ok, true)
  const byKey = Object.fromEntries(r.indicators.map((x) => [x.key, x]))
  assert.equal(byKey.ma_trend.value, '확인 불가')
  assert.equal(byKey.ma_trend.signal, 'neutral')
  assert.equal(byKey.rsi.value, '확인 불가')
  assert.equal(byKey.vix.value, '14.80')
  assert.equal(byKey.usdkrw.value, '1348.50원')
  assert.match(r.fearGreed.kr.source, /2\/3 지표/)
  assert.ok(r.verdict.action === 'watch' || r.verdict.action === 'caution')
  assert.ok(!r.verdict.reason.includes('코스피 20일선'))
})

test('부분 실패: 뉴스 실패 → 중립·빈 목록, 나머지 정상', async () => {
  const { m } = mk(baseData(), { fail: ['news'] })
  const r = await m.get({})
  assert.equal(r.ok, true)
  assert.deepEqual(r.news, { tone: 'neutral', toneLabel: '중립', summary: '뉴스 헤드라인을 불러오지 못해 톤을 판정하지 못했습니다.', items: [] })
  assert.equal(r.fearGreed.us.score, 54.3)
  assert.equal(r.watchlist[0].signal, 'good')
})

test('부분 실패: 종목 하나 실패 → 그 종목만 unknown, 다른 종목은 정상', async () => {
  const { m } = mk(baseData(), { fail: ['quote:005930', 'history:005930'] })
  const r = await m.get({ symbols: '490470,005930' })
  assert.equal(r.ok, true)
  assert.deepEqual(r.watchlist[1], { symbol: '005930', name: '005930', price: 0, changePct: 0, rsi14: 0, maStatus: '데이터 없음', signal: 'unknown' })
  assert.equal(r.watchlist[0].price, 16070)
  assert.equal(r.watchlist[0].signal, 'good')
})

test('부분 실패: 네이버 실패 → Yahoo .KS/.KQ 대체로 종목을 살린다', async () => {
  const data = baseData()
  data.yahoo['490470.KQ'] = H490
  data.yahooNames['490470.KQ'] = '세미파이브'
  const { m, calls } = mk(data, { fail: ['quote:490470', 'history:490470'] })
  const r = await m.get({})
  assert.equal(r.watchlist[0].price, 16070)
  assert.equal(r.watchlist[0].name, '세미파이브')
  assert.ok(calls.includes('yahoo:490470.KS') && calls.includes('yahoo:490470.KQ'))
})

test('전부 실패(연결 불가) → 500 없이 200, 자료 없음·관망(자료 부족)', async () => {
  const fetchImpl = async () => { throw new Error('network down') }
  const m = createMarketSentiment({ ...URLS, fetchImpl })
  const r = await m.get({})
  assert.equal(r.ok, true)
  assert.equal(r.cacheTtlSec, 300)
  assert.deepEqual(r.fearGreed.us, { score: 50, label: '자료 없음', rating: 'unknown', source: 'CNN Fear & Greed (조회 실패)' })
  assert.equal(r.fearGreed.kr.score, 50)
  assert.equal(r.fearGreed.kr.rating, 'unknown')
  assert.match(r.fearGreed.kr.source, /조회 실패/)
  assert.equal(r.verdict.action, 'watch')
  assert.equal(r.verdict.label, '관망 (자료 부족)')
  assert.match(r.verdict.reason, /불러오지 못해/)
  assert.deepEqual(r.indicators.map((x) => x.value), ['확인 불가', '확인 불가', '확인 불가', '확인 불가'])
  assert.ok(r.indicators.every((x) => x.signal === 'neutral'))
  assert.deepEqual(r.news.items, [])
  assert.deepEqual(r.watchlist[0], { symbol: '490470', name: '세미파이브', price: 0, changePct: 0, rsi14: 0, maStatus: '데이터 없음', signal: 'unknown' })
})

test('자료가 절반도 없으면 점수가 높아도 buy로 단정하지 않는다', async () => {
  const data = baseData()
  data.cnn = { fear_and_greed: { score: 90, rating: 'extreme greed' } }
  const { m } = mk(data, { fail: ['vix', 'kospi', 'fx', 'news', 'quote:490470', 'history:490470'] })
  const r = await m.get({})
  // 남은 것은 CNN(0.25) + 종목 없음 → 가용 가중치 0.25 < 0.5
  assert.notEqual(r.verdict.action, 'buy')
  assert.equal(r.verdict.label, '관망 (자료 부족)')
  assert.match(r.verdict.reason, /판단 신뢰도가 낮습니다/)
})

// ── ③ 캐시·동시 요청·시간 초과 ────────────────────────────────────────────────
test('5분 캐시: 같은 symbols 재요청은 외부를 다시 부르지 않고, 300초가 지나면 다시 부른다', async () => {
  const { m, calls, clock } = mk(baseData())
  const r1 = await m.get({})
  const callsAfter1 = calls.length
  assert.equal(count(calls, 'cnn'), 1)
  assert.equal(count(calls, 'kospi'), 1)
  assert.equal(count(calls, 'quote:490470'), 1)

  clock.t += 299_000
  const r2 = await m.get({})
  assert.equal(calls.length, callsAfter1)                      // 캐시 히트
  assert.deepEqual(r2, r1)
  assert.equal(r2.updatedAt, r1.updatedAt)

  clock.t += 2_000                                             // 301초: 만료
  const r3 = await m.get({})
  assert.equal(count(calls, 'cnn'), 2)
  assert.equal(count(calls, 'kospi'), 2)
  assert.notEqual(r3.updatedAt, r1.updatedAt)
  assert.equal(r3.updatedAt, '2026-12-25T02:05:01.000Z')
})

test('symbols 조합별 캐시: 새 조합은 응답만 새로 만들고 시장 지표(공통)는 캐시를 쓴다', async () => {
  const { m, calls } = mk(baseData())
  const a = await m.get({ symbols: '490470' })
  assert.equal(count(calls, 'cnn'), 1)
  const b = await m.get({ symbols: '490470,005930' })
  assert.equal(count(calls, 'cnn'), 1)                         // 공통 지표는 다시 부르지 않음
  assert.equal(count(calls, 'quote:005930'), 1)                // 새 종목만 부름
  assert.equal(count(calls, 'quote:490470'), 1)
  assert.equal(b.watchlist.length, 2)
  const a2 = await m.get({ symbols: '490470' })
  assert.equal(a2.updatedAt, a.updatedAt)                      // 첫 조합 응답도 캐시 그대로
})

test('동시 요청: 같은 조합이 겹쳐 와도 외부 왕복은 한 벌만', async () => {
  const { m, calls } = mk(baseData(), { delayMs: 30 })
  const [a, b, c] = await Promise.all([m.get({}), m.get({}), m.get({ symbols: '490470' })])
  assert.deepEqual(a, b)
  assert.deepEqual(a, c)
  assert.equal(count(calls, 'cnn'), 1)
  assert.equal(count(calls, 'kospi'), 1)
  assert.equal(count(calls, 'quote:490470'), 1)
})

test('시간 초과: 외부가 응답을 끊지 않아도 제한 시간 안에 fallback 응답', async () => {
  const hanging = (url, opts) => new Promise((_, reject) => {
    opts.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
  })
  const m = createMarketSentiment({ ...URLS, fetchImpl: hanging, timeoutMs: 150 })
  const t0 = Date.now()
  const r = await m.get({})
  const ms = Date.now() - t0
  assert.equal(r.ok, true)
  assert.equal(r.verdict.label, '관망 (자료 부족)')
  assert.ok(ms < 2000, `시간 초과가 늦다: ${ms}ms`)
})

test('기본 설정값: TTL 300초 · 기본 종목 490470 · 공개 자료원 주소', () => {
  const m = createMarketSentiment()
  assert.equal(m.cacheTtlSec, CACHE_TTL_SEC)
  assert.equal(m.cacheTtlSec, 300)
  assert.equal(m.ttlSec, 300)
  assert.equal(m.timeoutMs, DEFAULT_TIMEOUT_MS)
  assert.deepEqual([...DEFAULT_SYMBOLS], ['490470'])
  assert.match(SOURCES.cnn, /^https:\/\/production\.dataviz\.cnn\.io\//)
  assert.match(SOURCES.yahoo, /^https:\/\/query1\.finance\.yahoo\.com\/v8\/finance\/chart\/$/)
  assert.match(SOURCES.naverQuote, /^https:\/\/m\.stock\.naver\.com\/api\/stock\/$/)
  assert.match(SOURCES.naverHistory, /^https:\/\/api\.finance\.naver\.com\/siseJson\.naver$/)
  assert.match(SOURCES.news, /^https:\/\/news\.google\.com\/rss\/search\?/)
})

// ── ④ 서버 경로: 인증·메서드·캐시·기존 스냅샷 무회귀 ────────────────────────────
const D = path.resolve(import.meta.dirname, '..'), NODE = process.execPath, PORT = 48998
const B = `http://127.0.0.1:${PORT}`
const RELAY = 'gems-relay-token-0123456789'
const nap = (ms) => new Promise((k) => setTimeout(k, ms))
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aigit-gems-sentiment-'))

let mock = null, mockPort = 0, data = baseData(), serverFail = new Set(), mockCalls = []
const mockUrl = (p) => `http://127.0.0.1:${mockPort}${p}`
const sentimentEnv = () => ({
  GEMS_SENTIMENT_CNN_URL: mockUrl('/cnn'),
  GEMS_SENTIMENT_YAHOO_BASE: mockUrl('/yahoo/'),
  GEMS_SENTIMENT_NAVER_QUOTE_BASE: mockUrl('/stock/'),
  GEMS_SENTIMENT_NAVER_HISTORY_URL: mockUrl('/siseJson'),
  GEMS_SENTIMENT_NEWS_URL: mockUrl('/rss'),
})

let child = null
const stop = () => new Promise((ok) => { if (!child || child.exitCode !== null) { child = null; return ok() } const c = child; child = null; c.once('exit', () => ok()); c.kill('SIGTERM'); setTimeout(() => { try { c.kill('SIGKILL') } catch {} ok() }, 4000) })
async function up(env = {}, home = tmp()) {
  await stop()
  child = spawn(NODE, [path.join(D, 'server.mjs')], {
    env: { ...process.env, AGENTTALK_HOME: home, AGENTTALK_NO_OFFICE: '1', AGENTTALK_NO_AUTOUPDATE: '1', AGENTTALK_PORT: String(PORT), ...env },
    stdio: 'ignore',
  })
  for (let i = 0; i < 80; i++) { try { await fetch(B + '/api/hello'); return home } catch { await nap(100) } }
  throw new Error('서버가 뜨지 않았습니다')
}
async function call(p, { method = 'GET', headers = {}, body } = {}) {
  const h = { ...headers }
  let b
  if (body !== undefined) { h['content-type'] = 'application/json'; b = JSON.stringify(body) }
  const r = await fetch(`${B}${p}`, { method, headers: h, body: b })
  const text = await r.text()
  let j = null; try { j = JSON.parse(text) } catch {}
  return { s: r.status, j, text }
}
const baseEnv = () => ({ GEMS_RELAY_TOKEN: RELAY, ...sentimentEnv() })
const bearer = (t) => ({ authorization: `Bearer ${t}` })

before(async () => {
  mock = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x')
    const r = routeOf(u, data)
    mockCalls.push(r.key)
    if (serverFail.has(r.key) || serverFail.has(r.key.split(':')[0])) { res.writeHead(503, { 'content-type': 'text/plain' }); return res.end('down') }
    res.writeHead(r.status || 200, { 'content-type': r.ct || 'application/json' })
    res.end(r.body)
  })
  await new Promise((ok) => mock.listen(0, '127.0.0.1', ok))
  mockPort = mock.address().port
})
after(async () => { await stop(); await new Promise((ok) => mock.close(ok)) })

test('서버 인증: 무인증 401 · 틀린 열쇠 401 · 조회용 열쇠(Bearer·X-Gems-Token) 200', async () => {
  data = baseData(); serverFail = new Set(); mockCalls = []
  await up(baseEnv())
  const noAuth = await call('/api/gems/market-sentiment')
  assert.equal(noAuth.s, 401)
  const wrong = await call('/api/gems/market-sentiment', { headers: bearer('wrong-token-0123456789') })
  assert.equal(wrong.s, 401)
  const ok1 = await call('/api/gems/market-sentiment', { headers: bearer(RELAY) })
  assert.equal(ok1.s, 200)
  assert.equal(ok1.j.ok, true)
  assert.equal(ok1.j.cacheTtlSec, 300)
  assert.equal(ok1.j.watchlist[0].symbol, '490470')
  assert.equal(ok1.j.watchlist[0].name, '세미파이브')
  const ok2 = await call('/api/gems/market-sentiment', { headers: { 'x-gems-token': RELAY } })
  assert.equal(ok2.s, 200)
  assert.equal(ok2.j.fearGreed.us.score, 54.3)
})

test('서버 캐시 히트: 같은 조합 두 번째 요청은 모의 외부 서버를 다시 부르지 않는다', async () => {
  data = baseData(); serverFail = new Set(); mockCalls = []
  await up(baseEnv())
  const a = await call('/api/gems/market-sentiment?symbols=490470', { headers: bearer(RELAY) })
  assert.equal(a.s, 200)
  const afterFirst = mockCalls.length
  assert.equal(afterFirst, 7, `외부 호출 수: ${afterFirst}`)   // cnn + vix + kospi + fx + rss + quote + history
  const b = await call('/api/gems/market-sentiment?symbols=490470', { headers: bearer(RELAY) })
  assert.equal(b.s, 200)
  assert.equal(mockCalls.length, afterFirst)
  assert.equal(b.j.updatedAt, a.j.updatedAt)
  // 다른 조합은 종목만 새로
  const c = await call('/api/gems/market-sentiment?symbols=005930', { headers: bearer(RELAY) })
  assert.equal(c.s, 200)
  assert.equal(c.j.watchlist[0].name, '삼성전자')
  assert.equal(mockCalls.filter((k) => k === 'cnn').length, 1)
})

test('서버 메서드·경로: POST 405 · 잘못된 하위 경로 400 · symbols 지정', async () => {
  data = baseData(); serverFail = new Set(); mockCalls = []
  await up(baseEnv())
  const post = await call('/api/gems/market-sentiment', { method: 'POST', headers: bearer(RELAY), body: {} })
  assert.equal(post.s, 405)
  assert.equal(post.j.code, 'gems_sentiment_method')
  const bad = await call('/api/gems/market-sentiment/extra', { headers: bearer(RELAY) })
  assert.equal(bad.s, 400)
  assert.equal(bad.j.code, 'gems_sentiment_path')
  const sym = await call('/api/gems/market-sentiment?symbols=490470,005930,AAPL', { headers: bearer(RELAY) })
  assert.equal(sym.s, 200)
  assert.deepEqual(sym.j.watchlist.map((x) => x.symbol), ['490470', '005930', 'AAPL'])
  // repeated 쿼리도 합친다
  const sym2 = await call('/api/gems/market-sentiment?symbols=005930&symbols=AAPL', { headers: bearer(RELAY) })
  assert.equal(sym2.s, 200)
  assert.deepEqual(sym2.j.watchlist.map((x) => x.symbol), ['005930', 'AAPL'])
})

test('서버 부분 실패: CNN이 죽어도 200 + VIX 대체 추정으로 응답한다', async () => {
  data = baseData(); serverFail = new Set(['cnn']); mockCalls = []
  await up(baseEnv())
  const r = await call('/api/gems/market-sentiment', { headers: bearer(RELAY) })
  assert.equal(r.s, 200)
  assert.equal(r.j.ok, true)
  assert.match(r.j.fearGreed.us.source, /VIX 기반 대체 추정/)
  assert.equal(r.j.indicators.find((x) => x.key === 'vix').value, '14.80')
  assert.equal(r.j.watchlist[0].price, 16070)
})

test('서버 GEMS 중계 꺼짐(열쇠 미설정) → 503 gems_off, 기존 /api/gems/snapshot 무회귀', async () => {
  data = baseData(); serverFail = new Set(); mockCalls = []
  await up({ ...sentimentEnv(), GEMS_RELAY_TOKEN: '' })
  const off = await call('/api/gems/market-sentiment')
  assert.equal(off.s, 503)
  assert.equal(off.j.code, 'gems_off')

  await up(baseEnv())
  const snap = await call('/api/gems/snapshot', { headers: bearer(RELAY) })
  assert.equal(snap.s, 200)
  assert.equal(snap.j.ok, true)
  assert.equal(snap.j.relayVersion, 'gems-relay-1')
  assert.ok(snap.j.meta && Array.isArray(snap.j.meta.missing))
  // 시장 심리 길이 생겨도 스냅샷의 기존 동작(섹션·게이트웨이 메타)은 그대로
  assert.ok(snap.j.meta.gateway && typeof snap.j.meta.gateway.reachable === 'boolean')
})
