import assert from 'node:assert/strict'
import test from 'node:test'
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
} from '../src/core.js'
import {
  dealStartInput,
  reviewManualDeposit,
  splitFee,
  walletUpgradeInput,
} from '../src/deals.js'
import { oauthDestination } from '../src/auth.js'
import { isTrc20Address } from '../src/services.js'
import { displayAmount } from '../../frontend/src/preferences.js'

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
  assert.equal(premiumPrice(600, 12), 6984)
  assert.equal(premiumPrice(600, 24), 13536)
  assert.throws(() => premiumPrice(600, 6))
  assert.equal(walletUpgradeInput.parse({ kind: 'premium', months: 2 }).months, 2)
  assert.throws(() => walletUpgradeInput.parse({ kind: 'premium' }))
  assert.equal(walletUpgradeInput.parse({ kind: 'reseller' }).kind, 'reseller')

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
test('manual deposits accept only TRON TRC20 addresses', () => {
  assert.equal(
    isTrc20Address('T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb'),
    true,
  )
  for (const address of ['', '0x1234', 'Tshort', 'T' + '0'.repeat(33)])
    assert.equal(isTrc20Address(address), false)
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
              findOne: async (filter) =>
                String(state.payment._id) === String(filter._id) &&
                state.payment.method === filter.method &&
                state.payment.status === filter.status
                  ? { ...state.payment }
                  : null,
              updateOne: async (filter, update) => {
                if (
                  String(state.payment._id) !== String(filter._id) ||
                  state.payment.method !== filter.method ||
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
    ok(await seller('/deals/' + deal._id + '/action', { action: 'sent' }))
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
        { modes: ['safest'], network: 'BEP20', destination: '' },
        'PUT',
      ),
    )
    assert.equal(
      (
        await buyer('/deals', {
          listing: youtube._id,
          expectedPrice: 10000,
          mode: 'fastest',
          accessEmail: 'buyer@example.com',
          termsAccepted: true,
        })
      ).status,
      409,
    )
    const hold = ok(
      await buyer('/deals', {
        listing: youtube._id,
        expectedPrice: 10000,
        mode: 'safest',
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
