import 'dotenv/config';
import express from 'express'
import cookieParser from 'cookie-parser'
import helmet from 'helmet'
import rateLimit from 'express-rate-limit'
import { MongoClient } from 'mongodb'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { ZodError } from 'zod'
import { accountRoutes } from './account.js'
import { adminRoutes } from './admin.js'
import { authentication, authRoutes, ensureAdmin, googleReady } from './auth.js'
import { chatRoutes } from './chat.js'
import { additionalTopics, bad, defaults, demo, env, origin } from './core.js'
import { dealsRoutes, paymentAvailability } from './deals.js'
import { deliveryRoutes, startDelivery } from './delivery.js'
import { marketRoutes } from './market.js'
import { apifyReady, kycReady, youtubeReady } from './services.js'
import { seed } from './seed.js'
import { assignExistingTransactionIds } from './transaction-id.js'

const client = new MongoClient(
  env.MONGODB_URI || 'mongodb://127.0.0.1:27017/accswap?replicaSet=rs0',
  {
    serverSelectionTimeoutMS: 10000,
    dbName: env.MONGODB_DB_NAME || undefined,
  },
)
await client.connect()
const configuredDb = client.db().databaseName
const db = client.db(demo ? configuredDb + '_demo' : configuredDb)
if (!demo && configuredDb.endsWith('_demo'))
  throw new Error('Production cannot use a demo database.')
const activeClaim = {
  $or: [{ status: 'pending' }, { status: 'live' }, { status: 'reserved' }],
}
const indexes = {
  users: [
    [{ email: 1 }, { unique: true }],
    [{ username: 1 }, { unique: true }],
    [{ referralCode: 1 }, { unique: true }],
    [{ googleSub: 1 }, { unique: true, sparse: true }],
    [{ referrer: 1 }],
  ],
  sessions: [[{ expiresAt: 1 }, { expireAfterSeconds: 0 }], [{ user: 1 }]],
  tokens: [
    [{ expiresAt: 1 }, { expireAfterSeconds: 0 }],
    [{ user: 1, kind: 1 }],
  ],
  listings: [
    [{ status: 1, platform: 1, createdAt: -1 }],
    [{ status: 1, platform: 1, price: 1 }],
    [{ owner: 1, createdAt: -1 }],
    [
      { claimKey: 1 },
      {
        unique: true,
        partialFilterExpression: {
          claimKey: { $type: 'string' },
          ...activeClaim,
        },
      },
    ],
    [
      { owner: 1, importKey: 1 },
      {
        unique: true,
        partialFilterExpression: { importKey: { $type: 'string' } },
      },
    ],
    [{ cover: 1 }],
    [{ screenshots: 1 }],
  ],
  reviews: [[{ deal: 1 }, { unique: true }], [{ seller: 1, createdAt: -1 }]],
  favorites: [[{ user: 1, listing: 1 }, { unique: true }]],
  reports: [[{ listing: 1, user: 1 }, { unique: true }]],
  media: [
    [{ owner: 1, createdAt: -1 }],
    [{ expiresAt: 1 }, { expireAfterSeconds: 0 }],
  ],
  deals: [
    [{ transactionId: 1 }, { unique: true, sparse: true }],
    [{ buyer: 1, createdAt: -1 }],
    [{ seller: 1, createdAt: -1 }],
    [{ status: 1, createdAt: -1 }],
  ],
  threads: [[{ key: 1 }, { unique: true }], [{ members: 1, updatedAt: -1 }]],
  messages: [[{ thread: 1, _id: -1 }], [{ image: 1 }]],
  notifications: [
    [{ user: 1, createdAt: -1 }],
    [{ deliveryClaimed: 1, createdAt: 1 }],
    [{ emailPending: 1, emailNextAttempt: 1, createdAt: 1 }],
  ],
  payments: [
    [{ user: 1, createdAt: -1 }],
    [
      { changeNowId: 1 },
      {
        unique: true,
        partialFilterExpression: {
          method: 'changenow',
          changeNowId: { $type: 'string' },
        },
      },
    ],
  ],
  payouts: [
    [{ user: 1, createdAt: -1 }],
    [
      { settlement: 1 },
      { unique: true, partialFilterExpression: { status: 'paid' } },
    ],
  ],
  ledger: [[{ user: 1, createdAt: -1 }]],
  tickets: [[{ user: 1, createdAt: -1 }]],
  audit: [[{ createdAt: -1 }]],
}
await Promise.all(
  Object.entries(indexes).map(async ([collection, items]) => {
    for (const [key, options] of items)
      await db.collection(collection).createIndex(key, options)
  }),
)
await ensureAdmin(db)
await seed(db)
await assignExistingTransactionIds(db)
const normalizeEnabledPlatforms = (platforms) => [
  ...new Set([
    ...platforms.map((value) => (value === 'telegram' ? 'tiktok' : value)),
    'facebook',
  ]),
]
const storedSiteSettings = await db.collection('settings').findOne({ _id: 'site' })
if (storedSiteSettings) {
  await db.collection('settings').updateOne(
    { _id: 'site', categories: { $exists: false } },
    { $set: { categories: defaults.categories } },
  )
  await db.collection('settings').updateOne(
    { _id: 'site', topicsVersion: { $ne: 1 } },
    { $addToSet: { categories: { $each: additionalTopics } }, $set: { topicsVersion: 1 } },
  )
  if (storedSiteSettings.heleketEnabledVersion !== 1)
    await db.collection('settings').updateOne(
      { _id: 'site' },
      { $set: { enableHeleket: true, heleketEnabledVersion: 1 } },
    )
  if (storedSiteSettings.manualCryptoVersion !== 1)
    await db.collection('settings').updateOne(
      { _id: 'site' },
      { $set: { enableBinance: true, manualCryptoVersion: 1 } },
    )
  const savedPlatforms =
    storedSiteSettings.enabledPlatforms || defaults.enabledPlatforms
  const normalizedPlatforms = normalizeEnabledPlatforms(savedPlatforms)
  const enabledPlatforms =
    storedSiteSettings.platformConfigVersion === 2
      ? normalizedPlatforms
      : [...new Set([...normalizedPlatforms, 'instagram'])]
  if (
    storedSiteSettings.platformConfigVersion !== 2 ||
    enabledPlatforms.length !== savedPlatforms.length ||
    enabledPlatforms.some((value, index) => value !== savedPlatforms[index])
  )
    await db.collection('settings').updateOne(
      { _id: 'site' },
      {
        $set: {
          enabledPlatforms,
          platformConfigVersion: 2,
        },
      },
    )
}
if (storedSiteSettings) {
  const updatedSettings = {}
  if (storedSiteSettings.primaryColor === '#55345d')
    updatedSettings.primaryColor = defaults.primaryColor
  if (storedSiteSettings.accentColor === '#c9efb3')
    updatedSettings.accentColor = defaults.accentColor
  if (
    storedSiteSettings.privacy ===
    'Accswap uses your profile and transaction information to provide the marketplace. Identity checks take place through the configured verification provider. Contact support to request access to or deletion of your information.'
  )
    updatedSettings.privacy = defaults.privacy
  if (storedSiteSettings.supportEmail === 'support@example.com')
    updatedSettings.supportEmail = defaults.supportEmail
  if (Object.keys(updatedSettings).length)
    await db.collection('settings').updateOne(
      { _id: 'site' },
      { $set: updatedSettings },
    )
}
if (storedSiteSettings?.pinPricingVersion !== 1) {
  await db.collection('settings').updateOne(
    { _id: 'site', pinPricingVersion: { $ne: 1 } },
    { $set: { pinPrice: defaults.pinPrice, pinPricingVersion: 1 } },
  )
}
if (storedSiteSettings?.premiumPricingVersion !== 1) {
  const premiumSettings = { premiumPricingVersion: 1 }
  if (storedSiteSettings?.resellerPrice === 500)
    premiumSettings.resellerPrice = defaults.resellerPrice
  await db
    .collection('settings')
    .updateOne({ _id: 'site' }, { $set: premiumSettings })
}
if (storedSiteSettings?.feePricingVersion !== 1) {
  const savedFees = storedSiteSettings?.fees || defaults.fees
  const fees = { ...savedFees }
  fees.premium ??= fees.reseller ?? defaults.fees.premium
  delete fees.reseller
  if (fees.standard === 5) fees.standard = defaults.fees.standard
  if (fees.verified === 4) fees.verified = defaults.fees.verified
  await db.collection('settings').updateOne(
    { _id: 'site' },
    { $set: { fees, feePricingVersion: 1 } },
  )
}
if (storedSiteSettings && storedSiteSettings.faqContentVersion !== 2) {
  const previousFaqs = [
    {
      question: 'How do I buy a creator account?',
      answer:
        'Open a creator account listing, message the seller or start a deal. The deal room shows price, fees and the steps to confirm the handoff.',
    },
    {
      question: 'How do sellers verify a listing?',
      answer:
        'Add the unique verification code to the channel description or bio. A reviewer checks ownership and listing details before publication.',
    },
    {
      question: 'When does a seller get paid?',
      answer:
        'Release follows buyer confirmation, the applicable review period, and admin approval. Review the deal timeline for the exact release conditions.',
    },
  ]
  const savedFaqs = storedSiteSettings.faqs || []
  const paymentQuestion = 'What payment methods does AccSwap accept?'
  const previousPaymentAnswer =
    'Available methods depend on site configuration. Wallets can use service credits and, when enabled, manually reviewed USDT deposits on BSC (BEP20) or TRON (TRC20), and Bitcoin (BTC) deposits. Hosted card checkout is available only when a payment provider is configured. Check your wallet for the methods currently enabled; USDC and Apple Pay are not currently advertised as supported methods.'
  const currentPaymentAnswer = defaults.faqs.find(
    (faq) => faq.question === paymentQuestion,
  ).answer
  const isDefaultFaqs =
    savedFaqs.length === previousFaqs.length &&
    savedFaqs.every(
      (faq, index) =>
        faq.question === previousFaqs[index].question &&
        faq.answer === previousFaqs[index].answer,
    )
  const faqSettings = { faqContentVersion: 2 }
  if (!savedFaqs.length || isDefaultFaqs) faqSettings.faqs = defaults.faqs
  else if (
    savedFaqs.some(
      (faq) =>
        faq.question === paymentQuestion &&
        faq.answer === previousPaymentAnswer,
    )
  )
    faqSettings.faqs = savedFaqs.map((faq) =>
      faq.question === paymentQuestion && faq.answer === previousPaymentAnswer
        ? { ...faq, answer: currentPaymentAnswer }
        : faq,
    )
  await db
    .collection('settings')
    .updateOne({ _id: 'site' }, { $set: faqSettings })
}
startDelivery(db)
const settings = async () => {
  const row = await db.collection('settings').findOne({ _id: 'site' })
  if (!row) return structuredClone(defaults)
  const fields = { ...row }
  delete fields._id
  delete fields.platformConfigVersion
  delete fields.premiumPricingVersion
  delete fields.pinPricingVersion
  delete fields.feePricingVersion
  delete fields.faqContentVersion
  delete fields.manualCryptoVersion
  delete fields.heleketEnabledVersion
  return {
    ...defaults,
    ...fields,
    enabledPlatforms: normalizeEnabledPlatforms(
      fields.enabledPlatforms || defaults.enabledPlatforms,
    ),
  }
}
const app = express()
app.disable('x-powered-by')
if (env.TRUST_PROXY === '1') app.set('trust proxy', 1)
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        imgSrc: ["'self'", 'data:', 'blob:'],
        upgradeInsecureRequests: env.NODE_ENV === 'production' ? [] : null,
      },
    },
    strictTransportSecurity: env.NODE_ENV === 'production' ? undefined : false,
  }),
)
app.use(
  '/api',
  rateLimit({
    windowMs: 60000,
    limit: 480,
    message: { error: 'Slow down and try again shortly.' },
  }),
)
app.use('/api', (req, res, next) => {
  const requestOrigin = req.headers.origin
  if (requestOrigin && requestOrigin === origin) {
    res.setHeader('Access-Control-Allow-Origin', requestOrigin)
    res.setHeader('Access-Control-Allow-Credentials', 'true')
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization',
    )
    res.setHeader(
      'Access-Control-Allow-Methods',
      'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    )
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204)
  next()
})
app.use('/api', (req, _res, next) => {
  if (
    !['GET', 'HEAD', 'OPTIONS'].includes(req.method) &&
    req.headers.origin &&
    req.headers.origin !== origin
  )
    throw bad('Request origin is not allowed.', 403)
  next()
})
app.use(
  '/api',
  express.json({ limit: '96kb' }),
  cookieParser(),
  authentication(db),
)
app.get('/api/health', (_req, res) => res.json({ ok: true }))
app.get('/api/site', async (_req, res) => {
  const config = await settings()
  res.json({
    ...config,
    demo,
    googleReady: googleReady(),
    kycReady: kycReady(),
    youtubeReady: youtubeReady(),
    apifyReady: apifyReady(),
    methods: paymentAvailability(config),
  })
})
const chat = chatRoutes(db, client, settings)
app.use('/api/auth', authRoutes(db, client))
app.use(
  '/api/admin',
  adminRoutes(
    db,
    client,
    settings,
    chat.sendDealMessage,
    chat.sendSupportMessage,
  ),
)
app.use(
  '/api',
  marketRoutes(db, settings),
  chat.router,
  deliveryRoutes(db),
  accountRoutes(db, client),
  dealsRoutes(db, client, settings, chat.getThread),
)
app.use('/api', (_req, res) =>
  res.status(404).json({ error: 'Endpoint not found.' }),
)
const dist = fileURLToPath(new URL('../../frontend/dist/', import.meta.url))
if (existsSync(join(dist, 'index.html'))) {
  app.use((req, res, next) => {
    if (!['GET', 'HEAD'].includes(req.method)) return next()
    const url = new URL(req.originalUrl, 'https://accswap.com')
    const path = url.pathname.replace(/\/+$/, '') || '/'
    if (req.hostname === 'www.accswap.com')
      return res.redirect(301, 'https://accswap.com' + path + url.search)
    if (url.pathname !== path) return res.redirect(301, path + url.search)
    const alias = path.replace(/^\/channel\//i, '/listing/').replace(/^\/user\//i, '/seller/')
    const destination = alias === '/escrow' ? '/how-it-works' : alias === '/sell-youtube-channel' ? '/sell' : alias
    if (destination !== path) return res.redirect(301, destination + url.search)
    const seo = join(dist, 'seo', path.slice(1).replaceAll('/', '--') + '.html')
    if (path !== '/' && existsSync(seo)) return res.sendFile(seo)
    next()
  })
  app.use(express.static(dist))
  app.get('/{*path}', (_req, res) => res.sendFile(join(dist, 'index.html')))
}
app.use((error, req, res, _next) => {
  if (error instanceof ZodError) {
    const issue = error.issues[0]
    return res.status(400).json({
      error:
        (issue.path.length ? issue.path.join('.') + ' — ' : '') + issue.message,
    })
  }
  if (error.code === 11000)
    return res
      .status(409)
      .json({ error: 'This value or transaction reference is already in use.' })
  if (error.code === 'LIMIT_FILE_SIZE')
    return res.status(413).json({
      error: req.path.endsWith('/account/kyc/video')
        ? 'Choose a video smaller than 12 MB.'
        : 'Choose an image smaller than 2 MB.',
    })
  const status = Number.isInteger(error.status) ? error.status : 500
  if (status >= 500 && !error.status) console.error(error)
  res.status(status).json({
    error: status === 500 ? 'Something went wrong. Try again.' : error.message,
  })
})
const port = Number(env.PORT || 3200)
const server = app.listen(port, env.HOST || '127.0.0.1', () =>
  console.log('Accswap listening on ' + port + ' (demo=' + demo + ')'),
)
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () =>
    server.close(() => client.close().then(() => process.exit())),
  )
