import { createHmac } from 'node:crypto'
import { bad, code, demo, env, origin } from './core.js'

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
async function request(url, options) {
  try {
    const response = await fetch(url, {
      ...options,
      signal: AbortSignal.timeout(10000),
    })
    if (response.status === 404) return null
    if (!response.ok) throw new Error('Upstream status ' + response.status)
    return await response.json()
  } catch (error) {
    console.error('Provider request failed', new URL(url).hostname, error.name)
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
    title: row.snippet.title,
    url: 'https://www.youtube.com/channel/' + row.id,
    description: row.snippet.description,
    audience: Number(row.statistics.subscriberCount || 0),
    views: Number(row.statistics.viewCount || 0),
    videos: Number(row.statistics.videoCount || 0),
  }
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
