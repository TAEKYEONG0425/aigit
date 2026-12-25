// GEMS 시장 심리·공포탐욕(12-25): 금콩 앱 「시장 심리」 대시보드가 읽는
// GET /api/gems/market-sentiment?symbols=490470 의 자료를 모은다.
// 집 PC(GEMS)가 꺼져 있어도 동작하도록 공개 시장 데이터에서 서버가 직접 조회한다.
//
// 지키는 것
//  ① 인증은 server.mjs 의 기존 GEMS 중계 검사(GEMS_RELAY_TOKEN 또는 방 주인)를 그대로 쓴다 — 이 파일은 인증을 다루지 않는다.
//  ② 외부 소스 하나가 실패·지연돼도 500을 내지 않는다. 실패한 자리는 「자료 없음/확인 불가」로 표시하고 나머지는 그대로 응답한다.
//  ③ 서버 캐시 5분(cacheTtlSec: 300). symbols 조합별 응답을 캐시하고, 시장 지표(CNN·VIX·코스피·환율·뉴스)와 종목별 자료는
//     따로 캐시해 다른 조합 요청도 5분 안에는 다시 부르지 않는다. 동시 요청은 같은 약속 하나를 기다린다.
//  ④ 외부 응답은 읽기만 한다(주문·계좌·열쇠 없음). 열쇠·주소 같은 비밀값은 응답에 싣지 않는다.
//  ⑤ 귤콩 프론트엔드와 고정한 JSON 계약의 필드 이름·구조를 그대로 지킨다 — 필드를 더하거나 줄이지 않는다.
//     · indicators[].signal 은 good|neutral|caution, verdict.action 은 buy|watch|caution
//     · watchlist[].signal 은 good|neutral|caution, 그 종목 자료를 못 읽었을 때만 unknown(maStatus '데이터 없음')
//     · 자료를 못 읽은 점수 자리는 score 50 · rating 'unknown' · label '자료 없음' 으로 표시한다(0을 극단 공포로 오해하지 않게)
//
// 자료원
//  · 미국 공포·탐욕: CNN Fear & Greed (production.dataviz.cnn.io) — 실패하면 VIX 기반 대체 추정으로 내려간다
//  · VIX(^VIX) · 코스피(^KS11) · 원달러(KRW=X) 일별 종가: Yahoo Finance chart (키 없음)
//  · 국내 종목 시세·일별 종가: 네이버증권 (m.stock.naver.com · api.finance.naver.com) — 실패하면 Yahoo .KS/.KQ
//  · 뉴스 헤드라인: Google News RSS(코스피 증시·한국어) — 키워드 사전으로 제목 톤을 센다
export const SENTIMENT_VERSION = 'gems-market-sentiment-1'
export const CACHE_TTL_SEC = 300
export const MAX_SYMBOLS = 10
export const DEFAULT_SYMBOLS = Object.freeze(['490470'])
export const DEFAULT_SYMBOL_NAMES = Object.freeze({ '490470': '세미파이브' })
export const DEFAULT_TIMEOUT_MS = 5000

export const SOURCES = Object.freeze({
  cnn: 'https://production.dataviz.cnn.io/index/fearandgreed/graphdata',
  yahoo: 'https://query1.finance.yahoo.com/v8/finance/chart/',
  naverQuote: 'https://m.stock.naver.com/api/stock/',
  naverHistory: 'https://api.finance.naver.com/siseJson.naver',
  news: 'https://news.google.com/rss/search?q=%EC%BD%94%EC%8A%A4%ED%94%BC+%EC%A6%9D%EC%8B%9C&hl=ko&gl=KR&ceid=KR:ko',
})

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const plain = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n))
const round = (n, d = 1) => { const m = 10 ** d; return Math.round(n * m) / m }
const signed = (n, d = 1) => `${n > 0 ? '+' : ''}${round(n, d)}`
const nonEmpty = (v) => (typeof v === 'string' && v.trim() ? v.trim() : '')
const withSlash = (v) => (v.endsWith('/') ? v : v + '/')
const clampInt = (v, lo, hi, fallback) => {
  const n = Number(v)
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, Math.round(n))) : fallback
}
const toNum = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v === 'string') { const n = Number(v.replace(/[,\s%원]/g, '')); return Number.isFinite(n) ? n : null }
  return null
}

// ── 공포·탐욕 등급 ──────────────────────────────────────────────────────────
const RATINGS = [
  [25, 'extreme fear', '극단적 공포'],
  [45, 'fear', '공포'],
  [56, 'neutral', '중립'],
  [76, 'greed', '탐욕'],
  [Infinity, 'extreme greed', '극단적 탐욕'],
]
export function ratingOfScore(score) {
  if (!Number.isFinite(score)) return { rating: 'unknown', label: '자료 없음' }
  const [, rating, label] = RATINGS.find(([max]) => score < max)
  return { rating, label }
}

// ── 기술적 지표 ────────────────────────────────────────────────────────────
// Wilder RSI. 종가가 period+1개 미만이면 null.
export function computeRsi14(closes, period = 14) {
  if (!Array.isArray(closes)) return null
  const c = closes.filter((x) => typeof x === 'number' && Number.isFinite(x))
  if (c.length < period + 1) return null
  let gain = 0, loss = 0
  for (let i = 1; i <= period; i++) { const d = c[i] - c[i - 1]; if (d >= 0) gain += d; else loss -= d }
  let ag = gain / period, al = loss / period
  for (let i = period + 1; i < c.length; i++) {
    const d = c[i] - c[i - 1]
    ag = (ag * (period - 1) + (d > 0 ? d : 0)) / period
    al = (al * (period - 1) + (d < 0 ? -d : 0)) / period
  }
  if (al === 0) return ag === 0 ? 50 : 100
  return 100 - 100 / (1 + ag / al)
}

export function sma(values, n) {
  if (!Array.isArray(values) || !Number.isInteger(n) || n <= 0 || values.length < n) return null
  const s = values.slice(values.length - n)
  for (const v of s) if (typeof v !== 'number' || !Number.isFinite(v)) return null
  return s.reduce((a, b) => a + b, 0) / n
}

// 일별 종가 배열 → 가격·등락률·이평선·RSI
export function seriesStats(closes) {
  if (!Array.isArray(closes) || closes.length < 2) return null
  const c = closes.filter((x) => typeof x === 'number' && Number.isFinite(x))
  if (c.length < 2) return null
  const last = c[c.length - 1]
  const ago = (n) => (c.length > n ? c[c.length - 1 - n] : null)
  const pct = (a, b) => (Number.isFinite(a) && Number.isFinite(b) && b !== 0 ? ((a - b) / b) * 100 : null)
  const sma20 = sma(c, 20), sma60 = sma(c, 60)
  return {
    price: last,
    change1dPct: pct(last, c[c.length - 2]),
    change5dPct: pct(last, ago(5)),
    change20dPct: pct(last, ago(20)),
    sma20, sma60,
    pctVsSma20: pct(last, sma20),
    pctVsSma60: pct(last, sma60),
    rsi14: computeRsi14(c),
  }
}

// ── 합성 점수(0~100, 높을수록 탐욕·우호적) ────────────────────────────────────
export function vixScore(price) {
  if (!Number.isFinite(price)) return null
  return clamp(100 - 3.5 * (price - 10), 0, 100)   // 10 이하 100 · 20 65 · 25 47.5 · 30 30 · 38.6 이상 0
}
export function fxScore(change20dPct) {
  if (!Number.isFinite(change20dPct)) return null
  return clamp(50 - 8 * change20dPct, 0, 100)      // 20일 +2% 원화 약세 → 34 · -2% 원화 강세 → 66
}
export function kospiScore(pctVsSma20, pctVsSma60 = null) {
  if (!Number.isFinite(pctVsSma20)) return null
  return clamp(50 + 4 * pctVsSma20 + (Number.isFinite(pctVsSma60) ? 2 * pctVsSma60 : 0), 0, 100)
}
export function krComposite({ kospi = null, fx = null, vix = null } = {}) {
  const parts = [[kospi, 0.45], [fx, 0.25], [vix, 0.30]].filter(([v]) => Number.isFinite(v))
  if (!parts.length) return null
  const w = parts.reduce((a, [, x]) => a + x, 0)
  return round(parts.reduce((a, [v, x]) => a + v * x, 0) / w, 1)
}

// ── 뉴스 헤드라인 톤(간단한 키워드 사전) ─────────────────────────────────────
const POS_WORDS = ['상승', '급등', '반등', '강세', '호재', '신고가', '사상 최대', '돌파', '회복', '훈풍', '상향', '호실적', '흑자', '순매수', '매수세', '매수', '강보합', '기대감', '낙관', '완화', '안도', '진정', '랠리', '신기록', '최고치', '수혜', '개선', '확대', '성장', '상승세', '오른', '올라', '↑', '사자']
const NEG_WORDS = ['하락', '급락', '약세', '악재', '신저가', '최저치', '우려', '공포', '침체', '하향', '적자', '손실', '순매도', '매도세', '매도', '약보합', '불안', '경고', '위기', '폭락', '충격', '부진', '악화', '매파', '긴축', '증발', '급감', '줄어', '내렸', '내림', '떨어', '하강', '↓', '팔자', '혼란', '리스크', '조정', '약화']
const TONE_LABEL = { positive: '긍정적', neutral: '중립', negative: '부정적' }
const TOPIC_WORDS = ['환율', '금리', '외국인', '반도체', '코스닥', '미국', '중국', '삼성전자', '현대차', 'AI', '유가', '연준', '물가', '수출', '배당', '산타랠리', '무역', '관세', '엔화', '채권', '기관', '실적', '전망']

const stripSource = (t) => String(t || '').replace(/\s+-\s+[^-]{1,40}$/, '').trim()

export function scoreHeadlineTone(title) {
  const text = stripSource(title)
  let pos = 0, neg = 0
  for (const w of POS_WORDS) if (text.includes(w)) pos++
  for (const w of NEG_WORDS) if (text.includes(w)) neg++
  return { tone: pos > neg ? 'positive' : neg > pos ? 'negative' : 'neutral', net: pos - neg }
}

export function summarizeNews(rawItems) {
  const items = (Array.isArray(rawItems) ? rawItems : []).slice(0, 10)
    .filter((x) => x && String(x.title || '').trim())
    .map((x) => ({ title: String(x.title).trim(), url: String(x.url || ''), tone: scoreHeadlineTone(x.title).tone }))
  if (!items.length) return null
  const pos = items.filter((x) => x.tone === 'positive').length
  const neg = items.filter((x) => x.tone === 'negative').length
  const net = pos - neg
  const tone = net >= 2 ? 'positive' : net <= -2 ? 'negative' : 'neutral'
  const toneLabel = TONE_LABEL[tone]
  const counts = new Map()
  for (const it of items) { const text = stripSource(it.title); for (const k of TOPIC_WORDS) if (text.includes(k)) counts.set(k, (counts.get(k) || 0) + 1) }
  const keys = [...counts.entries()].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => `#${k}`)
  const summary = `헤드라인 ${items.length}건 — 긍정 ${pos}·부정 ${neg}·중립 ${items.length - pos - neg}, 전체 톤 ${toneLabel}.${keys.length ? ` 주요 키워드 ${keys.join(' ')}.` : ''}`
  return { tone, toneLabel, summary, items }
}

// ── 기호 목록 ──────────────────────────────────────────────────────────────
// 쉼표로 나눈 6자리 국내 코드 또는 Yahoo 기호(A-Z·0-9·. ^ - =, 숫자만은 제외). 최대 10개, 중복 제거. 비면 기본 490470.
export function parseSymbols(raw) {
  const parts = Array.isArray(raw) ? raw : String(raw ?? '').split(',')
  const out = []
  for (const p of parts) {
    for (const x of String(p ?? '').split(',')) {
      const s = x.trim().toUpperCase()
      if (!s) continue
      if (!/^[0-9]{6}$|^(?=.*[A-Z^.^-])[A-Z0-9^.=-]{0,11}$/.test(s)) continue
      if (!out.includes(s)) out.push(s)
      if (out.length >= MAX_SYMBOLS) return out
    }
  }
  return out.length ? out : [...DEFAULT_SYMBOLS]
}

// ── RSS 파싱 ────────────────────────────────────────────────────────────────
function decodeXml(s) {
  return String(s || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => { try { return String.fromCodePoint(parseInt(h, 16)) } catch { return '' } })
    .replace(/&#(\d+);/g, (_, d) => { try { return String.fromCodePoint(Number(d)) } catch { return '' } })
    .replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
}
function tagOf(block, tag) {
  const m = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`).exec(block)
  return m ? decodeXml(m[1]).replace(/\s+/g, ' ').trim() : ''
}
export function parseRssItems(xml, limit = 10) {
  const out = []
  const re = /<item\b[^>]*>([\s\S]*?)<\/item>/g
  let m
  while ((m = re.exec(String(xml || ''))) && out.length < limit) {
    const title = tagOf(m[1], 'title')
    if (!title) continue
    out.push({ title, url: tagOf(m[1], 'link') })
  }
  return out
}

// ── 종목 한 줄 ──────────────────────────────────────────────────────────────
export function failedWatchItem(symbol, name) {
  return {
    symbol,
    name: String(name || DEFAULT_SYMBOL_NAMES[symbol] || symbol),
    price: 0, changePct: 0, rsi14: 0,
    maStatus: '데이터 없음', signal: 'unknown',
  }
}

export function watchItem(symbol, name, { price, changePct, closes } = {}) {
  const c = Array.isArray(closes) ? closes.filter((x) => typeof x === 'number' && Number.isFinite(x)) : []
  const last = c.length ? c[c.length - 1] : null
  const px = Number.isFinite(price) ? price : last
  if (!Number.isFinite(px)) return failedWatchItem(symbol, name)
  const chg = Number.isFinite(changePct) ? changePct : (c.length > 1 ? ((last - c[c.length - 2]) / c[c.length - 2]) * 100 : 0)
  const rsi = computeRsi14(c)
  const s20 = sma(c, 20), s60 = sma(c, 60)
  let maStatus = '데이터 없음', signal = 'unknown'
  if (Number.isFinite(s20)) {
    const above = px > s20
    const has60 = Number.isFinite(s60)
    if (has60) {
      if (above && s20 > s60) maStatus = '정배열 (20일선 위)'
      else if (!above && s20 < s60) maStatus = '역배열 (20일선 아래)'
      else maStatus = above ? '20일선 위·혼조' : '20일선 아래·혼조'
    } else maStatus = above ? '20일선 위' : '20일선 아래'
    if (rsi != null && rsi >= 70) signal = 'caution'                                   // 과열
    else if (above && (!has60 || s20 > s60)) signal = 'good'                           // 20일선 위 + 정배열
    else if (!above && (!has60 || s20 < s60)) signal = 'caution'                       // 20일선 아래 + 역배열
    else signal = 'neutral'
  }
  return {
    symbol,
    name: String(name || DEFAULT_SYMBOL_NAMES[symbol] || symbol),
    price: round(px, 2),
    changePct: round(chg, 2),
    rsi14: rsi == null ? 0 : round(rsi, 1),
    maStatus,
    signal,
  }
}

// ── 핵심 지표 4종 ───────────────────────────────────────────────────────────
function buildIndicators({ vixM, fxM, ksM }) {
  const list = []
  if (vixM) {
    const v = vixM.price
    const signal = v < 16 ? 'good' : v <= 22 ? 'neutral' : 'caution'
    list.push({
      key: 'vix', label: 'VIX 공포지수', value: v.toFixed(2), signal,
      note: signal === 'good' ? '낮은 변동성 — 시장 안정' : signal === 'neutral' ? '평균 범위의 변동성' : '변동성 확대 — 리스크 관리 필요',
    })
  } else list.push({ key: 'vix', label: 'VIX 공포지수', value: '확인 불가', signal: 'neutral', note: 'VIX 조회 실패' })

  if (fxM && fxM.change20dPct != null) {
    const chg = fxM.change20dPct
    const signal = chg >= 1.5 ? 'caution' : chg <= -1.5 ? 'good' : 'neutral'
    list.push({
      key: 'usdkrw', label: '원달러 환율', value: `${fxM.price.toFixed(2)}원`, signal,
      note: `20일 ${signed(chg)}% — ${signal === 'caution' ? '원화 약세(외국인 수급 부담)' : signal === 'good' ? '원화 강세' : '보합권'}`,
    })
  } else if (fxM) {
    list.push({ key: 'usdkrw', label: '원달러 환율', value: `${fxM.price.toFixed(2)}원`, signal: 'neutral', note: '20일 추세를 계산할 자료가 부족합니다' })
  } else list.push({ key: 'usdkrw', label: '원달러 환율', value: '확인 불가', signal: 'neutral', note: '환율 조회 실패' })

  if (ksM && ksM.pctVsSma20 != null) {
    const above = ksM.price > ksM.sma20
    let maStatus, signal
    if (ksM.sma60 != null) {
      if (above && ksM.sma20 > ksM.sma60) { maStatus = '정배열 (20일선 위)'; signal = 'good' }
      else if (!above && ksM.sma20 < ksM.sma60) { maStatus = '역배열 (20일선 아래)'; signal = 'caution' }
      else { maStatus = above ? '20일선 위·혼조' : '20일선 아래·혼조'; signal = 'neutral' }
    } else { maStatus = above ? '20일선 위' : '20일선 아래'; signal = above ? 'good' : 'caution' }
    const note = `코스피 ${ksM.price.toFixed(2)} · 20일선 대비 ${signed(ksM.pctVsSma20)}%${ksM.pctVsSma60 != null ? ` · 60일선 대비 ${signed(ksM.pctVsSma60)}%` : ''}`
    list.push({ key: 'ma_trend', label: 'KOSPI 이평 추세', value: maStatus, signal, note })
  } else list.push({ key: 'ma_trend', label: 'KOSPI 이평 추세', value: '확인 불가', signal: 'neutral', note: '코스피 지수 조회 실패' })

  if (ksM && ksM.rsi14 != null) {
    const r = ksM.rsi14
    const signal = r >= 70 ? 'caution' : r <= 30 ? 'good' : 'neutral'
    list.push({
      key: 'rsi', label: 'KOSPI RSI(14)', value: r.toFixed(1), signal,
      note: signal === 'caution' ? '과열 구간(70 이상) — 추격 매수 주의' : signal === 'good' ? '과매도 구간(30 이하) — 분할 접근 관점' : '중립 구간(30~70)',
    })
  } else list.push({ key: 'rsi', label: 'KOSPI RSI(14)', value: '확인 불가', signal: 'neutral', note: '코스피 지수 조회 실패' })

  return list
}

// ── 종합 타이밍 판정 ────────────────────────────────────────────────────────
function buildVerdict({ usScore, krScore, usObj, krObj, vixM, fxM, ksM, news }) {
  const parts = []
  if (Number.isFinite(usScore)) parts.push([usScore, 0.25])
  if (Number.isFinite(krScore)) parts.push([krScore, 0.25])
  const vixC = vixM ? vixScore(vixM.price) : null
  if (Number.isFinite(vixC)) parts.push([vixC, 0.15])
  const fxC = fxM ? fxScore(fxM.change20dPct) : null
  if (Number.isFinite(fxC)) parts.push([fxC, 0.10])
  if (ksM && ksM.pctVsSma20 != null) {
    const above = ksM.price > ksM.sma20
    const has60 = ksM.sma60 != null
    if (above && (!has60 || ksM.sma20 > ksM.sma60)) parts.push([85, 0.15])
    else if (!above && (!has60 || ksM.sma20 < ksM.sma60)) parts.push([20, 0.15])
    else parts.push([55, 0.15])
  }
  if (ksM && ksM.rsi14 != null) parts.push([ksM.rsi14 >= 70 ? 20 : ksM.rsi14 <= 30 ? 80 : 60, 0.10])

  if (!parts.length) {
    return { score: 50, action: 'watch', label: '관망 (자료 부족)', reason: '시장 지표를 하나도 불러오지 못해 판정을 보류합니다.' }
  }
  const avail = parts.reduce((a, [, w]) => a + w, 0)
  const raw = round(parts.reduce((a, [v, w]) => a + v * w, 0) / avail, 1)
  let action = raw >= 65 ? 'buy' : raw >= 40 ? 'watch' : 'caution'
  const lowData = avail < 0.5
  if (lowData && action === 'buy') action = 'watch'   // 자료가 절반도 없으면 「매수 적기」라고 단정하지 않는다
  const label = action === 'buy' ? '매수 적기' : action === 'caution' ? '주의' : lowData ? '관망 (자료 부족)' : '관망'

  const rp = []
  if (Number.isFinite(usScore)) rp.push(`미국 ${usObj.score}(${usObj.label})`)
  if (Number.isFinite(krScore)) rp.push(`한국 ${krObj.score}(${krObj.label})`)
  if (vixM) rp.push(`VIX ${vixM.price.toFixed(2)}`)
  if (fxM && fxM.change20dPct != null) rp.push(`원달러 ${fxM.price.toFixed(0)}원(${signed(fxM.change20dPct)}%)`)
  if (ksM && ksM.pctVsSma20 != null) rp.push(`코스피 20일선 ${ksM.pctVsSma20 >= 0 ? '위' : '아래'}(${signed(ksM.pctVsSma20)}%)`)
  if (ksM && ksM.rsi14 != null) rp.push(`RSI ${ksM.rsi14.toFixed(1)}`)
  if (news && Array.isArray(news.items) && news.items.length) rp.push(`뉴스 톤 ${news.toneLabel}`)
  const closing = action === 'buy' ? '지표가 전반적으로 우호적 — 분할 매수 관점.'
    : action === 'caution' ? '위험 신호가 우세 — 신규 매수는 신중히.'
      : '뚜렷한 방향성 없이 혼조 — 관망하며 확인.'
  const reason = `${rp.length ? rp.join(', ') + '. ' : ''}${closing}${lowData ? ' 일부 지표 조회 실패로 판단 신뢰도가 낮습니다.' : ''}`.slice(0, 400)
  return { score: raw, action, label, reason }
}

function assemble(base, watchlist, nowMs) {
  const cnn = base?.cnn || null
  const vixM = seriesStats(base?.vix?.closes)
  const ksM = seriesStats(base?.kospi?.closes)
  const fxM = seriesStats(base?.fx?.closes)

  const vixC = vixM ? vixScore(vixM.price) : null
  const fxC = fxM ? fxScore(fxM.change20dPct) : null
  const ksC = ksM ? kospiScore(ksM.pctVsSma20, ksM.pctVsSma60) : null

  // 1) 미국 공포·탐욕: CNN 우선, 실패하면 VIX 기반 대체 추정, 둘 다 실패하면 자료 없음
  let us, usScore = null
  if (cnn) {
    us = { score: cnn.score, label: cnn.label, rating: cnn.rating, source: 'CNN Fear & Greed' }
    usScore = cnn.score
  } else if (vixC != null) {
    const s = round(vixC, 1), r = ratingOfScore(s)
    us = { score: s, label: r.label, rating: r.rating, source: 'CNN 조회 실패 — VIX 기반 대체 추정' }
    usScore = s
  } else {
    us = { score: 50, label: '자료 없음', rating: 'unknown', source: 'CNN Fear & Greed (조회 실패)' }
  }

  // 2) 한국 시장 심리: KOSPI·환율·VIX 합성
  const krRaw = krComposite({ kospi: ksC, fx: fxC, vix: vixC })
  const krParts = [ksC, fxC, vixC].filter((x) => Number.isFinite(x)).length
  let kr
  if (krRaw != null) {
    const r = ratingOfScore(krRaw)
    kr = { score: krRaw, label: r.label, rating: r.rating, source: krParts === 3 ? 'KOSPI·USD/KRW·VIX 합성' : `KOSPI·USD/KRW·VIX 합성 (${krParts}/3 지표)` }
  } else {
    kr = { score: 50, label: '자료 없음', rating: 'unknown', source: 'KOSPI·USD/KRW·VIX 합성 (조회 실패)' }
  }

  // 3) 핵심 지표 4종
  const indicators = buildIndicators({ vixM, fxM, ksM })

  // 4) 뉴스 심리
  const news = base?.news || { tone: 'neutral', toneLabel: TONE_LABEL.neutral, summary: '뉴스 헤드라인을 불러오지 못해 톤을 판정하지 못했습니다.', items: [] }

  // 5) 종합 타이밍 판정
  const verdict = buildVerdict({ usScore, krScore: krRaw, usObj: us, krObj: kr, vixM, fxM, ksM, news })

  return {
    ok: true,
    updatedAt: new Date(nowMs).toISOString(),
    fearGreed: { us, kr },
    verdict,
    indicators,
    news,
    watchlist,
    cacheTtlSec: CACHE_TTL_SEC,
  }
}

// ── 수집기 ──────────────────────────────────────────────────────────────────
export function createMarketSentiment(options = {}) {
  const cfg = {
    cnnUrl: nonEmpty(options.cnnUrl) || SOURCES.cnn,
    yahooBase: withSlash(nonEmpty(options.yahooBase) || SOURCES.yahoo),
    naverQuoteBase: withSlash(nonEmpty(options.naverQuoteBase) || SOURCES.naverQuote),
    naverHistoryUrl: nonEmpty(options.naverHistoryUrl) || SOURCES.naverHistory,
    newsUrl: nonEmpty(options.newsUrl) || SOURCES.news,
    timeoutMs: clampInt(options.timeoutMs, 200, 20000, DEFAULT_TIMEOUT_MS),
    ttlSec: clampInt(options.ttlSec, 0, 86400, CACHE_TTL_SEC),
    fetchImpl: typeof options.fetchImpl === 'function' ? options.fetchImpl : (...a) => globalThis.fetch(...a),
    now: typeof options.now === 'function' ? options.now : () => Date.now(),
  }

  async function httpGet(url, headers = {}) {
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), cfg.timeoutMs)
    timer.unref?.()
    try {
      const res = await cfg.fetchImpl(url, {
        method: 'GET',
        headers: { 'user-agent': UA, accept: '*/*', 'accept-language': 'ko-KR,ko;q=0.9,en;q=0.8', ...headers },
        redirect: 'follow',
        signal: ac.signal,
      })
      let text = ''
      try { text = await res.text() } catch { return { ok: false, status: 0, text: '' } }
      return { ok: !!res.ok, status: Number(res.status) || 0, text }
    } catch {
      return { ok: false, status: 0, text: '' }
    } finally { clearTimeout(timer) }
  }

  async function fetchCnn() {
    const r = await httpGet(cfg.cnnUrl, { accept: 'application/json', referer: 'https://edition.cnn.com/', origin: 'https://edition.cnn.com' })
    if (!r.ok) return null
    let j; try { j = JSON.parse(r.text) } catch { return null }
    const fg = plain(j) ? j.fear_and_greed : null
    const score = toNum(fg && fg.score)
    if (score == null) return null
    const s = round(clamp(score, 0, 100), 1), { rating, label } = ratingOfScore(s)
    return { score: s, rating, label }
  }

  async function fetchYahooChart(symbol) {
    const url = `${cfg.yahooBase}${encodeURIComponent(symbol)}?range=6mo&interval=1d`
    const r = await httpGet(url, { accept: 'application/json' })
    if (!r.ok) return null
    let j; try { j = JSON.parse(r.text) } catch { return null }
    const res = plain(j) && plain(j.chart) && Array.isArray(j.chart.result) ? j.chart.result[0] : null
    if (!plain(res)) return null
    const q = plain(res.indicators) && Array.isArray(res.indicators.quote) ? res.indicators.quote[0] : null
    const closes = plain(q) && Array.isArray(q.close) ? q.close.filter((v) => typeof v === 'number' && Number.isFinite(v)) : []
    const meta = plain(res.meta) ? res.meta : {}
    const price = toNum(meta.regularMarketPrice)
    if (!closes.length && price == null) return null
    const last = closes.length ? closes[closes.length - 1] : price
    const chg = toNum(meta.regularMarketChangePercent)
    return {
      symbol,
      name: String(meta.longName || meta.shortName || symbol).trim().slice(0, 60),
      closes: closes.length ? closes : [last],
      price: price ?? last,
      changePct: chg ?? (closes.length > 1 ? ((last - closes[closes.length - 2]) / closes[closes.length - 2]) * 100 : null),
    }
  }

  async function fetchNaverQuote(code) {
    const r = await httpGet(`${cfg.naverQuoteBase}${encodeURIComponent(code)}/basic`, { accept: 'application/json', referer: 'https://m.stock.naver.com/' })
    if (!r.ok) return null
    let j; try { j = JSON.parse(r.text) } catch { return null }
    if (!plain(j)) return null
    const price = toNum(j.closePrice)
    if (price == null) return null
    const diff = toNum(j.compareToPreviousClosePrice)
    let changePct = toNum(j.fluctuationsRatio)
    if (diff != null && price - diff !== 0) changePct = (diff / (price - diff)) * 100
    return { name: String(j.stockName || code).trim().slice(0, 60), price, changePct: changePct ?? 0 }
  }

  function kstYmd(ms, backDays = 0) {
    const d = new Date(ms + 9 * 3600e3 - backDays * 86400e3)
    return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`
  }

  async function fetchNaverHistory(code) {
    const now = cfg.now()
    const url = `${cfg.naverHistoryUrl}?symbol=${encodeURIComponent(code)}&requestType=1&startTime=${kstYmd(now, 400)}&endTime=${kstYmd(now)}&timeframe=day`
    const r = await httpGet(url, { accept: 'text/plain,*/*', referer: 'https://finance.naver.com/' })
    if (!r.ok) return null
    const closes = []
    const re = /\[\s*"(\d{8})"\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)/g
    let m
    while ((m = re.exec(r.text))) { const c = Number(m[5]); if (Number.isFinite(c) && c > 0) closes.push(c) }
    return closes.length ? { closes } : null
  }

  async function fetchNews() {
    const r = await httpGet(cfg.newsUrl, { accept: 'application/rss+xml,application/xml,text/xml,*/*' })
    if (!r.ok) return null
    return summarizeNews(parseRssItems(r.text, 10))
  }

  async function fetchBase() {
    const [cnn, vix, kospi, fx, news] = await Promise.all([
      fetchCnn().catch(() => null),
      fetchYahooChart('^VIX').catch(() => null),
      fetchYahooChart('^KS11').catch(() => null),
      fetchYahooChart('KRW=X').catch(() => null),
      fetchNews().catch(() => null),
    ])
    return { cnn, vix, kospi, fx, news }
  }

  async function fetchSymbol(symbol) {
    if (/^[0-9]{6}$/.test(symbol)) {
      const [q, h] = await Promise.all([fetchNaverQuote(symbol).catch(() => null), fetchNaverHistory(symbol).catch(() => null)])
      let name = q?.name || DEFAULT_SYMBOL_NAMES[symbol] || symbol
      let price = q?.price ?? null
      let changePct = q?.changePct ?? null
      let closes = h?.closes ?? null
      if (!closes || price == null) {   // 네이버가 실패하면 Yahoo(.KS·.KQ)로 한 번 더
        const [y1, y2] = await Promise.all([fetchYahooChart(symbol + '.KS').catch(() => null), fetchYahooChart(symbol + '.KQ').catch(() => null)])
        const y = y1 || y2
        if (y) { name = y.name || name; price = price ?? y.price; changePct = changePct ?? y.changePct; closes = closes || y.closes }
      }
      return watchItem(symbol, name, { price, changePct, closes })
    }
    const y = await fetchYahooChart(symbol).catch(() => null)
    if (!y) return failedWatchItem(symbol)
    return watchItem(symbol, y.name || symbol, { price: y.price, changePct: y.changePct, closes: y.closes })
  }

  const fresh = (e, t) => !!e && cfg.ttlSec > 0 && t - e.at < cfg.ttlSec * 1000
  const remember = (map, key, value) => {
    map.set(key, value)
    while (map.size > 200) map.delete(map.keys().next().value)   // 1GB 오라클: 조합 캐시 상한
  }

  let baseCache = null, baseInflight = null
  const symbolCache = new Map(), symbolInflight = new Map()
  const comboCache = new Map(), comboInflight = new Map()

  async function getBase(t) {
    if (fresh(baseCache, t)) return baseCache.value
    if (!baseInflight) {
      baseInflight = fetchBase()
        .catch(() => ({}))
        .then((value) => { baseCache = { at: cfg.now(), value }; return value })
        .finally(() => { baseInflight = null })
    }
    return baseInflight
  }

  async function getSymbolItem(symbol, t) {
    const hit = symbolCache.get(symbol)
    if (fresh(hit, t)) return hit.value
    let p = symbolInflight.get(symbol)
    if (!p) {
      p = fetchSymbol(symbol)
        .catch(() => failedWatchItem(symbol))
        .then((value) => { remember(symbolCache, symbol, { at: cfg.now(), value }); return value })
        .finally(() => { symbolInflight.delete(symbol) })
      symbolInflight.set(symbol, p)
    }
    return p
  }

  async function build(symbols, t) {
    const [base, items] = await Promise.all([getBase(t), Promise.all(symbols.map((s) => getSymbolItem(s, t)))])
    return assemble(base, items, cfg.now())
  }

  // symbols: 문자열('490470,005930') 또는 배열. 계약 모양의 응답을 돌려준다. 이 함수는 던지지 않는다.
  async function get({ symbols } = {}) {
    const list = parseSymbols(symbols)
    const key = list.join(',')
    const t = cfg.now()
    const hit = comboCache.get(key)
    if (fresh(hit, t)) return hit.value
    let p = comboInflight.get(key)
    if (!p) {
      p = build(list, t)
        .catch(() => assemble(null, list.map((s) => failedWatchItem(s)), cfg.now()))
        .then((value) => { remember(comboCache, key, { at: t, value }); return value })
        .finally(() => { comboInflight.delete(key) })
      comboInflight.set(key, p)
    }
    return p
  }

  function clearCache() {
    baseCache = null; baseInflight = null
    symbolCache.clear(); symbolInflight.clear()
    comboCache.clear(); comboInflight.clear()
  }

  return {
    get, clearCache,
    version: SENTIMENT_VERSION,
    get cacheTtlSec() { return CACHE_TTL_SEC },
    get ttlSec() { return cfg.ttlSec },
    get timeoutMs() { return cfg.timeoutMs },
  }
}
