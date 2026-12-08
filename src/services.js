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
export const changeNowNetworks = {
  TRC20: { currency: 'usdt', network: 'trx', asset: 'USDT' },
  ERC20: { currency: 'usdt', network: 'eth', asset: 'USDT' },
  BTC: { currency: 'btc', network: 'btc', asset: 'BTC' },
}
const changeNowApiReady = () => Boolean(!demo && env.CHANGENOW_API_KEY)
export const changeNowReady = () =>
  Boolean(
    changeNowApiReady() &&
      isBep20Address(env.CHANGENOW_PAYOUT_ADDRESS || ''),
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
    let detail
    try {
      const body = await response.json()
      const message =
        typeof body?.message === 'string'
          ? body.message
          : typeof body?.error === 'string'
            ? body.error
            : ''
      detail = [env.HELEKET_API_KEY, env.HELEKET_MERCHANT_ID]
        .filter(Boolean)
        .reduce((text, secret) => text.replaceAll(secret, '[redacted]'), message)
        .replace(/[\r\n\t]/g, ' ')
        .slice(0, 200)
    } catch {
      detail = ''
    }
    console.error(
      'Provider request returned HTTP error',
      hostname,
      response.status,
      detail,
    )
    throw bad('The service is temporarily unavailable. Please try again.', 502)
  }
  try {
    return await response.json()
  } catch (error) {
    console.error('Provider returned invalid JSON', hostname, error.name)
    throw bad('The service is temporarily unavailable. Please try again.', 502)
  }
}
async function changeNowRequest(url, options) {
  let response
  try {
    response = await fetch(url, {
      ...options,
      signal: AbortSignal.timeout(10000),
    })
  } catch (error) {
    console.error('ChangeNOW request failed', error.name)
    throw bad('ChangeNOW is temporarily unavailable. Please try again.', 502)
  }
  if (response.status === 404) return null
  if (!response.ok) {
    console.error('ChangeNOW request returned HTTP error', response.status)
    if ([401, 403].includes(response.status))
      throw bad(
        'ChangeNOW fixed-rate access is unavailable. Verify the partner API key and enable the required endpoints.',
        503,
      )
    if (response.status === 400)
      throw bad(
        'ChangeNOW rejected this fixed-rate network or amount. Choose another supported option.',
        503,
      )
    throw bad('ChangeNOW is temporarily unavailable. Please try again.', 502)
  }
  try {
    return await response.json()
  } catch (error) {
    console.error('ChangeNOW returned invalid JSON', error.name)
    throw bad('ChangeNOW returned an invalid response. Please try again.', 502)
  }
}
const changeNowAmount = (value) => {
  if (
    (typeof value !== 'string' && typeof value !== 'number') ||
    !/^\d+(?:\.\d{1,18})?$/.test(String(value))
  )
    return ''
  const amount = String(value).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')
  return Number(amount) > 0 ? amount : ''
}
const changeNowAmountsEqual = (left, right) => {
  const a = changeNowAmount(left)
  const b = changeNowAmount(right)
  return Boolean(a && b && a === b)
}
const changeNowQuery = (path, params) =>
  'https://api.changenow.io/v2/' + path + '?' + new URLSearchParams(params)
export const changeNowFeeCents = (amount) => Math.round((amount * 2) / 100)
export async function createChangeNowCheckout(payment, selectedNetwork) {
  if (!changeNowReady())
    throw bad('ChangeNOW Crypto Pay is awaiting backend configuration.', 503)
  const network = changeNowNetworks[selectedNetwork]
  if (!network) throw bad('Choose a supported ChangeNOW network.')
  const toAmountCents = payment.amount + changeNowFeeCents(payment.amount)
  const toAmount = (toAmountCents / 100).toFixed(2)
  const pair = {
    fromCurrency: network.currency,
    fromNetwork: network.network,
    toCurrency: 'usdt',
    toNetwork: 'bsc',
    flow: 'fixed-rate',
  }
  const pairs = await changeNowRequest(
    changeNowQuery('exchange/available-pairs', pair),
    { headers: { 'x-changenow-api-key': env.CHANGENOW_API_KEY } },
  )
  if (
    !Array.isArray(pairs) ||
    !pairs.some(
      (item) =>
        item.fromCurrency === pair.fromCurrency &&
        item.fromNetwork === pair.fromNetwork &&
        item.toCurrency === pair.toCurrency &&
        item.toNetwork === pair.toNetwork &&
        item.flow?.['fixed-rate'] === true,
    )
  )
    throw bad(
      'ChangeNOW fixed-rate payments are unavailable for this network.',
      503,
    )
  const range = await changeNowRequest(changeNowQuery('exchange/range', pair), {
    headers: { 'x-changenow-api-key': env.CHANGENOW_API_KEY },
  })
  const quote = await changeNowRequest(
    changeNowQuery('exchange/estimated-amount', {
      ...pair,
      fromAmount: '',
      toAmount,
      type: 'reverse',
      useRateId: 'true',
    }),
    { headers: { 'x-changenow-api-key': env.CHANGENOW_API_KEY } },
  )
  const fromAmount = changeNowAmount(quote?.fromAmount)
  const expectedToAmount = changeNowAmount(quote?.toAmount)
  const minimum = Number(range?.minAmount)
  const maximum =
    range?.maxAmount == null ? null : Number(range.maxAmount)
  if (
    !fromAmount ||
    !expectedToAmount ||
    typeof quote?.rateId !== 'string' ||
    !quote.rateId ||
    !Number.isFinite(minimum) ||
    Number(fromAmount) < minimum ||
    (maximum !== null &&
      (!Number.isFinite(maximum) || Number(fromAmount) > maximum)) ||
    !changeNowAmountsEqual(expectedToAmount, toAmount)
  )
    throw bad(
      'ChangeNOW could not quote this fixed-rate deposit amount. Choose a different amount or network.',
      503,
    )
  const validUntil = new Date(quote.validUntil)
  if (!Number.isFinite(validUntil.getTime()) || validUntil <= new Date())
    throw bad('ChangeNOW returned an expired payment quote. Please try again.', 502)
  const created = await changeNowRequest('https://api.changenow.io/v2/exchange', {
    method: 'POST',
    body: JSON.stringify({
      ...pair,
      fromAmount: '',
      toAmount,
      type: 'reverse',
      rateId: quote.rateId,
      address: env.CHANGENOW_PAYOUT_ADDRESS,
    }),
    headers: {
      'Content-Type': 'application/json',
      'x-changenow-api-key': env.CHANGENOW_API_KEY,
    },
  })
  const depositExpiresAt = new Date(created?.validUntil)
  if (
    !created ||
    typeof created.id !== 'string' ||
    !/^[a-z\d]{14}$/i.test(created.id) ||
    typeof created.payinAddress !== 'string' ||
    !created.payinAddress ||
    created.fromCurrency !== pair.fromCurrency ||
    created.fromNetwork !== pair.fromNetwork ||
    created.toCurrency !== pair.toCurrency ||
    created.toNetwork !== pair.toNetwork ||
    !changeNowAmountsEqual(created.fromAmount, fromAmount) ||
    !changeNowAmountsEqual(created.toAmount, expectedToAmount) ||
    created.payoutAddress?.toLowerCase() !==
      env.CHANGENOW_PAYOUT_ADDRESS.toLowerCase() ||
    !Number.isFinite(depositExpiresAt.getTime()) ||
    depositExpiresAt <= new Date()
  )
    throw bad('ChangeNOW returned invalid payment instructions.', 502)
  return {
    network: selectedNetwork,
    asset: network.asset,
    changeNowId: created.id,
    changeNowPayinAddress: created.payinAddress,
    changeNowPayinAmount: fromAmount,
    changeNowExpectedToAmount: expectedToAmount,
    changeNowValidUntil: depositExpiresAt,
    changeNowPayoutAddress: env.CHANGENOW_PAYOUT_ADDRESS,
    changeNowFromCurrency: pair.fromCurrency,
    changeNowFromNetwork: pair.fromNetwork,
    changeNowToCurrency: pair.toCurrency,
    changeNowToNetwork: pair.toNetwork,
    changeNowFee: changeNowFeeCents(payment.amount),
    changeNowProviderStatus: 'new',
  }
}
export async function getChangeNowStatus(payment) {
  if (!changeNowApiReady())
    throw bad('ChangeNOW payment verification is unavailable.', 503)
  return changeNowRequest(
    changeNowQuery('exchange/by-id', { id: payment.changeNowId }),
    { headers: { 'x-changenow-api-key': env.CHANGENOW_API_KEY } },
  )
}
export function interpretChangeNowStatus(payment, result) {
  const details = {
    changeNowProviderStatus:
      typeof result?.status === 'string' ? result.status : 'unknown',
    changeNowReceivedAmount: changeNowAmount(result?.amountFrom) || null,
    changeNowReceivedToAmount: changeNowAmount(result?.amountTo) || null,
    changeNowPayinHash:
      typeof result?.payinHash === 'string' ? result.payinHash : null,
    changeNowPayoutHash:
      typeof result?.payoutHash === 'string' ? result.payoutHash : null,
  }
  const exactOrder =
    result?.id === payment.changeNowId &&
    result.fromCurrency === payment.changeNowFromCurrency &&
    result.fromNetwork === payment.changeNowFromNetwork &&
    result.toCurrency === payment.changeNowToCurrency &&
    result.toNetwork === payment.changeNowToNetwork &&
    result.payinAddress === payment.changeNowPayinAddress &&
    typeof result.payoutAddress === 'string' &&
    result.payoutAddress.toLowerCase() ===
      payment.changeNowPayoutAddress.toLowerCase()
  if (!exactOrder) return { status: 'review', details }
  if (
    result.status === 'finished' &&
    changeNowAmountsEqual(
      result.expectedAmountFrom,
      payment.changeNowPayinAmount,
    ) &&
    changeNowAmountsEqual(result.amountFrom, payment.changeNowPayinAmount) &&
    changeNowAmountsEqual(
      result.expectedAmountTo,
      payment.changeNowExpectedToAmount,
    ) &&
    changeNowAmountsEqual(
      result.amountTo,
      payment.changeNowExpectedToAmount,
    )
  )
    return { status: 'paid', details }
  if (['failed', 'refunded'].includes(result.status))
    return { status: 'rejected', details }
  if (
    ['new', 'waiting', 'confirming', 'exchanging', 'sending', 'verifying'].includes(
      result.status,
    )
  )
    return { status: 'pending', details }
  return { status: 'review', details }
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
  if (payment.method === 'changenow')
    return createChangeNowCheckout(payment, payment.network)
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
