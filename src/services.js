import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { bad, code, demo, env, origin, apiOrigin } from './core.js'

export const manualCryptoMethods = [
  'usdt_bep20',
  'usdt_trc20',
  'bitcoin_btc',
]
export const isManualCryptoMethod = (method) =>
  manualCryptoMethods.includes(method)
export const manualCryptoLabel = (method) =>
  ({
    usdt_bep20: 'USDT · BSC (BEP20)',
    usdt_trc20: 'USDT · TRON (TRC20)',
    bitcoin_btc: 'Bitcoin (BTC)',
  })[method] || 'Crypto'
export const isBep20Address = (value) =>
  typeof value === 'string' && /^0x[a-f\d]{40}$/i.test(value.trim())
export const kycReady = () =>
  Boolean(env.SUMSUB_APP_TOKEN && env.SUMSUB_SECRET && env.SUMSUB_LEVEL)
export const youtubeReady = () => Boolean(env.YOUTUBE_API_KEY)
export const apifyReady = () => Boolean(env.APIFY_API_TOKEN)
export const binanceReady = () =>
  Boolean(
    !demo &&
      env.LIVE_CRYPTO === 'true' &&
      env.BINANCE_PAY_KEY &&
      env.BINANCE_PAY_SECRET &&
      origin.startsWith('https://'),
  )
export const isTrc20Address = (value) =>
  typeof value === 'string' && /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(value.trim())
export const trc20Address = () => {
  const address =
    env.BINANCE_TRC20_ADDRESS || 'TLsuVq9QLk3UEdUaxiURVogkaDfZDTxauj'
  return isTrc20Address(address) ? address.trim() : ''
}
export const isBitcoinAddress = (value) =>
  typeof value === 'string' &&
  /^bc1[ac-hj-np-z02-9]{11,87}$/i.test(value.trim())
export const manualCryptoAddresses = () => {
  const bep20 =
    env.BSC_BEP20_ADDRESS ||
    '0x9Ee4ed8B612884dAd8dFc557C445C0D6b17218eF'
  const bitcoin =
    env.BITCOIN_BTC_ADDRESS ||
    'bc1qafqc5mvua4dayqm024dpe9ee38sqdqe0d6ympf'
  return {
    usdt_bep20: isBep20Address(bep20) ? bep20.trim() : '',
    usdt_trc20: trc20Address(),
    bitcoin_btc: isBitcoinAddress(bitcoin) ? bitcoin.trim() : '',
  }
}
export const manualCryptoReady = () =>
  Boolean(!demo && Object.values(manualCryptoAddresses()).some(Boolean))
export const cardReady = () =>
  Boolean(
    !demo &&
      env.LIVE_CARD === 'true' &&
      /^https:\/\//.test(env.CARD_BRIDGE_URL || '') &&
      env.CARD_BRIDGE_SECRET &&
      origin.startsWith('https://'),
  )
export function heleketOriginsReady(appOrigin, callbackOrigin, nodeEnv) {
  let appUrl, callbackUrl
  try {
    appUrl = new URL(appOrigin)
    callbackUrl = new URL(callbackOrigin)
  } catch {
    return false
  }
  const localDevelopment =
    nodeEnv !== 'production' &&
    appUrl.protocol === 'http:' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(appUrl.hostname)
  return (
    callbackUrl.protocol === 'https:' &&
    !callbackUrl.username &&
    !callbackUrl.password &&
    (appUrl.protocol === 'https:' || localDevelopment)
  )
}
export const heleketReady = () =>
  Boolean(
    !demo &&
      env.HELEKET_MERCHANT_ID &&
      env.HELEKET_API_KEY &&
      heleketOriginsReady(origin, apiOrigin, env.NODE_ENV),
  )
async function request(url, options) {
  const hostname = new URL(url).hostname
  let response
  try {
    response = await fetch(url, {
      ...options,
      signal: AbortSignal.timeout(10000),
    })
  } catch (error) {
    console.error('Provider request failed', hostname, error.name)
    throw bad('The service is temporarily unavailable. Please try again.', 502)
  }
  if (response.status === 404) return null
  if (!response.ok) {
    console.error('Provider request returned HTTP error', hostname, response.status)
    throw bad('The service is temporarily unavailable. Please try again.', 502)
  }
  try {
    return await response.json()
  } catch (error) {
    console.error('Provider returned invalid JSON', hostname, error.name)
    throw bad('The service is temporarily unavailable. Please try again.', 502)
  }
}
export async function youtubeProfile(url) {
  if (!youtubeReady())
    throw bad(
      'YouTube lookup is unavailable. Enter details manually for review.',
      503,
    )
  const path = new URL(url).pathname
  const query = new URLSearchParams({
    key: env.YOUTUBE_API_KEY,
    part: 'snippet,statistics',
    ...(path.startsWith('/@')
      ? { forHandle: decodeURIComponent(path.slice(1)) }
      : { id: path.split('/').at(-1) }),
  })
  const result = await request(
    'https://www.googleapis.com/youtube/v3/channels?' + query,
  )
  const row = result?.items?.[0]
  if (!row) throw bad('No matching YouTube channel was found.', 404)
  return {
    title: row.snippet.title.slice(0, 90),
    url: 'https://www.youtube.com/channel/' + row.id,
    description: row.snippet.description,
    audience: Number(row.statistics.subscriberCount || 0),
    views: Number(row.statistics.viewCount || 0),
    videos: Number(row.statistics.videoCount || 0),
    thumbnail:
      row.snippet.thumbnails?.high?.url ||
      row.snippet.thumbnails?.medium?.url ||
      row.snippet.thumbnails?.default?.url ||
      null,
  }
}
export async function youtubeThumbnail(url) {
  let parsed
  try {
    parsed = new URL(url)
  } catch {
    throw bad('YouTube channel image URL is invalid.', 502)
  }
  if (
    parsed.protocol !== 'https:' ||
    !['yt3.ggpht.com', 'yt3.googleusercontent.com'].includes(parsed.hostname)
  )
    throw bad('YouTube returned an unsupported channel image URL.', 502)
  let response
  try {
    response = await fetch(parsed, {
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    })
  } catch {
    throw bad('YouTube channel image could not be fetched.', 502)
  }
  if (!response.ok) throw bad('YouTube channel image could not be fetched.', 502)
  const contentType = response.headers.get('content-type')?.split(';')[0]
  const mime = ['image/jpeg', 'image/png', 'image/webp'].includes(contentType)
    ? contentType
    : null
  const contentLength = Number(response.headers.get('content-length') || 0)
  if (!mime || contentLength > 2 * 1024 * 1024)
    throw bad('YouTube returned an unsupported channel image.', 502)
  const bytes = Buffer.from(await response.arrayBuffer())
  if (!bytes.length || bytes.length > 2 * 1024 * 1024)
    throw bad('YouTube channel image is too large.', 502)
  const valid =
    (mime === 'image/jpeg' && bytes.subarray(0, 3).toString('hex') === 'ffd8ff') ||
    (mime === 'image/png' &&
      bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') ||
    (mime === 'image/webp' &&
      bytes.subarray(0, 4).toString() === 'RIFF' &&
      bytes.subarray(8, 12).toString() === 'WEBP')
  if (!valid) throw bad('YouTube returned an invalid channel image.', 502)
  return { bytes, mime }
}
const apifyActors = {
  instagram: 'apify/instagram-profile-scraper',
  tiktok: 'clockworks/tiktok-scraper',
  facebook: 'apify/facebook-pages-scraper',
}
const imageHosts = [
  'cdninstagram.com',
  'fbcdn.net',
  'tiktokcdn.com',
  'tiktokcdn-eu.com',
  'tiktokcdn-us.com',
]
function isImageHost(hostname) {
  return imageHosts.some(
    (host) => hostname === host || hostname.endsWith('.' + host),
  )
}
function apifyInput(platform, url) {
  if (platform === 'instagram')
    return { usernames: [new URL(url).pathname.slice(1)] }
  if (platform === 'tiktok')
    return {
      profiles: [url],
      resultsPerPage: 1,
      profileScrapeSections: ['videos'],
      shouldDownloadAvatars: false,
      shouldDownloadVideos: false,
    }
  return { startUrls: [{ url }], maxItems: 1 }
}
function matchingProfile(items, platform, url) {
  const expected = new URL(url)
  const username = expected.pathname.replace(/^\/@?/, '').toLowerCase()
  return items.find((item) => {
    if (platform === 'instagram')
      return String(item.username || '').toLowerCase() === username
    if (platform === 'tiktok') {
      const author = item.authorMeta || item
      return (
        String(author.name || author.username || '').toLowerCase() === username
      )
    }
    const profileUrl = item.facebookUrl || item.pageUrl || item.url
    if (!profileUrl) return items.length === 1
    try {
      const actual = new URL(profileUrl)
      const sameProfile =
        actual.hostname.replace(/^(www\.|m\.)/, '') ===
          expected.hostname.replace(/^(www\.|m\.)/, '') &&
        actual.pathname.replace(/\/+$/, '').toLowerCase() ===
          expected.pathname.replace(/\/+$/, '').toLowerCase()
      return (
        sameProfile &&
        (expected.pathname !== '/profile.php' ||
          actual.searchParams.get('id') === expected.searchParams.get('id'))
      )
    } catch {
      return false
    }
  })
}
export async function apifyProfile(platform, url) {
  if (!apifyReady())
    throw bad(
      'Live profile lookup is unavailable. Contact support to enable profile checks.',
      503,
    )
  const actor = apifyActors[platform]
  if (!actor) throw bad('Live profile lookup is unavailable.', 503)
  const actorPath = actor.replace('/', '~')
  let response
  try {
    response = await fetch(
      'https://api.apify.com/v2/acts/' +
        actorPath +
        '/run-sync-get-dataset-items?clean=true&format=json&limit=1&timeout=60',
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + env.APIFY_API_TOKEN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(apifyInput(platform, url)),
        signal: AbortSignal.timeout(65000),
      },
    )
  } catch (error) {
    console.error('Apify profile request failed', platform, error.name)
    throw bad('Live profile lookup failed. Please try again.', 502)
  }
  if (!response.ok) {
    console.error(
      'Apify profile request returned HTTP error',
      platform,
      response.status,
    )
    throw bad(
      response.status === 401 || response.status === 403
        ? 'Live profile lookup is not configured correctly. Contact support.'
        : 'Live profile lookup failed. Please try again.',
      response.status === 401 || response.status === 403 ? 503 : 502,
    )
  }
  let items
  try {
    items = await response.json()
  } catch (error) {
    console.error('Apify returned invalid JSON', platform, error.name)
    throw bad('Live profile lookup failed. Please try again.', 502)
  }
  if (!Array.isArray(items))
    throw bad('Live profile lookup returned invalid data.', 502)
  const item = matchingProfile(items, platform, url)
  if (!item) throw bad('No matching public profile was found.', 404)
  const author = platform === 'tiktok' ? item.authorMeta || item : item
  const normalized = {
    title:
      (platform === 'instagram'
        ? item.fullName
        : platform === 'tiktok'
          ? author.nickName || author.name
          : item.title) || author.username || author.name || '',
    audience: Number(
      platform === 'instagram'
        ? item.followersCount
        : platform === 'tiktok'
          ? author.fans
          : item.followers,
    ),
    videos: Number(
      platform === 'instagram'
        ? item.postsCount
        : platform === 'tiktok'
          ? author.video
          : 0,
    ),
    bio:
      (platform === 'instagram'
        ? item.biography
        : platform === 'tiktok'
          ? author.signature
          : item.intro || item.about_me?.text) || '',
    thumbnail:
      (platform === 'instagram'
        ? item.profilePicUrlHD || item.profilePicUrl
        : platform === 'tiktok'
          ? author.originalAvatarUrl || author.avatar
          : item.profilePictureUrl) || null,
  }
  if (
    typeof normalized.title !== 'string' ||
    !normalized.title ||
    !Number.isSafeInteger(normalized.audience) ||
    normalized.audience < 0 ||
    !Number.isSafeInteger(normalized.videos) ||
    normalized.videos < 0 ||
    typeof normalized.bio !== 'string'
  )
    throw bad('Live profile lookup returned incomplete data.', 502)
  normalized.title = normalized.title.slice(0, 90)
  return normalized
}
export async function socialThumbnail(url) {
  let parsed
  try {
    parsed = new URL(url)
  } catch {
    throw bad('Profile image URL is invalid.', 502)
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.username ||
    parsed.password ||
    parsed.port ||
    !isImageHost(parsed.hostname)
  )
    throw bad('The profile image source is unsupported.', 502)
  let response
  try {
    response = await fetch(parsed, {
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    })
  } catch {
    throw bad('Profile image could not be fetched.', 502)
  }
  if (!response.ok) throw bad('Profile image could not be fetched.', 502)
  const contentType = response.headers.get('content-type')?.split(';')[0]
  const mime = ['image/jpeg', 'image/png', 'image/webp'].includes(contentType)
    ? contentType
    : null
  const contentLength = Number(response.headers.get('content-length') || 0)
  if (!mime || contentLength > 2 * 1024 * 1024)
    throw bad('The profile image is unsupported.', 502)
  const bytes = Buffer.from(await response.arrayBuffer())
  if (!bytes.length || bytes.length > 2 * 1024 * 1024)
    throw bad('The profile image is too large.', 502)
  const valid =
    (mime === 'image/jpeg' && bytes.subarray(0, 3).toString('hex') === 'ffd8ff') ||
    (mime === 'image/png' &&
      bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') ||
    (mime === 'image/webp' &&
      bytes.subarray(0, 4).toString() === 'RIFF' &&
      bytes.subarray(8, 12).toString() === 'WEBP')
  if (!valid) throw bad('The profile image is invalid.', 502)
  return { bytes, mime }
}
export function sumsub(method, path, body = '') {
  const ts = String(Math.floor(Date.now() / 1000))
  const signature = createHmac('sha256', env.SUMSUB_SECRET)
    .update(ts + method + path + body)
    .digest('hex')
  return request('https://api.sumsub.com' + path, {
    method,
    body: body || undefined,
    headers: {
      'Content-Type': 'application/json',
      'X-App-Token': env.SUMSUB_APP_TOKEN,
      'X-App-Access-Ts': ts,
      'X-App-Access-Sig': signature,
    },
  })
}
export async function binance(path, payload) {
  const ts = String(Date.now())
  const nonce = code(16)
  const body = JSON.stringify(payload)
  const signature = createHmac('sha512', env.BINANCE_PAY_SECRET)
    .update(ts + '\n' + nonce + '\n' + body + '\n')
    .digest('hex')
    .toUpperCase()
  const result = await request(
    'https://bpay.binanceapi.com/binancepay/openapi' + path,
    {
      method: 'POST',
      body,
      headers: {
        'Content-Type': 'application/json',
        'BinancePay-Timestamp': ts,
        'BinancePay-Nonce': nonce,
        'BinancePay-Certificate-SN': env.BINANCE_PAY_KEY,
        'BinancePay-Signature': signature,
      },
    },
  )
  if (result?.status !== 'SUCCESS')
    throw bad('Binance Pay could not process the request.', 502)
  return result.data
}
const heleketJson = (payload) => JSON.stringify(payload).replace(/\//g, '\\/')
export function heleketSignature(payload, apiKey = env.HELEKET_API_KEY || '') {
  const encoded = Buffer.from(heleketJson(payload)).toString('base64')
  return createHash('md5').update(encoded + apiKey).digest('hex')
}
export function verifyHeleketSignature(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload))
    return false
  const { sign, ...data } = payload
  if (typeof sign !== 'string' || !/^[a-f\d]{32}$/i.test(sign)) return false
  const expected = Buffer.from(heleketSignature(data), 'hex')
  const actual = Buffer.from(sign, 'hex')
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}
async function heleket(payload) {
  const body = heleketJson(payload)
  const response = await request('https://api.heleket.hk/v1/payment', {
    method: 'POST',
    body,
    headers: {
      'Content-Type': 'application/json',
      merchant: env.HELEKET_MERCHANT_ID,
      sign: heleketSignature(payload),
    },
  })
  if (Number(response?.state) !== 0 || !response?.result)
    throw bad('Heleket could not create the payment invoice.', 502)
  return response.result
}
function safeCheckout(value) {
  try {
    const url = new URL(value)
    if (url.protocol === 'https:' && !url.username && !url.password)
      return url.toString()
  } catch {}
  throw bad('The provider returned an invalid checkout URL.', 502)
}
function card(path, payload) {
  return request(env.CARD_BRIDGE_URL.replace(/\/$/, '') + path, {
    method: 'POST',
    body: JSON.stringify(payload),
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + env.CARD_BRIDGE_SECRET,
    },
  })
}
export async function createCheckout(payment) {
  const trade = String(payment._id)
  const returnUrl = origin + '/app/wallet?payment=' + trade
  if (payment.method === 'heleket') {
    if (!heleketReady())
      throw bad('Heleket payments are awaiting provider configuration.', 503)
    const invoice = await heleket({
      amount: (payment.amount / 100).toFixed(2),
      currency: 'USD',
      order_id: trade,
      url_return: returnUrl,
      url_callback: apiOrigin + '/api/integrations/heleket',
    })
    if (
      invoice.order_id !== trade ||
      typeof invoice.uuid !== 'string' ||
      !invoice.uuid
    )
      throw bad('Heleket returned an invalid payment invoice.', 502)
    return {
      checkoutUrl: safeCheckout(invoice.url),
      heleketUuid: invoice.uuid,
    }
  }
  if (payment.method === 'card') {
    const checkout = await card('/checkout', {
      reference: trade,
      amount: payment.amount,
      currency: 'USD',
      returnUrl,
    })
    return { checkoutUrl: safeCheckout(checkout?.checkoutUrl) }
  }
  const order = await binance('/v3/order', {
    env: { terminalType: 'WEB' },
    merchantTradeNo: trade,
    orderAmount: payment.amount / 100,
    currency: 'USDT',
    description: 'Accswap marketplace balance',
    goodsDetails: [
      {
        goodsType: '02',
        goodsCategory: 'Z000',
        referenceGoodsId: trade,
        goodsName: 'Accswap balance',
      },
    ],
    returnUrl,
    cancelUrl: returnUrl,
  })
  return {
    checkoutUrl: safeCheckout(order.checkoutUrl),
    prepayId: order.prepayId,
    ...(typeof order.qrContent === 'string' && order.qrContent.length <= 1024
      ? { qrContent: order.qrContent }
      : {}),
  }
}
export async function checkCheckout(payment) {
  const reference = String(payment._id)
  if (payment.method === 'card') {
    const result = await card('/status', { reference })
    return (
      result?.status === 'paid' &&
      result?.reference === reference &&
      result?.amount === payment.amount &&
      result?.currency === 'USD'
    )
  }
  const result = await binance('/v2/order/query', {
    merchantTradeNo: reference,
  })
  if (result?.status !== 'PAID') return false
  if (
    result.merchantTradeNo !== reference ||
    result.prepayId !== payment.prepayId ||
    result.currency !== 'USDT' ||
    Number(result.totalFee) !== payment.amount / 100
  ) {
    throw bad('Payment details do not match this order.', 409)
  }
  return true
}
