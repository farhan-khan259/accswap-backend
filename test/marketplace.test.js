import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { once } from 'node:events'
import express from 'express'
import { ObjectId } from 'mongodb'
import {
  apiOrigin,
  addCalendarMonths,
  channelUrl,
  defaults,
  fee,
  hasPremium,
  origin,
  platform,
  premiumPrice,
  publicUser,
  settingsSchema,
  hashPassword,
} from '../src/core.js'
import {
  dealsRoutes,
  canReleaseDeal,
  resolveDeal,
  dealStartInput,
  creditHeleketPayment,
  fundDeal,
  paymentAvailability,
  reconcilePayment,
  reviewChangeNowDeposit,
  reviewManualDeposit,
  splitFee,
  walletUpgradeInput,
} from '../src/deals.js'

test('admin refund restores original wallet buckets once and closes the deal', async () => {
  const buyer = new ObjectId(), seller = new ObjectId(), dealId = new ObjectId(), listingId = new ObjectId()
  const deal = { _id: dealId, buyer, seller, listing: listingId, status: 'seven_day_hold', platform: 'youtube', title: 'Channel', funded: { credits: 100, crypto: 2000 }, timeline: [] }
  const state = { balance: { credits: 0, crypto: 0, earnings: 0 }, ledger: [], listing: 'reserved', notices: [] }
  const db = { collection(name) {
    if (name === 'deals') return {
      findOne: async () => ({ ...deal }),
      updateOne: async (filter, update) => { if (filter.status !== deal.status) return { modifiedCount: 0 }; Object.assign(deal, update.$set); deal.timeline.push(update.$push.timeline); return { modifiedCount: 1 } },
    }
    if (name === 'balances') return { updateOne: async (_filter, update) => { for (const [key, value] of Object.entries(update.$inc || {})) state.balance[key] += value; return { matchedCount: 1 } } }
    if (name === 'ledger') return { insertOne: async (entry) => { state.ledger.push(entry) } }
    if (name === 'listings') return { updateOne: async (_filter, update) => { state.listing = update.$set.status } }
    if (name === 'users') return { findOne: async () => ({ _id: seller, blocked: false }) }
    if (name === 'deal_credentials') return { deleteOne: async () => ({}) }
    if (name === 'notifications') return { insertOne: async (entry) => { state.notices.push(entry) } }
    return { insertOne: async () => ({}) }
  } }
  const client = { withSession: (callback) => callback({ withTransaction: (operation) => operation() }) }
  await resolveDeal(db, client, dealId, 'refund', new ObjectId(), 'Refund approved')
  assert.deepEqual(state.balance, { credits: 100, crypto: 2000, earnings: 0 })
  assert.equal(deal.status, 'refunded')
  assert.equal(state.listing, 'live')
  assert.equal(state.notices.length, 2)
  await assert.rejects(resolveDeal(db, client, dealId, 'refund', new ObjectId(), 'Refund again'), /already closed/)
  assert.equal(state.ledger.length, 1)
})

test('escrow release requires the correct platform stage and elapsed YouTube hold', () => {
  const now = new Date('2026-01-08T00:00:00Z')
  const youtube = { escrowWorkflow: 2, platform: 'youtube', status: 'seven_day_hold', releaseAt: new Date('2026-01-08T00:00:01Z') }
  assert.equal(canReleaseDeal(youtube, now), false)
  assert.equal(canReleaseDeal({ ...youtube, releaseAt: now }, now), true)
  assert.equal(canReleaseDeal({ ...youtube, releaseAt: 'invalid' }, now), false)
  assert.equal(canReleaseDeal({ ...youtube, status: 'payment_received' }, now), false)
  for (const platform of ['facebook', 'instagram', 'tiktok']) {
    assert.equal(canReleaseDeal({ escrowWorkflow: 2, platform, status: 'account_secured' }, now), false)
    assert.equal(canReleaseDeal({ escrowWorkflow: 2, platform, status: 'payment_received' }, now), true)
  }
  assert.equal(canReleaseDeal({ platform: 'youtube', status: 'confirmed', releaseAt: now }, now), true)
})
import { oauthDestination } from '../src/auth.js'
import {
  apifyProfile,
  isBep20Address,
  isBitcoinAddress,
  isTrc20Address,
  youtubeThumbnail,
  heleketOriginsReady,
  heleketSignature,
  verifyHeleketSignature,
  changeNowFeeCents,
  createChangeNowCheckout,
  interpretChangeNowStatus,
} from '../src/services.js'
import { authRoutes } from '../src/auth.js'
import { adminRoutes } from '../src/admin.js'
import { chatRoutes } from '../src/chat.js'
import { listingCreatedYear, marketRoutes } from '../src/market.js'
import { notificationEmail, renderEmail, smtpTransportOptions } from '../src/mail.js'

test('notification emails use event-specific content and keep messages private', () => {
  const user = { name: 'Alex <User>', email: 'alex@example.com' }
  const chat = notificationEmail({ title: 'New message in private thread', body: 'private text', href: '/app/chat/123' }, user, 'https://accswap.com')
  assert.equal(chat.subject, 'Accswap: You have a new message')
  assert.equal(chat.actionUrl, 'https://accswap.com/app/chat/123')
  assert.ok(!JSON.stringify(chat).includes('private text'))
  const rendered = renderEmail(chat)
  assert.ok(rendered.html.includes('Alex &lt;User&gt;'))
  const deal = notificationEmail({ title: 'Deal payment_sent', href: '/app/deals/123' }, user, 'https://accswap.com')
  assert.match(deal.intro, /payment as sent/)
  assert.equal(deal.subject, 'Accswap: Deal Payment Sent')
  const badLink = notificationEmail({ title: 'Update', href: 'https://example.com/' }, user, 'https://accswap.com')
  assert.equal(badLink.actionUrl, 'https://accswap.com/app/notifications')
})
import { encryptCredentials, decryptCredentials } from '../src/credentials.js'
import { displayAmount } from '../../frontend/src/preferences.js'

test('seller chat inbox repairs membership on an existing deal thread', async () => {
  const buyerId = new ObjectId()
  const sellerId = new ObjectId()
  const deal = {
    _id: new ObjectId(),
    buyer: buyerId,
    seller: sellerId,
    status: 'funded',
    updatedAt: new Date(),
  }
  const thread = {
    _id: new ObjectId(),
    kind: 'deal',
    source: deal._id,
    members: [buyerId],
    updatedAt: new Date(),
  }
  const cursor = (rows) => ({
    sort() {
      return this
    },
    limit() {
      return this
    },
    async toArray() {
      return rows
    },
  })
  const database = {
    collection(name) {
      if (name === 'deals')
        return { find: () => cursor([deal]) }
      if (name === 'threads')
        return {
          find: ({ members } = {}) =>
            cursor(
              thread.members.some((member) => String(member) === String(members))
                ? [thread]
                : [],
            ),
          findOne: async () => null,
          updateMany: async (filter, update) => {
            if (
              filter.kind === 'deal' &&
              filter.source.$in.some((id) => String(id) === String(thread.source)) &&
              !thread.members.some(
                (member) => String(member) === String(filter.members.$ne),
              )
            )
              thread.members.push(update.$addToSet.members)
          },
        }
      if (name === 'users')
        return {
          find: () =>
            cursor([
              { _id: buyerId, name: 'Buyer', username: 'buyer' },
              { _id: sellerId, name: 'Seller', username: 'seller' },
            ]),
        }
      return {}
    },
  }
  const app = express()
  app.use(express.json())
  app.use((req, _res, next) => {
    req.user = { _id: sellerId }
    next()
  })
  app.use('/api', chatRoutes(database, {}, async () => ({})).router)
  app.use((error, _req, res, _next) =>
    res.status(error.status || 500).json({ error: error.message }),
  )
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/api/chat`)
    assert.equal(response.status, 200)
    const rows = await response.json()
    assert.equal(rows[0]._id, thread._id.toString())
    assert.ok(thread.members.some((member) => String(member) === String(sellerId)))
  } finally {
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    )
  }
})

test('deal access email is hidden from sellers but remains visible to buyers', async () => {
  const buyerId = new ObjectId()
  const sellerId = new ObjectId()
  const deal = {
    _id: new ObjectId(),
    buyer: buyerId,
    seller: sellerId,
    accessEmail: 'buyer@example.com',
    createdAt: new Date(),
  }
  const cursor = (rows) => ({
    sort() {
      return this
    },
    limit() {
      return this
    },
    async toArray() {
      return rows
    },
  })
  const database = {
    collection(name) {
      if (name === 'deals')
        return {
          find: () => cursor([deal]),
          findOne: async () => deal,
        }
      return {}
    },
  }
  let userId = sellerId
  const app = express()
  app.use((req, _res, next) => {
    req.user = { _id: userId }
    next()
  })
  app.use('/api', dealsRoutes(database, {}, async () => ({})))
  app.use((error, _req, res, _next) =>
    res.status(error.status || 500).json({ error: error.message }),
  )
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  try {
    const sellerList = await fetch(`http://127.0.0.1:${address.port}/api/deals`)
    assert.equal(sellerList.status, 200)
    assert.equal(Object.hasOwn((await sellerList.json())[0], 'accessEmail'), false)

    const sellerDetail = await fetch(
      `http://127.0.0.1:${address.port}/api/deals/${deal._id}`,
    )
    assert.equal(sellerDetail.status, 200)
    assert.equal(Object.hasOwn(await sellerDetail.json(), 'accessEmail'), false)

    userId = buyerId
    const buyerDetail = await fetch(
      `http://127.0.0.1:${address.port}/api/deals/${deal._id}`,
    )
    assert.equal(buyerDetail.status, 200)
    assert.equal((await buyerDetail.json()).accessEmail, 'buyer@example.com')
  } finally {
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    )
  }
})

test('listing created year accepts a calendar year such as 2020', () => {
  assert.equal(listingCreatedYear.parse(2020), 2020)
  assert.throws(() => listingCreatedYear.parse(new Date().getFullYear() + 1))
  assert.throws(() => listingCreatedYear.parse(1899))
})

test('private deal credentials are encrypted and bound to their deal', () => {
  const previous = process.env.DEAL_CREDENTIALS_KEY
  process.env.DEAL_CREDENTIALS_KEY = '12'.repeat(32)
  try {
    const data = { username: 'account', password: ' secret ', recovery: 'backup' }
    const encrypted = encryptCredentials(data, 'deal-one')
    assert.equal(JSON.stringify(encrypted).includes('secret'), false)
    assert.deepEqual(decryptCredentials(encrypted, 'deal-one'), data)
    assert.throws(() => decryptCredentials(encrypted, 'deal-two'))
    assert.throws(() => decryptCredentials({ ...encrypted, tag: Buffer.alloc(16).toString('base64') }, 'deal-one'))
  } finally {
    if (previous === undefined) delete process.env.DEAL_CREDENTIALS_KEY
    else process.env.DEAL_CREDENTIALS_KEY = previous
  }
})

test('platform URLs are normalized and restricted to channel paths', () => {
  assert.equal(
    channelUrl('https://m.youtube.com/@sample/?ref=abc', 'youtube'),
    'https://www.youtube.com/@sample',
  )
  assert.equal(
    channelUrl('https://www.tiktok.com/@sample', 'tiktok'),
    'https://www.tiktok.com/@sample',
  )
  assert.equal(
    channelUrl('https://m.facebook.com/trailjournal/?ref=share', 'facebook'),
    'https://www.facebook.com/trailjournal',
  )
  assert.equal(
    channelUrl(
      'https://www.facebook.com/profile.php?id=123456',
      'facebook',
    ),
    'https://www.facebook.com/profile.php?id=123456',
  )
  assert.equal(
    channelUrl(
      'https://m.instagram.com/sample.creator_1/?igsh=abc',
      'instagram',
    ),
    'https://www.instagram.com/sample.creator_1',
  )
  assert.equal(platform.parse('instagram'), 'instagram')
  assert.ok(defaults.enabledPlatforms.includes('instagram'))
  for (const url of [
    'https://youtube.com.evil.test/@sample',
    'https://youtube.com/watch?v=123',
    'https://u:p@youtube.com/@sample',
    'http://youtube.com/@sample',
    'https://facebook.com.evil.test/trailjournal',
    'https://facebook.com/groups/trailjournal',
    'https://facebook.com/profile.php',
  ]) {
    assert.throws(() =>
      channelUrl(url, url.includes('facebook') ? 'facebook' : 'youtube'),
    )
  }
  for (const url of [
    'https://instagram.com.evil.test/sample',
    'https://instagram.com/p/123456',
    'https://instagram.com/reel/123456',
    'https://instagram.com/sample..creator',
    'https://instagram.com/sample.',
    'http://instagram.com/sample',
  ])
    assert.throws(() => channelUrl(url, 'instagram'))
})

test('branded email template includes the logo, action, and safe escaped content', () => {
  const rendered = renderEmail({
    subject: 'Verify your Accswap email',
    intro: 'Welcome <friend>.',
    code: '12345678',
    actionUrl: 'https://accswap.example/auth?verify=token',
    actionLabel: 'Verify email address',
    note: 'If this was not you, ignore this email.',
  })

  assert.match(rendered.html, /src="cid:accswap-logo"/)
  assert.match(rendered.html, /Verify email address/)
  assert.match(rendered.html, /Welcome &lt;friend&gt;\./)
  assert.doesNotMatch(rendered.html, /Welcome <friend>/)
  assert.match(rendered.text, /Your code: 12345678/)
  assert.match(rendered.text, /https:\/\/accswap\.example\/auth\?verify=token/)
  assert.throws(() =>
    renderEmail({
      subject: 'Unsafe action',
      intro: 'Example',
      actionUrl: 'javascript:alert(1)',
      actionLabel: 'Continue',
    }),
  )
})

test('SMTP transport uses STARTTLS on port 587 and requires credentials', () => {
  const config = {
    SMTP_HOST: 'smtp-relay.brevo.com',
    SMTP_PORT: '587',
    SMTP_USER: 'smtp-login@smtp-brevo.com',
    SMTP_PASS: 'test-smtp-key',
    SMTP_SECURE: 'false',
  }
  const options = smtpTransportOptions(config)
  assert.equal(options.host, 'smtp-relay.brevo.com')
  assert.equal(options.port, 587)
  assert.equal(options.secure, false)
  assert.equal(options.requireTLS, true)
  assert.deepEqual(options.auth, {
    user: 'smtp-login@smtp-brevo.com',
    pass: 'test-smtp-key',
  })
  assert.equal(smtpTransportOptions({ ...config, SMTP_PASS: '' }), null)
  const secureOptions = smtpTransportOptions({
    ...config,
    SMTP_PORT: '465',
    SMTP_SECURE: 'true',
  })
  assert.equal(secureOptions.secure, true)
  assert.equal(secureOptions.requireTLS, false)
  assert.equal(smtpTransportOptions({ ...config, SMTP_PORT: 'invalid' }), null)
})

test('Apify profile lookups use the platform Actor and normalize live fields', async () => {
  const originalFetch = globalThis.fetch
  const originalToken = process.env.APIFY_API_TOKEN
  process.env.APIFY_API_TOKEN = 'test-apify-token'
  const requests = []
  globalThis.fetch = async (url, options) => {
    requests.push({ url: String(url), options })
    const items = String(url).includes('instagram-profile-scraper')
      ? [
          {
            username: 'sample',
            fullName: 'Sample Creator',
            followersCount: 1234,
            postsCount: 56,
            biography: 'Live Instagram bio ACC-ABCDE',
            profilePicUrlHD: 'https://scontent.cdninstagram.com/avatar.jpg',
          },
        ]
      : String(url).includes('tiktok-scraper')
        ? [
            {
              authorMeta: {
                name: 'sample',
                nickName: 'Sample TikTok',
                fans: 2345,
                video: 67,
                signature: 'Live TikTok bio ACC-ABCDE',
                avatar: 'https://p16.tiktokcdn.com/avatar.jpg',
              },
            },
          ]
        : [
            {
              pageUrl: 'https://www.facebook.com/sample',
              title: 'Sample Page',
              followers: 3456,
              intro: 'Live Facebook bio ACC-ABCDE',
              profilePictureUrl: 'https://scontent.fbcdn.net/avatar.jpg',
            },
          ]
    return new Response(JSON.stringify(items), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }
  try {
    const profiles = [
      ['instagram', 'https://www.instagram.com/sample', 1234, 'Live Instagram bio'],
      ['tiktok', 'https://www.tiktok.com/@sample', 2345, 'Live TikTok bio'],
      ['facebook', 'https://www.facebook.com/sample', 3456, 'Live Facebook bio'],
    ]
    for (const [platformName, url, audience, bio] of profiles) {
      const result = await apifyProfile(platformName, url)
      assert.equal(result.audience, audience)
      assert.equal(result.bio, bio + ' ACC-ABCDE')
    }
    assert.match(requests[0].url, /apify~instagram-profile-scraper/)
    assert.deepEqual(JSON.parse(requests[0].options.body), {
      usernames: ['sample'],
    })
    assert.match(requests[1].url, /clockworks~tiktok-scraper/)
    assert.deepEqual(JSON.parse(requests[1].options.body), {
      profiles: ['https://www.tiktok.com/@sample'],
      resultsPerPage: 1,
      profileScrapeSections: ['videos'],
      shouldDownloadAvatars: false,
      shouldDownloadVideos: false,
    })
    assert.match(requests[2].url, /apify~facebook-pages-scraper/)
    assert.deepEqual(JSON.parse(requests[2].options.body), {
      startUrls: [{ url: 'https://www.facebook.com/sample' }],
      maxItems: 1,
    })
    assert.equal(
      requests[2].options.headers.Authorization,
      'Bearer test-apify-token',
    )
    assert.ok(
      requests.every(({ url: requestUrl }) =>
        !requestUrl.includes('test-apify-token'),
      ),
    )
  } finally {
    globalThis.fetch = originalFetch
    if (originalToken === undefined) delete process.env.APIFY_API_TOKEN
    else process.env.APIFY_API_TOKEN = originalToken
  }
})
test('ChangeNOW remains independent and unavailable without credentials', () => {
  assert.equal(defaults.enableHeleket, true)
  assert.equal(defaults.enableChangeNow, true)
  const originalKey = process.env.CHANGENOW_API_KEY
  const originalAddress = process.env.CHANGENOW_PAYOUT_ADDRESS
  delete process.env.CHANGENOW_API_KEY
  delete process.env.CHANGENOW_PAYOUT_ADDRESS
  try {
    const methods = paymentAvailability({
      ...defaults,
      enableBinance: true,
      enableCard: true,
      enableHeleket: true,
      enableChangeNow: true,
    })
    assert.deepEqual(
      Object.fromEntries(
        ['usdt_bep20', 'usdt_trc20', 'bitcoin_btc', 'card'].map((method) => [
          method,
          methods[method],
        ]),
      ),
      {
        usdt_bep20: false,
        usdt_trc20: false,
        bitcoin_btc: false,
        card: false,
      },
    )
    assert.equal(methods.changenow, false)
  } finally {
    if (originalKey === undefined) delete process.env.CHANGENOW_API_KEY
    else process.env.CHANGENOW_API_KEY = originalKey
    if (originalAddress === undefined)
      delete process.env.CHANGENOW_PAYOUT_ADDRESS
    else process.env.CHANGENOW_PAYOUT_ADDRESS = originalAddress
  }
})
test('local Heleket checkout requires a public HTTPS callback URL', () => {
  assert.equal(
    heleketOriginsReady(
      'http://localhost:5173',
      'https://tunnel.example/api',
      'development',
    ),
    true,
  )
  assert.equal(
    heleketOriginsReady(
      'http://localhost:5173',
      'http://localhost:3200',
      'development',
    ),
    false,
  )
  assert.equal(
    heleketOriginsReady(
      'http://localhost:5173',
      'https://tunnel.example/api',
      'production',
    ),
    false,
  )
})
test('Heleket signatures reject changed webhook fields', () => {
  const notification = {
    order_id: '0123456789abcdef01234567',
    amount: '1.00',
    currency: 'USD',
    status: 'paid',
    url: 'https://checkout.heleket.hk/invoice/123',
  }
  const signature = heleketSignature(notification, 'test-api-key')
  const providerJson = JSON.stringify(notification).replace(/\//g, '\\/')
  assert.equal(
    signature,
    createHash('md5')
      .update(Buffer.from(providerJson).toString('base64') + 'test-api-key')
      .digest('hex'),
  )
  assert.equal(signature.length, 32)
  const originalKey = process.env.HELEKET_API_KEY
  process.env.HELEKET_API_KEY = 'test-api-key'
  try {
    assert.equal(
      verifyHeleketSignature({ ...notification, sign: signature }),
      true,
    )
    assert.equal(
      verifyHeleketSignature({
        ...notification,
        amount: '2.00',
        sign: signature,
      }),
      false,
    )
    assert.equal(
      verifyHeleketSignature({ ...notification, sign: 'invalid' }),
      false,
    )
  } finally {
    if (originalKey === undefined) delete process.env.HELEKET_API_KEY
    else process.env.HELEKET_API_KEY = originalKey
  }
})
test('Heleket payment credits the crypto balance once', async () => {
  const payment = {
    _id: new ObjectId(),
    user: new ObjectId(),
    method: 'heleket',
    status: 'pending',
    amount: 100,
  }
  const state = { payment: { ...payment }, balance: null, ledger: [], notifications: [] }
  const db = {
    collection(name) {
      if (name === 'payments')
        return {
          updateOne: async (filter, update) => {
            if (
              String(filter._id) !== String(state.payment._id) ||
              filter.method !== 'heleket' ||
              !filter.status.$in.includes(state.payment.status)
            )
              return { modifiedCount: 0 }
            Object.assign(state.payment, update.$set)
            return { modifiedCount: 1 }
          },
        }
      if (name === 'balances')
        return {
          updateOne: async (filter, update, options = {}) => {
            if (!state.balance && options.upsert)
              state.balance = { ...update.$setOnInsert, _id: filter._id }
            for (const [field, amount] of Object.entries(update.$inc || {}))
              state.balance[field] += amount
            return { matchedCount: 1 }
          },
        }
      if (name === 'notifications') return { insertOne: async (row) => { state.notifications.push(row) } }
      return {
        insertOne: async (row) => {
          state.ledger.push(row)
          return { insertedId: row._id }
        },
      }
    },
  }
  const client = {
    withSession: (callback) =>
      callback({ withTransaction: (operation) => operation() }),
  }
  await creditHeleketPayment(db, client, payment)
  await creditHeleketPayment(db, client, payment)
  assert.equal(state.payment.status, 'paid')
  assert.equal(state.balance.crypto, 100)
  assert.equal(state.ledger.length, 1)
  assert.equal(state.notifications.length, 1)
})
test('ChangeNOW uses only a supported fixed-rate quote and charges 2%', async () => {
  const originalKey = process.env.CHANGENOW_API_KEY
  const originalAddress = process.env.CHANGENOW_PAYOUT_ADDRESS
  const originalFetch = globalThis.fetch
  process.env.CHANGENOW_API_KEY = 'test-changenow-key'
  process.env.CHANGENOW_PAYOUT_ADDRESS =
    '0x9Ee4ed8B612884dAd8dFc557C445C0D6b17218eF'
  const requests = []
  globalThis.fetch = async (url, options = {}) => {
    const parsed = new URL(url)
    requests.push({ url: parsed, options })
    const body =
      parsed.pathname.endsWith('/available-pairs')
        ? [
            {
              fromCurrency: 'usdt',
              fromNetwork: 'trx',
              toCurrency: 'usdt',
              toNetwork: 'bsc',
              flow: { 'fixed-rate': true },
            },
          ]
        : parsed.pathname.endsWith('/range')
          ? { minAmount: 0.01, maxAmount: null }
          : parsed.pathname.endsWith('/estimated-amount')
            ? {
                fromAmount: 1.03,
                toAmount: 1.02,
                rateId: 'fixed-rate-id',
                validUntil: new Date(Date.now() + 600000).toISOString(),
              }
            : {
                id: '0123456789abcd',
                fromAmount: 1.03,
                toAmount: 1.02,
                fromCurrency: 'usdt',
                fromNetwork: 'trx',
                toCurrency: 'usdt',
                toNetwork: 'bsc',
                payoutAddress: process.env.CHANGENOW_PAYOUT_ADDRESS,
                payinAddress: 'TTestDepositAddress',
                validUntil: new Date(Date.now() + 600000).toISOString(),
              }
    return {
      ok: true,
      status: 200,
      json: async () => body,
    }
  }
  try {
    assert.equal(changeNowFeeCents(100), 2)
    assert.equal(changeNowFeeCents(101), 2)
    assert.equal(changeNowFeeCents(10000), 200)
    const checkout = await createChangeNowCheckout(
      { _id: new ObjectId(), amount: 100 },
      'TRC20',
    )
    assert.equal(checkout.changeNowPayinAmount, '1.03')
    assert.equal(checkout.changeNowExpectedToAmount, '1.02')
    assert.equal(checkout.changeNowFee, 2)
    assert.equal(checkout.network, 'TRC20')
    assert.equal(requests.length, 4)
    assert.equal(
      requests[0].options.headers['x-changenow-api-key'],
      'test-changenow-key',
    )
    assert.equal(
      requests[2].url.searchParams.get('flow'),
      'fixed-rate',
    )
    assert.equal(requests[2].url.searchParams.get('type'), 'reverse')
    const createBody = JSON.parse(requests[3].options.body)
    assert.equal(createBody.flow, 'fixed-rate')
    assert.equal(createBody.type, 'reverse')
    assert.equal(createBody.toAmount, '1.02')
    assert.equal(createBody.address, process.env.CHANGENOW_PAYOUT_ADDRESS)
  } finally {
    globalThis.fetch = originalFetch
    if (originalKey === undefined) delete process.env.CHANGENOW_API_KEY
    else process.env.CHANGENOW_API_KEY = originalKey
    if (originalAddress === undefined)
      delete process.env.CHANGENOW_PAYOUT_ADDRESS
    else process.env.CHANGENOW_PAYOUT_ADDRESS = originalAddress
  }
})
test('ChangeNOW does not fall back when a fixed-rate pair is unavailable', async () => {
  const originalKey = process.env.CHANGENOW_API_KEY
  const originalAddress = process.env.CHANGENOW_PAYOUT_ADDRESS
  const originalFetch = globalThis.fetch
  process.env.CHANGENOW_API_KEY = 'test-changenow-key'
  process.env.CHANGENOW_PAYOUT_ADDRESS =
    '0x9Ee4ed8B612884dAd8dFc557C445C0D6b17218eF'
  let requests = 0
  globalThis.fetch = async () => {
    requests += 1
    return {
      ok: true,
      status: 200,
      json: async () => [
        {
          fromCurrency: 'btc',
          fromNetwork: 'btc',
          toCurrency: 'usdt',
          toNetwork: 'bsc',
          flow: { standard: true, 'fixed-rate': false },
        },
      ],
    }
  }
  try {
    await assert.rejects(
      createChangeNowCheckout({ _id: new ObjectId(), amount: 100 }, 'BTC'),
      { status: 503 },
    )
    assert.equal(requests, 1)
  } finally {
    globalThis.fetch = originalFetch
    if (originalKey === undefined) delete process.env.CHANGENOW_API_KEY
    else process.env.CHANGENOW_API_KEY = originalKey
    if (originalAddress === undefined)
      delete process.env.CHANGENOW_PAYOUT_ADDRESS
    else process.env.CHANGENOW_PAYOUT_ADDRESS = originalAddress
  }
})
test('ChangeNOW status requires an exact completed order', () => {
  const payment = {
    changeNowId: '0123456789abcd',
    changeNowFromCurrency: 'btc',
    changeNowFromNetwork: 'btc',
    changeNowToCurrency: 'usdt',
    changeNowToNetwork: 'bsc',
    changeNowPayinAddress: 'bc1qpaymentaddress',
    changeNowPayinAmount: '0.00001',
    changeNowExpectedToAmount: '1.02',
    changeNowPayoutAddress: '0x9Ee4ed8B612884dAd8dFc557C445C0D6b17218eF',
  }
  const order = {
    id: payment.changeNowId,
    status: 'finished',
    fromCurrency: 'btc',
    fromNetwork: 'btc',
    toCurrency: 'usdt',
    toNetwork: 'bsc',
    payinAddress: payment.changeNowPayinAddress,
    payoutAddress: payment.changeNowPayoutAddress.toLowerCase(),
    expectedAmountFrom: '0.00001000',
    amountFrom: 0.00001,
    expectedAmountTo: 1.02,
    amountTo: '1.0200',
    payinHash: 'payin-hash',
    payoutHash: 'payout-hash',
  }
  assert.equal(interpretChangeNowStatus(payment, order).status, 'paid')
  assert.equal(
    interpretChangeNowStatus(payment, { ...order, amountFrom: '0.000009' })
      .status,
    'review',
  )
  assert.equal(
    interpretChangeNowStatus(payment, { ...order, fromNetwork: 'eth' }).status,
    'review',
  )
  assert.equal(
    interpretChangeNowStatus(payment, { ...order, status: 'waiting' }).status,
    'pending',
  )
  assert.equal(
    interpretChangeNowStatus(payment, { ...order, status: 'refunded' }).status,
    'rejected',
  )
})
test('ChangeNOW finished payments credit the crypto wallet once', async () => {
  const originalKey = process.env.CHANGENOW_API_KEY
  const originalAddress = process.env.CHANGENOW_PAYOUT_ADDRESS
  const originalFetch = globalThis.fetch
  process.env.CHANGENOW_API_KEY = 'test-changenow-key'
  process.env.CHANGENOW_PAYOUT_ADDRESS =
    '0x9Ee4ed8B612884dAd8dFc557C445C0D6b17218eF'
  const payment = {
    _id: new ObjectId(),
    user: new ObjectId(),
    method: 'changenow',
    status: 'pending',
    amount: 1000,
    changeNowId: '0123456789abcd',
    changeNowFromCurrency: 'btc',
    changeNowFromNetwork: 'btc',
    changeNowToCurrency: 'usdt',
    changeNowToNetwork: 'bsc',
    changeNowPayinAddress: 'bc1qpaymentaddress',
    changeNowPayinAmount: '0.0001',
    changeNowExpectedToAmount: '10.20',
    changeNowPayoutAddress: process.env.CHANGENOW_PAYOUT_ADDRESS,
  }
  const response = {
    id: payment.changeNowId,
    status: 'finished',
    fromCurrency: 'btc',
    fromNetwork: 'btc',
    toCurrency: 'usdt',
    toNetwork: 'bsc',
    payinAddress: payment.changeNowPayinAddress,
    payoutAddress: payment.changeNowPayoutAddress,
    expectedAmountFrom: '0.0001',
    amountFrom: '0.0001',
    expectedAmountTo: '10.2',
    amountTo: '10.20',
    payinHash: 'payin-hash',
    payoutHash: 'payout-hash',
  }
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => response,
  })
  const state = {
    payment: { ...payment },
    balance: null,
    ledger: [],
    notifications: [],
  }
  const db = {
    collection(name) {
      if (name === 'payments')
        return {
          updateOne: async (filter, update) => {
            if (
              String(filter._id) !== String(state.payment._id) ||
              filter.method !== 'changenow' ||
              state.payment.status !== filter.status
            )
              return { modifiedCount: 0 }
            Object.assign(state.payment, update.$set)
            return { modifiedCount: 1 }
          },
        }
      if (name === 'balances')
        return {
          updateOne: async (filter, update, options = {}) => {
            if (!state.balance && options.upsert)
              state.balance = { ...update.$setOnInsert, _id: filter._id }
            for (const [field, amount] of Object.entries(update.$inc || {}))
              state.balance[field] += amount
            return { matchedCount: 1 }
          },
        }
      return {
        insertOne: async (row) => {
          if (name === 'ledger') state.ledger.push(row)
          if (name === 'notifications') state.notifications.push(row)
          return { insertedId: row._id }
        },
      }
    },
  }
  const client = {
    withSession: (callback) =>
      callback({ withTransaction: (operation) => operation() }),
  }
  try {
    assert.deepEqual(await reconcilePayment(db, client, payment), {
      status: 'paid',
    })
    assert.deepEqual(await reconcilePayment(db, client, payment), {
      status: 'paid',
    })
    assert.equal(state.payment.status, 'paid')
    assert.equal(state.balance.crypto, 1000)
    assert.equal(state.ledger.length, 1)
  } finally {
    globalThis.fetch = originalFetch
    if (originalKey === undefined) delete process.env.CHANGENOW_API_KEY
    else process.env.CHANGENOW_API_KEY = originalKey
    if (originalAddress === undefined)
      delete process.env.CHANGENOW_PAYOUT_ADDRESS
    else process.env.CHANGENOW_PAYOUT_ADDRESS = originalAddress
  }
})
test('ChangeNOW amount mismatches are held for review without wallet credit', async () => {
  const originalKey = process.env.CHANGENOW_API_KEY
  const originalAddress = process.env.CHANGENOW_PAYOUT_ADDRESS
  const originalFetch = globalThis.fetch
  process.env.CHANGENOW_API_KEY = 'test-changenow-key'
  process.env.CHANGENOW_PAYOUT_ADDRESS =
    '0x9Ee4ed8B612884dAd8dFc557C445C0D6b17218eF'
  const payment = {
    _id: new ObjectId(),
    user: new ObjectId(),
    method: 'changenow',
    status: 'pending',
    amount: 1000,
    changeNowId: '0123456789abcd',
    changeNowFromCurrency: 'btc',
    changeNowFromNetwork: 'btc',
    changeNowToCurrency: 'usdt',
    changeNowToNetwork: 'bsc',
    changeNowPayinAddress: 'bc1qpaymentaddress',
    changeNowPayinAmount: '0.0001',
    changeNowExpectedToAmount: '10.20',
    changeNowPayoutAddress: process.env.CHANGENOW_PAYOUT_ADDRESS,
  }
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      id: payment.changeNowId,
      status: 'finished',
      fromCurrency: 'btc',
      fromNetwork: 'btc',
      toCurrency: 'usdt',
      toNetwork: 'bsc',
      payinAddress: payment.changeNowPayinAddress,
      payoutAddress: payment.changeNowPayoutAddress,
      expectedAmountFrom: '0.0001',
      amountFrom: '0.00009',
      expectedAmountTo: '10.2',
      amountTo: '10.2',
    }),
  })
  const state = {
    payment: { ...payment },
    balance: null,
    ledger: [],
    notifications: [],
  }
  const db = {
    collection(name) {
      if (name === 'payments')
        return {
          updateOne: async (filter, update) => {
            if (
              String(filter._id) !== String(state.payment._id) ||
              filter.method !== 'changenow' ||
              state.payment.status !== filter.status
            )
              return { modifiedCount: 0 }
            Object.assign(state.payment, update.$set)
            return { modifiedCount: 1 }
          },
        }
      if (name === 'balances')
        return {
          updateOne: async (filter, update, options = {}) => {
            if (!state.balance && options.upsert)
              state.balance = { ...update.$setOnInsert, _id: filter._id }
            for (const [field, amount] of Object.entries(update.$inc || {}))
              state.balance[field] += amount
            return { matchedCount: 1 }
          },
        }
      return {
        insertOne: async (row) => {
          if (name === 'ledger') state.ledger.push(row)
          if (name === 'notifications') state.notifications.push(row)
          return { insertedId: row._id }
        },
      }
    },
  }
  const client = {
    withSession: (callback) =>
      callback({ withTransaction: (operation) => operation() }),
  }
  try {
    assert.deepEqual(await reconcilePayment(db, client, payment), {
      status: 'review',
    })
    assert.equal(state.payment.status, 'review')
    assert.equal(state.balance, null)
    assert.equal(state.ledger.length, 0)
    assert.equal(state.notifications.length, 1)
  } finally {
    globalThis.fetch = originalFetch
    if (originalKey === undefined) delete process.env.CHANGENOW_API_KEY
    else process.env.CHANGENOW_API_KEY = originalKey
    if (originalAddress === undefined)
      delete process.env.CHANGENOW_PAYOUT_ADDRESS
    else process.env.CHANGENOW_PAYOUT_ADDRESS = originalAddress
  }
})
test('ChangeNOW admin review can issue only an explicit partial credit once', async () => {
  const payment = {
    _id: new ObjectId(),
    user: new ObjectId(),
    method: 'changenow',
    status: 'review',
    amount: 1000,
  }
  const actor = new ObjectId()
  const state = {
    payment: { ...payment },
    balance: null,
    ledger: [],
    notifications: [],
    audit: [],
  }
  const db = {
    collection(name) {
      if (name === 'payments')
        return {
          findOne: async (filter) =>
            state.payment.status === filter.status ? state.payment : null,
          updateOne: async (filter, update) => {
            if (
              String(filter._id) !== String(state.payment._id) ||
              filter.method !== 'changenow' ||
              state.payment.status !== filter.status
            )
              return { modifiedCount: 0 }
            Object.assign(state.payment, update.$set)
            return { modifiedCount: 1 }
          },
        }
      if (name === 'balances')
        return {
          updateOne: async (filter, update, options = {}) => {
            if (!state.balance && options.upsert)
              state.balance = { ...update.$setOnInsert, _id: filter._id }
            for (const [field, amount] of Object.entries(update.$inc || {}))
              state.balance[field] += amount
            return { matchedCount: 1 }
          },
        }
      return {
        insertOne: async (row) => {
          if (name === 'ledger') state.ledger.push(row)
          if (name === 'notifications') state.notifications.push(row)
          if (name === 'audit') state.audit.push(row)
          return { insertedId: row._id }
        },
      }
    },
  }
  const client = {
    withSession: (callback) =>
      callback({ withTransaction: (operation) => operation() }),
  }
  await assert.rejects(
    reviewChangeNowDeposit(
      db,
      client,
      payment._id,
      'approve',
      'Checked details',
      actor,
      1001,
    ),
    { status: 400 },
  )
  assert.deepEqual(
    await reviewChangeNowDeposit(
      db,
      client,
      payment._id,
      'approve',
      'Verified partial payment',
      actor,
      500,
    ),
    { status: 'paid' },
  )
  assert.equal(state.balance.crypto, 500)
  assert.equal(state.ledger.length, 1)
  await assert.rejects(
    reviewChangeNowDeposit(
      db,
      client,
      payment._id,
      'approve',
      'Repeated review',
      actor,
      500,
    ),
    { status: 409 },
  )
})
test('fees round in cents, enforce the minimum, and spend credits first', () => {
  assert.equal(fee(1200, defaults.fees, 'standard'), 100)
  assert.equal(fee(10000, defaults.fees, 'standard'), 600)
  assert.equal(fee(10000, defaults.fees, 'verified'), 500)
  assert.equal(fee(10000, defaults.fees, 'premium'), 300)
  assert.deepEqual(defaults.fees, {
    standard: 6,
    verified: 5,
    premium: 3,
    minimum: 100,
  })
  assert.deepEqual(splitFee({ credits: 45, crypto: 350, earnings: 600 }, 100), {
    credits: 45,
    crypto: 55,
  })
  assert.deepEqual(fundDeal({ credits: 0, crypto: 10600 }, 600, 10000), {
    credits: 0,
    crypto: 10600,
  })
  assert.deepEqual(fundDeal({ credits: 300, crypto: 200 }, 500), {
    credits: 300,
    crypto: 200,
  })
  assert.throws(
    () => fundDeal({ credits: 1000, crypto: 0 }, 100, 10000),
    { status: 409 },
  )
})

test('default FAQs fit the public settings schema', () => {
  const config = settingsSchema.parse(defaults)
  assert.equal(config.faqs.length, 8)
  assert.ok(
    config.faqs.every(
      ({ question, answer }) => question.length <= 140 && answer.length <= 650,
    ),
  )
})

test('Premium pricing and membership terms are validated and calendar-based', () => {
  assert.equal(defaults.resellerPrice, 600)
  assert.equal(premiumPrice(600, 2), 1200)
  assert.equal(premiumPrice(600, 12), 6480)
  assert.equal(premiumPrice(600, 24), 11520)
  assert.deepEqual(
    splitFee({ credits: 0, crypto: 1200 }, premiumPrice(600, 2)),
    { credits: 0, crypto: 1200 },
  )
  assert.throws(() => premiumPrice(600, 6))
  assert.equal(walletUpgradeInput.parse({ kind: 'premium', months: 2 }).months, 2)
  assert.throws(() => walletUpgradeInput.parse({ kind: 'premium' }))
  assert.equal(walletUpgradeInput.parse({ kind: 'reseller' }).kind, 'reseller')
  assert.equal(
    walletUpgradeInput.parse({ kind: 'pin', pinDays: 14 }).pinDays,
    14,
  )
  assert.equal(
    walletUpgradeInput.parse({ kind: 'pin', pinDays: 30 }).pinDays,
    30,
  )
  assert.throws(() => walletUpgradeInput.parse({ kind: 'pin', pinDays: 7 }))

  const now = new Date('2025-01-31T12:00:00.000Z')
  assert.equal(
    addCalendarMonths(now, 1).toISOString(),
    '2025-02-28T12:00:00.000Z',
  )
  assert.equal(
    hasPremium(
      { tier: 'reseller', resellerUntil: '2025-02-28T12:00:00.000Z' },
      now,
    ),
    true,
  )
  assert.equal(
    hasPremium(
      { tier: 'premium', premiumUntil: '2025-01-30T12:00:00.000Z' },
      now,
    ),
    false,
  )
  assert.equal(
    publicUser({
      _id: 'legacy',
      tier: 'reseller',
      resellerUntil: new Date(Date.now() + 60_000),
    }).tier,
    'premium',
  )
})

test('listing pin upgrades charge and extend for the selected duration', async () => {
  for (const { pinDays, amount } of [
    { pinDays: 14, amount: 200 },
    { pinDays: 30, amount: 400 },
  ]) {
    const owner = new ObjectId()
    const listingId = new ObjectId()
    const initialPinnedUntil = new Date(Date.now() + 60_000)
    const listing = {
      _id: listingId,
      owner,
      status: 'live',
      pinnedUntil: initialPinnedUntil,
    }
    const user = { _id: owner, kyc: 'unverified' }
    const wallet = { credits: 1000, crypto: 0, earnings: 0 }
    const state = {}
    const database = {
      collection(name) {
        if (name === 'users')
          return { findOne: async () => user }
        if (name === 'listings')
          return {
            findOne: async () => listing,
            updateOne: async (_query, update) => {
              Object.assign(listing, update.$set)
              return { matchedCount: 1 }
            },
          }
        if (name === 'balances')
          return {
            findOne: async () => wallet,
            updateOne: async (_query, update) => {
              if (update.$inc) {
                state.debit = update.$inc
                for (const [key, value] of Object.entries(update.$inc))
                  wallet[key] += value
              }
              return { matchedCount: 1 }
            },
          }
        if (name === 'ledger')
          return {
            insertOne: async (entry) => {
              state.ledger = entry
            },
          }
        return {}
      },
    }
    const client = {
      withSession: (callback) =>
        callback({ withTransaction: (operation) => operation() }),
    }
    const app = express()
    app.use(express.json())
    app.use((req, _res, next) => {
      req.user = user
      next()
    })
    app.use(
      '/api',
      dealsRoutes(database, client, async () => ({ pinPrice: 200 }), async () => {}),
    )
    app.use((error, _req, res, _next) =>
      res.status(error.status || 500).json({ error: error.message }),
    )
    const server = app.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    try {
      const response = await fetch(
        `http://127.0.0.1:${address.port}/api/wallet/upgrade`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            kind: 'pin',
            listing: listingId.toHexString(),
            pinDays,
          }),
        },
      )
      assert.equal(response.status, 200)
      assert.equal(state.debit.credits, -amount)
      assert.equal(state.ledger.kind, 'pin')
      assert.equal(
        listing.pinnedUntil.getTime() - initialPinnedUntil.getTime(),
        pinDays * 86400000,
      )
    } finally {
      await new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      )
    }
  }
})

test('a seller can bump one live listing every seven days', async () => {
  const owner = new ObjectId()
  const listings = [
    { _id: new ObjectId(), owner, status: 'live' },
    { _id: new ObjectId(), owner, status: 'live' },
  ]
  const user = { _id: owner }
  const database = {
    collection(name) {
      if (name === 'users')
        return {
          findOne: async () => user,
          updateOne: async (filter, update) => {
            const eligibleAt =
              filter.$or[1].lastListingBumpAt.$lte.getTime()
            if (
              user.lastListingBumpAt &&
              user.lastListingBumpAt.getTime() > eligibleAt
            )
              return { matchedCount: 0 }
            user.lastListingBumpAt = update.$set.lastListingBumpAt
            return { matchedCount: 1 }
          },
        }
      if (name === 'listings')
        return {
          findOne: async (filter) =>
            listings.find(
              (row) =>
                row._id.equals(filter._id) &&
                row.owner.equals(filter.owner) &&
                row.status === filter.status,
            ) || null,
          updateOne: async (filter, update) => {
            const row = listings.find(
              (item) =>
                item._id.equals(filter._id) &&
                item.owner.equals(filter.owner) &&
                item.status === filter.status,
            )
            if (!row) return { matchedCount: 0 }
            Object.assign(row, update.$set)
            return { matchedCount: 1 }
          },
        }
      return {}
    },
  }
  const client = {
    withSession: (callback) =>
      callback({ withTransaction: (operation) => operation() }),
  }
  const app = express()
  app.use(express.json())
  app.use((req, _res, next) => {
    req.user = user
    next()
  })
  app.use(
    '/api',
    dealsRoutes(database, client, async () => ({}), async () => {}),
  )
  app.use((error, _req, res, _next) =>
    res.status(error.status || 500).json({ error: error.message }),
  )
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  const bump = (listing) =>
    fetch(`http://127.0.0.1:${address.port}/api/my/listings/${listing}/bump`, {
      method: 'POST',
    })
  try {
    const first = await bump(listings[0]._id.toHexString())
    assert.equal(first.status, 200)
    assert.ok(listings[0].bumpedAt instanceof Date)
    assert.equal(
      listings[0].bumpedUntil.getTime() - listings[0].bumpedAt.getTime(),
      7 * 86400000,
    )

    const second = await bump(listings[1]._id.toHexString())
    assert.equal(second.status, 429)
    assert.equal(listings[1].bumpedAt, undefined)
  } finally {
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    )
  }
})

test('marketplace ranks pins above active bumps and bumps above regular listings', async () => {
  let pipeline
  const lastListingBumpAt = new Date(Date.now() - 86400000)
  const user = { _id: new ObjectId(), lastListingBumpAt }
  const database = {
    collection(name) {
      if (name === 'listings')
        return {
          find: () => {
            const cursor = {
              sort() {
                return this
              },
              skip() {
                return this
              },
              limit() {
                return this
              },
              toArray: async () => [],
            }
            return cursor
          },
          countDocuments: async () => 0,
          aggregate: (stages) => ({
            toArray: async () => {
              pipeline = stages
              return [{ rows: [], total: [] }]
            },
          }),
        }
      if (name === 'users') return { findOne: async () => user }
      return {}
    },
  }
  const app = express()
  app.use((req, _res, next) => {
    req.user = user
    next()
  })
  app.use(
    '/api',
    marketRoutes(database, async () => ({ enabledPlatforms: ['youtube'] })),
  )
  app.use((error, _req, res, _next) =>
    res.status(error.status || 500).json({ error: error.message }),
  )
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  try {
    const response = await fetch(
      `http://127.0.0.1:${address.port}/api/listings?sort=price_asc`,
    )
    assert.equal(response.status, 200)
    const rows = pipeline[1].$facet.rows
    const sort = rows.find((stage) => stage.$sort).$sort
    assert.deepEqual(sort, {
      promoted: -1,
      bumped: -1,
      bumpOrder: -1,
      price: 1,
      _id: 1,
    })
    assert.ok(rows.some((stage) => stage.$addFields?.bumped))

    const mine = await fetch(
      `http://127.0.0.1:${address.port}/api/my/listings`,
    )
    assert.equal(mine.status, 200)
    const myListings = await mine.json()
    assert.equal(
      new Date(myListings.nextBumpAt).getTime() - lastListingBumpAt.getTime(),
      7 * 86400000,
    )
  } finally {
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    )
  }
})

test('deal start requires terms acceptance and normalizes access email', () => {
  const input = {
    listing: new ObjectId().toHexString(),
    mode: 'fastest',
    expectedPrice: 10000,
    accessEmail: ' BUYER@GMAIL.COM ',
    termsAccepted: true,
  }
  assert.equal(dealStartInput.parse(input).accessEmail, 'buyer@gmail.com')
  assert.throws(() =>
    dealStartInput.parse({ ...input, termsAccepted: false }),
  )
  assert.throws(() =>
    dealStartInput.parse({ ...input, accessEmail: 'not-an-email' }),
  )
})

test('prices display in USD and OAuth redirects stay local', () => {
  assert.equal(displayAmount(12345, 'USD', 1), '$123.45')
  assert.equal(displayAmount(12345, 'PKR', 280), '$123.45')
  assert.equal(oauthDestination('/app/wallet?paid=1'), '/app/wallet?paid=1')
  for (const value of [
    '//outside.test',
    '/\t/outside.test',
    '/\\outside.test',
    'https://outside.test',
  ])
    assert.equal(oauthDestination(value), '/app')
})
test('profile lookup attempts are not capped per account', async () => {
  const app = express()
  app.use(express.json())
  app.use((req, _res, next) => {
    req.user = { _id: 'lookup-test-user' }
    next()
  })
  app.use('/api', marketRoutes({ collection: () => ({}) }, async () => ({})))
  app.use((error, _req, res, _next) =>
    res.status(error.status || 500).json({ error: error.message }),
  )
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  try {
    for (let attempt = 0; attempt < 10; attempt++) {
      const response = await fetch(
        `http://127.0.0.1:${address.port}/api/lookup`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            url: 'https://example.com/@creator',
            platform: 'tiktok',
          }),
        },
      )
      assert.equal(response.status, 400)
      assert.equal(
        (await response.json()).error,
        'Use the public channel or profile URL for this platform.',
      )
    }
  } finally {
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    )
  }
})
test('manual deposits validate BEP20, TRC20 and Bitcoin receiving addresses', () => {
  assert.equal(
    isBep20Address('0x9Ee4ed8B612884dAd8dFc557C445C0D6b17218eF'),
    true,
  )
  assert.equal(
    isTrc20Address('T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb'),
    true,
  )
  assert.equal(
    isBitcoinAddress('bc1qafqc5mvua4dayqm024dpe9ee38sqdqe0d6ympf'),
    true,
  )
  for (const address of ['', '0x1234', 'Tshort', 'T' + '0'.repeat(33)])
    assert.equal(isTrc20Address(address), false)
  assert.equal(isBep20Address('0x1234'), false)
  assert.equal(isBitcoinAddress('bc1not-a-real-address'), false)
})
test('YouTube thumbnail fetching only accepts trusted YouTube image hosts', async () => {
  await assert.rejects(
    () => youtubeThumbnail('https://example.com/avatar.jpg'),
    { status: 502 },
  )
})
test('manual deposit approval credits once and rejection records its reason', async () => {
  const makeDatabase = (payment) => {
    const state = {
      payment: { ...payment },
      balances: new Map(),
      ledger: [],
      notifications: [],
      audit: [],
    }
    return {
      state,
      db: {
        collection(name) {
          if (name === 'payments')
            return {
              findOne: async (filter) => {
                const methodMatches = Array.isArray(filter.method?.$in)
                  ? filter.method.$in.includes(state.payment.method)
                  : state.payment.method === filter.method
                return String(state.payment._id) === String(filter._id) &&
                  methodMatches &&
                  state.payment.status === filter.status
                  ? { ...state.payment }
                  : null
              },
              updateOne: async (filter, update) => {
                const methodMatches = Array.isArray(filter.method?.$in)
                  ? filter.method.$in.includes(state.payment.method)
                  : state.payment.method === filter.method
                if (
                  String(state.payment._id) !== String(filter._id) ||
                  !methodMatches ||
                  state.payment.status !== filter.status
                )
                  return { modifiedCount: 0 }
                Object.assign(state.payment, update.$set)
                return { modifiedCount: 1 }
              },
            }
          if (name === 'balances')
            return {
              updateOne: async (filter, update, options = {}) => {
                const key = String(filter._id)
                if (!state.balances.has(key) && options.upsert)
                  state.balances.set(key, {
                    ...update.$setOnInsert,
                    _id: filter._id,
                  })
                const balance = state.balances.get(key)
                if (!balance) return { matchedCount: 0 }
                for (const [field, amount] of Object.entries(update.$inc || {}))
                  balance[field] += amount
                return { matchedCount: 1 }
              },
            }
          return {
            insertOne: async (row) => {
              state[name].push(row)
              return { insertedId: row._id }
            },
          }
        },
      },
    }
  }
  const client = {
    withSession: (callback) =>
      callback({ withTransaction: (operation) => operation() }),
  }
  const actor = new ObjectId()
  const approvedPayment = {
    _id: new ObjectId(),
    user: new ObjectId(),
    method: 'usdt_trc20',
    status: 'pending',
    amount: 1250,
  }
  const approved = makeDatabase(approvedPayment)
  await reviewManualDeposit(
    approved.db,
    client,
    approvedPayment._id,
    'approve',
    '',
    actor,
  )
  assert.equal(approved.state.payment.status, 'paid')
  assert.equal(
    approved.state.balances.get(String(approvedPayment.user)).crypto,
    1250,
  )
  assert.equal(approved.state.ledger.length, 1)
  await assert.rejects(
    reviewManualDeposit(
      approved.db,
      client,
      approvedPayment._id,
      'approve',
      '',
      actor,
    ),
    { status: 409 },
  )
  assert.equal(approved.state.ledger.length, 1)

  const bitcoinPayment = {
    ...approvedPayment,
    _id: new ObjectId(),
    user: new ObjectId(),
    method: 'bitcoin_btc',
  }
  const bitcoin = makeDatabase(bitcoinPayment)
  await reviewManualDeposit(
    bitcoin.db,
    client,
    bitcoinPayment._id,
    'approve',
    '',
    actor,
  )
  assert.equal(bitcoin.state.payment.status, 'paid')
  assert.equal(
    bitcoin.state.balances.get(String(bitcoinPayment.user)).crypto,
    bitcoinPayment.amount,
  )

  const rejectedPayment = {
    ...approvedPayment,
    _id: new ObjectId(),
    user: new ObjectId(),
  }
  const rejected = makeDatabase(rejectedPayment)
  await reviewManualDeposit(
    rejected.db,
    client,
    rejectedPayment._id,
    'reject',
    'Screenshot is unclear.',
    actor,
  )
  assert.equal(rejected.state.payment.status, 'rejected')
  assert.equal(rejected.state.payment.reviewNote, 'Screenshot is unclear.')
  assert.equal(rejected.state.ledger.length, 0)
  assert.equal(rejected.state.balances.size, 0)
})
test('admin login only creates sessions for staff accounts', async () => {
  const password = 'test admin password 29123'
  const hashed = await hashPassword(password)
  const accounts = new Map([
    ['buyer@example.test', {
      _id: new ObjectId(),
      email: 'buyer@example.test',
      password: hashed,
      role: 'user',
      verified: true,
    }],
    ['admin@example.test', {
      _id: new ObjectId(),
      email: 'admin@example.test',
      password: hashed,
      role: 'admin',
      verified: true,
    }],
  ])
  const database = {
    collection(name) {
      if (name === 'users')
        return {
          findOne: async ({ email }) => accounts.get(email) || null,
          updateOne: async ({ _id }, { $set }) => {
            const user = [...accounts.values()].find((row) => row._id.equals(_id))
            Object.assign(user, $set)
          },
        }
      if (name === 'sessions') return { insertOne: async () => ({}) }
      return {}
    },
  }
  const app = express()
  app.use(express.json())
  app.use('/api/auth', authRoutes(database, {}))
  app.use((error, _req, res, _next) =>
    res.status(error.status || 500).json({ error: error.message }),
  )
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  try {
    const login = async (path, email) =>
      fetch(`http://127.0.0.1:${address.port}/api/auth/${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      })
    const denied = await login('admin/login', 'buyer@example.test')
    assert.equal(denied.status, 401)
    assert.equal((await denied.json()).error, 'Invalid email or password.')
    const accepted = await login('admin/login', 'admin@example.test')
    assert.equal(accepted.status, 200)
    const account = await accepted.json()
    assert.equal(account.role, 'admin')
    assert.equal(account.online, true)
    assert.ok(account.lastSeenAt)
  } finally {
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    )
  }
})
test('logout preserves the last-seen timestamp', async () => {
  const user = { _id: new ObjectId(), lastSeenAt: new Date() }
  let userUpdates = 0
  let sessionDeletes = 0
  const database = {
    collection(name) {
      if (name === 'users')
        return { updateOne: async () => { userUpdates += 1 } }
      if (name === 'sessions')
        return { deleteOne: async () => { sessionDeletes += 1 } }
      return {}
    },
  }
  const app = express()
  app.use((req, _res, next) => {
    req.cookies = { accswap_session: 'a'.repeat(64) }
    req.user = user
    next()
  })
  app.use('/api/auth', authRoutes(database, {}))
  app.use((error, _req, res, _next) =>
    res.status(error.status || 500).json({ error: error.message }),
  )
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  try {
    const response = await fetch(
      `http://127.0.0.1:${address.port}/api/auth/logout`,
      { method: 'POST' },
    )
    assert.equal(response.status, 200)
    assert.equal(userUpdates, 0)
    assert.equal(sessionDeletes, 1)
  } finally {
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    )
  }
})
test('admin support inbox lists support messages and accepts replies', async () => {
  const admin = { _id: new ObjectId(), name: 'Admin', role: 'admin' }
  const customer = {
    _id: new ObjectId(),
    name: 'Customer',
    email: 'customer@example.test',
    role: 'user',
    avatar: new ObjectId().toString(),
    lastSeenAt: new Date(),
  }
  const thread = {
    _id: new ObjectId(),
    kind: 'support',
    source: admin._id,
    members: [customer._id, admin._id],
    title: 'Accswap support',
    updatedAt: new Date(),
  }
  const firstMessage = {
    _id: new ObjectId(),
    thread: thread._id,
    sender: customer._id,
    body: 'I need help with my listing.',
    createdAt: new Date(),
  }
  let sent
  const cursor = (rows) => ({
    sort() {
      return this
    },
    limit() {
      return this
    },
    toArray: async () => rows,
  })
  const database = {
    collection(name) {
      if (name === 'threads')
        return {
          find: ({ kind }) => cursor(kind === 'support' ? [thread] : []),
          findOne: async (filter) =>
            String(filter._id) === String(thread._id) &&
            filter.kind === 'support'
              ? thread
              : null,
          updateOne: async () => ({ matchedCount: 1 }),
        }
      if (name === 'users')
        return {
          find: ({ _id }, { projection }) =>
            cursor(
              [admin, customer].filter((person) =>
                _id.$in.some((member) => String(member) === String(person._id)),
              ).map((person) => Object.fromEntries(
                Object.entries(person).filter(([field]) => field === '_id' || projection[field]),
              )),
            ),
        }
      if (name === 'messages')
        return {
          find: () => cursor([firstMessage]),
        }
      return {}
    },
  }
  const app = express()
  app.use(express.json())
  app.use((req, _res, next) => {
    req.user = admin
    next()
  })
  app.use(
    '/api/admin',
    adminRoutes(
      database,
      {},
      async () => ({}),
      async () => {},
      async (target, sender, input) => {
        sent = { target, sender, input }
        return { ...input, thread: target._id, sender, staff: true }
      },
    ),
  )
  app.use((error, _req, res, _next) =>
    res.status(error.status || 500).json({ error: error.message }),
  )
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  try {
    const base = `http://127.0.0.1:${address.port}/api/admin/messages`
    const listed = await fetch(base)
    assert.equal(listed.status, 200)
    const listedCustomer = (await listed.json())[0].people[0]
    assert.equal(listedCustomer.name, customer.name)
    assert.equal(listedCustomer.avatar, customer.avatar)
    assert.equal(listedCustomer.online, true)

    const history = await fetch(base + '/' + thread._id + '/messages')
    assert.equal(history.status, 200)
    assert.equal((await history.json())[0].body, firstMessage.body)

    const reply = await fetch(base + '/' + thread._id + '/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: 'Contact me at help@example.com or +1 202 555 0123.' }),
    })
    assert.equal(reply.status, 201)
    assert.equal(sent.target.kind, 'support')
    assert.equal(String(sent.sender), String(admin._id))
    assert.equal(sent.input.body, 'Contact me at help@example.com or +1 202 555 0123.')

    const dealThread = await fetch(base + '/' + new ObjectId())
    assert.equal(dealThread.status, 404)
  } finally {
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    )
  }
})
test('admin can approve email-change tickets and rejects emails already in use', async () => {
  const admin = { _id: new ObjectId(), role: 'admin' }
  const user = {
    _id: new ObjectId(),
    email: 'old@example.test',
    verified: true,
  }
  const conflictingUser = {
    _id: new ObjectId(),
    email: 'taken@example.test',
    verified: true,
  }
  const approvedTicket = {
    _id: new ObjectId(),
    user: user._id,
    type: 'email_change',
    subject: 'Email change request',
    message: 'Please switch my login to new@example.test.',
    status: 'resolved',
    response: 'Ok done',
  }
  const conflictTicket = {
    _id: new ObjectId(),
    user: user._id,
    type: 'email_change',
    subject: 'Email change request',
    message: 'Please switch my login.',
    requestedEmail: conflictingUser.email,
    status: 'open',
  }
  const tickets = new Map([
    [String(approvedTicket._id), approvedTicket],
    [String(conflictTicket._id), conflictTicket],
  ])
  const users = [user, conflictingUser]
  const notifications = []
  const tokensDeleted = []
  const audits = []
  const database = {
    collection(name) {
      if (name === 'tickets')
        return {
          findOne: async (filter) => {
            const ticket = tickets.get(String(filter._id))
            return ticket &&
              (!filter.status || ticket.status === filter.status) &&
              (!filter.type || ticket.type === filter.type)
              ? ticket
              : null
          },
          updateOne: async (filter, update) => {
            const ticket = tickets.get(String(filter._id))
            if (
              !ticket ||
              (filter.status && ticket.status !== filter.status) ||
              (filter.emailChangeDecision?.$exists === false &&
                ticket.emailChangeDecision !== undefined)
            )
              return { modifiedCount: 0 }
            Object.assign(ticket, update.$set)
            return { modifiedCount: 1 }
          },
        }
      if (name === 'users')
        return {
          findOne: async (filter) => {
            if (filter.email) {
              const exclusion = filter._id?.$ne
              return (
                users.find(
                  (entry) =>
                    entry.email === filter.email &&
                    (!exclusion || String(entry._id) !== String(exclusion)),
                ) || null
              )
            }
            return (
              users.find((entry) => String(entry._id) === String(filter._id)) ||
              null
            )
          },
          updateOne: async (filter, update) => {
            const account = users.find(
              (entry) =>
                String(entry._id) === String(filter._id) &&
                entry.email === filter.email,
            )
            if (!account) return { matchedCount: 0, modifiedCount: 0 }
            Object.assign(account, update.$set)
            return { matchedCount: 1, modifiedCount: 1 }
          },
        }
      if (name === 'tokens')
        return {
          deleteMany: async (filter) => {
            tokensDeleted.push(filter)
            return { deletedCount: 1 }
          },
        }
      if (name === 'notifications')
        return {
          insertOne: async (entry) => {
            notifications.push(entry)
            return { insertedId: new ObjectId() }
          },
        }
      if (name === 'audit')
        return {
          insertOne: async (entry) => {
            audits.push(entry)
            return { insertedId: new ObjectId() }
          },
        }
      return {}
    },
  }
  const session = { withTransaction: (operation) => operation(session) }
  const client = { withSession: (callback) => callback(session) }
  const app = express()
  app.use(express.json())
  app.use((req, _res, next) => {
    req.user = admin
    next()
  })
  app.use('/api/admin', adminRoutes(database, client, async () => ({})))
  app.use((error, _req, res, _next) =>
    res.status(error.status || 500).json({ error: error.message }),
  )
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  try {
    const base = `http://127.0.0.1:${address.port}/api/admin/tickets/`
    const approved = await fetch(base + approvedTicket._id, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'approve_email_change',
        response: 'Your email change was approved. Verify your new address.',
      }),
    })
    assert.equal(approved.status, 200)
    assert.equal(user.email, 'new@example.test')
    assert.equal(user.verified, false)
    assert.equal(approvedTicket.status, 'approved')
    assert.equal(approvedTicket.emailChangeDecision, 'approved')
    assert.equal(notifications[0].title, 'Email change approved')
    assert.equal(tokensDeleted.length, 1)
    assert.equal(audits[0].action, 'ticket.email_change_approved')

    const conflict = await fetch(base + conflictTicket._id, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'approve_email_change',
        response: 'Your request could not be approved.',
      }),
    })
    assert.equal(conflict.status, 409)
    assert.equal(user.email, 'new@example.test')
    assert.equal(conflictTicket.status, 'open')
  } finally {
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    )
  }
})
const base = process.env.ACCSWAP_TEST_URL
const adminEmail = process.env.ACCSWAP_TEST_ADMIN
const adminPassword = process.env.ACCSWAP_TEST_PASSWORD
const integration = Boolean(base && adminEmail && adminPassword)
const jsonHeaders = { 'Content-Type': 'application/json' }
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9rkAAAAASUVORK5CYII=',
  'base64',
)
function client() {
  let cookie = ''
  return async (path, body, method = body === undefined ? 'GET' : 'POST') => {
    const form = body instanceof FormData
    const response = await fetch(base + '/api' + path, {
      method,
      headers: {
        ...(form ? {} : jsonHeaders),
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: form ? body : body === undefined ? undefined : JSON.stringify(body),
    })
    if (response.headers.get('set-cookie'))
      cookie = response.headers.get('set-cookie').split(';')[0]
    const data = response.headers
      .get('content-type')
      ?.includes('application/json')
      ? await response.json()
      : new Uint8Array(await response.arrayBuffer())
    return { status: response.status, data }
  }
}
function ok(result) {
  assert.ok(result.status >= 200 && result.status < 300, JSON.stringify(result))
  return result.data
}
async function signup(request, role, suffix) {
  return ok(
    await request('/auth/register', {
      email: role + suffix + '@test.invalid',
      name: role + ' Test',
      username: role + suffix,
      password: 'test password 29123',
      agreed: true,
    }),
  )
}
async function listing(request, network, suffix, fields = {}) {
  const draft = ok(await request('/my/listings', { platform: network }))
  assert.match(draft.proof, /^ACC-[A-F0-9]+$/)
  const url =
    'https://www.' +
    (network === 'youtube' ? 'youtube' : 'tiktok') +
    '.com/@' +
    suffix
  return ok(
    await request(
      '/my/listings/' + draft._id,
      {
        platform: network,
        url,
        title: 'Test creator ' + suffix,
        category: 'Technology',
        description: 'Proof and description for this test channel.',
        audience: 4555,
        views: 12520,
        videos: 12,
        price: 10000,
        revenue: 1500,
        negotiable: true,
        monetization: 'monetized',
        warning: false,
        copyright: false,
        strike: false,
        screenshots: [],
        attest: true,
        ...fields,
      },
      'PUT',
    ),
  )
}
test(
  'seller, buyer and admin flow using a running demo instance',
  { skip: !integration },
  async () => {
    const admin = client(),
      seller = client(),
      buyer = client(),
      viewer = client()
    const suffix = Date.now().toString(36)
    const site = ok(await viewer('/site'))
    assert.equal(site.demo, true, 'Integration tests require DEMO_MODE')
    assert.equal(site.methods.usdt_trc20, false)
    assert.equal(site.methods.binance, false)
    const [sellerUser, buyerUser] = await Promise.all([
      signup(seller, 'seller', suffix),
      signup(buyer, 'buyer', suffix),
    ])
    const receiptFile = new FormData()
    receiptFile.set('file', new Blob([png], { type: 'image/png' }), 'receipt.png')
    receiptFile.set('purpose', 'deposit')
    const depositReceipt = ok(await buyer('/media', receiptFile))._id
    assert.deepEqual(ok(await buyer('/media/' + depositReceipt)), new Uint8Array(png))
    assert.equal((await viewer('/media/' + depositReceipt)).status, 404)
    assert.equal((await seller('/media/' + depositReceipt)).status, 404)
    assert.equal(
      ok(
        await admin('/auth/login', {
          email: adminEmail,
          password: adminPassword,
        }),
      ).role,
      'admin',
    )
    assert.equal((await seller('/admin/overview')).status, 403)
    assert.deepEqual(
      ok(await admin('/media/' + depositReceipt)),
      new Uint8Array(png),
    )
    const file = new FormData()
    file.set('file', new Blob([png], { type: 'image/png' }), 'cover.png')
    const cover = ok(await seller('/media', file))._id
    assert.equal((await viewer('/media/' + cover)).status, 404)
    const row = await listing(seller, 'tiktok', 'tiktok' + suffix, { cover })
    assert.equal(row.status, 'pending')
    assert.equal((await viewer('/listings/' + row._id)).status, 404)
    assert.equal((await admin('/listings/' + row._id)).status, 200)
    assert.equal(
      (
        await admin('/admin/listings/' + row._id, {
          action: 'publish',
          confirmed: false,
        })
      ).status,
      400,
    )
    ok(
      await admin('/admin/listings/' + row._id, {
        action: 'publish',
        confirmed: true,
      }),
    )
    const initialProfile = ok(
      await viewer('/seller/' + sellerUser._id + '?page=1'),
    )
    assert.equal(initialProfile.seller.email, undefined)
    assert.equal(initialProfile.seller.phone, undefined)
    assert.equal(initialProfile.stats.listings, 1)
    assert.equal(initialProfile.platformCounts.tiktok, 1)
    assert.equal(initialProfile.items[0]._id, row._id)
    assert.equal(initialProfile.reviewSummary.count, 0)
    const live = ok(await viewer('/listings/' + row._id))
    assert.equal(live.proof, undefined)
    assert.equal(live.status, 'live')
    assert.deepEqual(ok(await viewer('/media/' + cover)), new Uint8Array(png))
    const search = ok(
      await viewer(
        '/listings?platform=tiktok&q=' + suffix + '&min=10000&max=10000',
      ),
    )
    assert.equal(search.total, 1)
    assert.equal(search.items[0]._id, row._id)
    ok(await buyer('/wishlist/' + row._id, { saved: true }, 'PUT'))
    assert.equal(ok(await buyer('/wishlist'))[0]._id, row._id)
    const chat = ok(await buyer('/chat/inquiry/' + row._id, { agreed: true }))
    assert.equal((await viewer('/chat/' + chat._id)).status, 401)
    ok(
      await buyer('/chat/' + chat._id + '/messages', {
        body: 'Can you share more on audience demographics?',
      }),
    )
    assert.equal(ok(await seller('/chat/' + chat._id + '/messages')).length, 1)
    assert.equal(
      (
        await buyer('/chat/' + chat._id + '/messages', {
          body: 'Email someone@example.net',
        })
      ).status,
      400,
    )
    const imported = {
      platform: 'youtube',
      url: 'https://www.youtube.com/@import' + suffix,
      title: 'Imported test channel',
      category: 'Technology',
      price: 12000,
    }
    const firstImport = ok(await seller('/my/import', { rows: [imported] }))[0]
    assert.ok(firstImport.id)
    assert.equal(
      ok(await seller('/my/import', { rows: [imported] }))[0].id,
      firstImport.id,
    )
    assert.equal((await viewer('/listings/' + firstImport.id)).status, 404)
    assert.equal(
      ok(await seller('/listings/' + firstImport.id)).status,
      'draft',
    )
    assert.equal(
      ok(
        await buyer(
          '/account/kyc/details',
          { country: 'PK', phone: '+923001234567' },
          'PUT',
        ),
      ).country,
      'PK',
    )
    const identityImage = async (request, filename) => {
      const form = new FormData()
      form.set('file', new Blob([png], { type: 'image/png' }), filename)
      form.set('purpose', 'identity')
      return ok(await request('/media', form))._id
    }
    const identityVideo = async (request, bytes) => {
      const form = new FormData()
      form.set(
        'file',
        new Blob([bytes], { type: 'video/webm' }),
        'identity.webm',
      )
      return ok(await request('/account/kyc/video', form))._id
    }
    const [front, back] = await Promise.all([
      identityImage(buyer, 'front.png'),
      identityImage(buyer, 'back.png'),
    ])
    const videoBytes = Buffer.from('1a45dfa3000000', 'hex')
    const video = await identityVideo(buyer, videoBytes)
    const submitted = ok(
      await buyer('/account/kyc/documents', {
        documentType: 'identity_card',
        legalName: 'Buyer Test',
        documentNumber: '1234-5678-9012',
        address: '12 Example Street, Test City',
        front,
        back,
        video,
      }),
    )
    assert.equal(submitted.kyc, 'pending')
    assert.equal(submitted.identityVerificationStatus, 'pending')
    assert.equal((await viewer('/media/' + front)).status, 404)
    assert.equal((await seller('/media/' + front)).status, 404)
    assert.equal((await buyer('/media/' + front)).status, 404)
    assert.equal((await buyer('/media/' + video)).status, 404)
    assert.equal((await viewer('/media/' + video)).status, 404)
    assert.deepEqual(ok(await admin('/media/' + front)), new Uint8Array(png))
    assert.equal(
      (
        await seller('/admin/users/' + buyerUser._id + '/identity')
      ).status,
      403,
    )
    const identityReview = ok(
      await admin('/admin/users/' + buyerUser._id + '/identity'),
    )
    assert.equal(identityReview.submission.documentNumber, '1234-5678-9012')
    assert.deepEqual(
      ok(await admin('/media/' + video)),
      new Uint8Array(videoBytes),
    )
    ok(
      await admin('/admin/users/' + buyerUser._id, {
        action: 'reject_kyc',
        note: 'Retake the video with your face in frame.',
      }),
    )
    const retryState = ok(
      await buyer(
        '/account/kyc/details',
        { country: 'PK' },
        'PUT',
      ),
    )
    assert.equal(retryState.kyc, 'retry')
    assert.equal(
      retryState.identityReviewNote,
      'Retake the video with your face in frame.',
    )
    assert.equal((await buyer('/media/' + front)).status, 404)
    assert.equal((await admin('/media/' + back)).status, 404)
    assert.deepEqual(
      ok(await admin('/media/' + video)),
      new Uint8Array(videoBytes),
    )
    const [frontRetry, backRetry] = await Promise.all([
      identityImage(buyer, 'front-retry.png'),
      identityImage(buyer, 'back-retry.png'),
    ])
    const retryVideoBytes = Buffer.from('1a45dfa3000100', 'hex')
    const retryVideo = await identityVideo(buyer, retryVideoBytes)
    ok(
      await buyer('/account/kyc/documents', {
        documentType: 'identity_card',
        legalName: 'Buyer Test',
        documentNumber: '1234-5678-9012',
        address: '12 Example Street, Test City',
        front: frontRetry,
        back: backRetry,
        video: retryVideo,
      }),
    )
    const retryReview = ok(
      await admin('/admin/users/' + buyerUser._id + '/identity'),
    )
    assert.equal(retryReview.history.length, 1)
    assert.equal(retryReview.history[0].video, video)
    ok(
      await admin('/admin/users/' + buyerUser._id, {
        action: 'approve_kyc',
      }),
    )
    assert.equal(
      ok(
        await buyer(
          '/account/kyc/details',
          { country: 'PK' },
          'PUT',
        ),
      ).kyc,
      'verified',
    )
    assert.equal((await admin('/media/' + frontRetry)).status, 404)
    assert.equal((await admin('/media/' + backRetry)).status, 404)
    const retainedProof = ok(
      await admin('/admin/users/' + buyerUser._id + '/identity'),
    )
    assert.equal(retainedProof.submission.status, 'verified')
    assert.equal(retainedProof.submission.documentNumber, undefined)
    assert.equal(retainedProof.submission.video, retryVideo)
    assert.equal(retainedProof.history.length, 1)
    assert.equal(retainedProof.history[0].status, 'rejected')
    assert.equal(retainedProof.history[0].video, video)
    assert.deepEqual(
      ok(await admin('/media/' + video)),
      new Uint8Array(videoBytes),
    )
    assert.deepEqual(
      ok(await admin('/media/' + retryVideo)),
      new Uint8Array(retryVideoBytes),
    )
    assert.equal(ok(await buyer('/account/delivery')).preferences.email, false)
    const support = ok(await buyer('/chat/support', {}))
    ok(
      await buyer('/chat/' + support._id + '/messages', {
        body: 'Could I get help with this catalogue?',
      }),
    )
    assert.equal(
      ok(await admin('/chat/' + support._id + '/messages'))[0].body,
      'Could I get help with this catalogue?',
    )
    const deposit = ok(
      await buyer('/wallet/topups', { method: 'demo', amount: 25000 }),
    )
    for (const response of await Promise.all([
      buyer('/wallet/topups/' + deposit._id + '/check', {}),
      buyer('/wallet/topups/' + deposit._id + '/check', {}),
    ])) {
      assert.equal(ok(response).status, 'paid')
    }
    assert.equal(ok(await buyer('/wallet')).balances.crypto, 25000)
    const attempts = await Promise.all(
      Array.from({ length: 2 }, () =>
        buyer('/deals', {
          listing: row._id,
          expectedPrice: 10000,
          mode: 'fastest',
          accessEmail: 'buyer@example.com',
          termsAccepted: true,
        }),
      ),
    )
    assert.equal(attempts.filter((x) => x.status === 201).length, 1)
    const deal = attempts.find((x) => x.status === 201).data
    assert.equal(deal.accessEmail, 'buyer@example.com')
    assert.ok(deal.termsAcceptedAt)
    assert.equal(
      ok(await buyer('/deals/' + deal._id)).accessEmail,
      'buyer@example.com',
    )
    assert.equal(
      Object.hasOwn(ok(await seller('/deals/' + deal._id)), 'accessEmail'),
      false,
    )
    assert.ok(
      ok(await seller('/chat')).some(
        (thread) =>
          thread.kind === 'deal' && String(thread.source) === String(deal._id),
      ),
    )
    assert.equal(ok(await buyer('/wallet')).balances.crypto, 14500)
    assert.equal(
      (
        await admin('/admin/deals/' + deal._id, {
          action: 'release',
          note: 'Checked confirmation',
        })
      ).status,
      409,
    )
    const sellerAction = ok(
      await seller('/deals/' + deal._id + '/action', { action: 'sent' }),
    )
    assert.equal(Object.hasOwn(sellerAction, 'accessEmail'), false)
    ok(await buyer('/deals/' + deal._id + '/action', { action: 'confirm' }))
    ok(
      await buyer('/deals/' + deal._id + '/action', {
        action: 'dispute',
        note: 'Please review transfer evidence.',
      }),
    )
    ok(
      await admin('/admin/deals/' + deal._id, {
        action: 'resume',
        note: 'Reviewed transfer evidence.',
      }),
    )
    ok(
      await admin('/admin/deals/' + deal._id, {
        action: 'release',
        note: 'Checked completed handoff.',
      }),
    )
    assert.equal(ok(await seller('/wallet')).balances.earnings, 10000)
    assert.equal(ok(await buyer('/invoices'))[0]._id, deal._id)
    assert.equal(ok(await viewer('/listings/' + row._id)).status, 'sold')
    const staffPath = '/admin/deals/' + deal._id + '/messages'
    assert.equal(
      (await buyer(staffPath, { body: 'Unauthorized sender' })).status,
      403,
    )
    const staff = ok(
      await admin(staffPath, {
        body: 'Review complete. Check the deal timeline.',
      }),
    )
    const dealChat = ok(await buyer('/deals/' + deal._id + '/thread', {}))
    assert.equal(
      ok(await buyer('/chat/' + dealChat._id + '/messages')).at(-1)._id,
      staff._id,
    )
    assert.ok(
      ok(await seller('/chat')).some(
        (thread) => String(thread._id) === String(dealChat._id),
      ),
    )
    assert.ok(
      ok(await seller('/chat/' + dealChat._id + '/messages')).some(
        (message) => String(message._id) === String(staff._id),
      ),
    )
    assert.equal(staff.staff, true)
    const review = ok(
      await buyer('/deals/' + deal._id + '/review', {
        rating: 5,
        comment: 'Clear seller communication.',
      }),
    )
    assert.equal(
      ok(
        await buyer('/deals/' + deal._id + '/review', {
          rating: 1,
          comment: 'A duplicate review.',
        }),
      )._id,
      review._id,
    )
    const reviewedProfile = ok(await viewer('/seller/' + sellerUser._id))
    assert.equal(reviewedProfile.reviews[0].rating, 5)
    assert.equal(reviewedProfile.reviewSummary.average, 5)
    assert.equal(reviewedProfile.reviewSummary.count, 1)
    assert.ok(
      ok(await viewer('/top-sellers')).some(
        (row) => row.seller._id === sellerUser._id,
      ),
    )
    assert.equal((await viewer('/wallet/topups/' + deposit._id)).status, 401)
    assert.equal(
      ok(await buyer('/wallet/topups/' + deposit._id)).status,
      'paid',
    )
    const payout = ok(
      await seller('/wallet/withdrawals', {
        amount: 4000,
        network: 'BEP20',
        destination: '0x' + 'ab'.repeat(20),
      }),
    )
    const outcomes = await Promise.all([
      admin('/admin/payouts/' + payout._id, {
        status: 'rejected',
        reference: 'Test cancellation',
      }),
      admin('/admin/payouts/' + payout._id, {
        status: 'rejected',
        reference: 'Test cancellation',
      }),
    ])
    assert.equal(outcomes.filter((x) => x.status === 200).length, 1)
    assert.equal(ok(await seller('/wallet')).balances.earnings, 10000)
    const youtube = await listing(seller, 'youtube', 'youtube' + suffix, {
      language: 'Urdu',
      audienceCountry: 'PK',
      channelAge: 24,
    })
    ok(
      await admin('/admin/listings/' + youtube._id, {
        action: 'publish',
        confirmed: true,
      }),
    )
    const filteredProfile = ok(
      await viewer(
        '/seller/' + sellerUser._id + '?platform=youtube&page=1',
      ),
    )
    assert.equal(filteredProfile.total, 1)
    assert.equal(filteredProfile.items[0]._id, youtube._id)
    assert.equal(
      ok(
        await viewer(
          '/listings?platform=youtube&country=PK&language=urdu&minAge=12',
        ),
      ).items[0]._id,
      youtube._id,
    )
    ok(
      await seller(
        '/account/selling',
        { modes: ['fastest'], network: 'BEP20', destination: '' },
        'PUT',
      ),
    )
    const hold = ok(
      await buyer('/deals', {
        listing: youtube._id,
        expectedPrice: 10000,
        mode: 'fastest',
        accessEmail: 'buyer@example.com',
        termsAccepted: true,
      }),
    )
    assert.equal(
      ok(await seller('/deals/' + hold._id + '/action', { action: 'sent' }))
        .holdDays,
      7,
    )
    assert.equal(
      (await buyer('/deals/' + hold._id + '/action', { action: 'confirm' }))
        .status,
      409,
    )
    ok(
      await admin('/admin/deals/' + hold._id, {
        action: 'refund',
        note: 'Approved test refund.',
      }),
    )
    assert.equal(ok(await buyer('/wallet')).balances.crypto, 14500)
    const ticket = ok(
      await buyer('/account/support', {
        subject: 'Help with a listing',
        message: 'Please review the creator listing status.',
      }),
    )
    ok(
      await admin('/admin/tickets/' + ticket._id, {
        status: 'resolved',
        response: 'Your listing was reviewed.',
      }),
    )
    assert.equal(ok(await buyer('/account/support'))[0].status, 'resolved')
    assert.ok(ok(await buyer('/account/notifications')).length)
    ok(
      await admin(
        '/admin/settings',
        { ...site, announcement: 'Integration test announcement' },
        'PUT',
      ),
    )
    assert.equal(
      ok(await viewer('/site')).announcement,
      'Integration test announcement',
    )
    ok(await admin('/admin/settings', site, 'PUT'))
    ok(await admin('/admin/users/' + sellerUser._id, { action: 'block' }))
    assert.equal(ok(await seller('/auth/me')), null)
    assert.equal(ok(await buyer('/auth/me'))._id, buyerUser._id)
  },
)

test(
  'Google OAuth authenticates via a stubbed provider and rejects a reused state',
  { skip: !integration || process.env.ACCSWAP_TEST_MOCK_OAUTH !== 'true' },
  async () => {
    for (const next of ['/app/profile', '/app/wallet']) {
      const response = await fetch(base + '/api/auth/google', {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ agreed: true, next }),
      })
      assert.equal(response.status, 200)
      const cookie = response.headers.get('set-cookie').split(';')[0]
      const { url } = await response.json()
      const state = new URL(url).searchParams.get('state')
      assert.equal(
        new URL(url).searchParams.get('code_challenge_method'),
        'S256',
      )
      assert.equal(
        new URL(url).searchParams.get('redirect_uri'),
        apiOrigin + '/api/auth/google/callback',
      )
      const callback =
        base +
        '/api/auth/google/callback?' +
        new URLSearchParams({ code: 'offline-oauth-code', state })
      const signed = await fetch(callback, {
        redirect: 'manual',
        headers: { Cookie: cookie },
      })
      assert.equal(
        signed.headers.get('location'),
        new URL(next, origin).toString(),
      )
      const session = signed.headers
        .getSetCookie()
        .find((value) => value.startsWith('accswap_session='))
        .split(';')[0]
      const account = await fetch(base + '/api/auth/me', {
        headers: { Cookie: session },
      }).then((result) => result.json())
      assert.equal(account.email, 'google-session@test.invalid')
      assert.equal(account.googleLinked, true)
      const replay = await fetch(callback, {
        redirect: 'manual',
        headers: { Cookie: cookie },
      })
      assert.equal(
        replay.headers.get('location'),
        new URL('/auth?oauth=failed', origin).toString(),
      )
    }
  },
)
