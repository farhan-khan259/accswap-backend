import { Router } from 'express'
import { encryptCredentials } from './credentials.js'
import { ObjectId } from 'mongodb'
import { z } from 'zod'
import {
  bad,
  addCalendarMonths,
  date,
  days,
  demo,
  email,
  hasPremium,
  id,
  json,
  money,
  premiumPrice,
  required,
  requireClean,
  sellerModes,
  same,
  text,
  fee,
} from './core.js'
import { signedIn } from './auth.js'
import {
  binanceReady,
  cardReady,
  changeNowReady,
  checkCheckout,
  createCheckout,
  getChangeNowStatus,
  heleketReady,
  interpretChangeNowStatus,
  isManualCryptoMethod,
  manualCryptoLabel,
  manualCryptoMethods,
  verifyHeleketSignature,
} from './services.js'
import { notify } from './market.js'
import { nextTransactionId } from './transaction-id.js'

export const buckets = ['credits', 'crypto', 'earnings']
export const transact = (client, fn) =>
  client.withSession((session) => session.withTransaction(() => fn(session)))
export async function balance(db, user, session) {
  return (
    (await db.collection('balances').findOne({ _id: user }, { session })) || {
      credits: 0,
      crypto: 0,
      earnings: 0,
    }
  )
}
export async function ledger(db, user, changes, kind, reference, session) {
  const balances = db.collection('balances')
  await balances.updateOne(
    { _id: user },
    { $setOnInsert: { credits: 0, crypto: 0, earnings: 0 } },
    { upsert: true, session },
  )
  const test = { _id: user }
  for (const [key, amount] of Object.entries(changes))
    if (amount < 0) test[key] = { $gte: -amount }
  const result = await balances.updateOne(test, { $inc: changes }, { session })
  if (!result.matchedCount)
    throw bad('Insufficient balance for this action.', 409)
  await db
    .collection('ledger')
    .insertOne(
      { user, changes, kind, reference, createdAt: date() },
      { session },
    )
}
export function splitFee(wallet, amount) {
  const credits = Math.min(wallet.credits, amount)
  return { credits, crypto: amount - credits }
}
export function fundDeal(wallet, feeAmount, listingPrice = 0) {
  const funded = splitFee(wallet, feeAmount)
  funded.crypto += listingPrice
  if (funded.crypto > wallet.crypto)
    throw bad(
      'Your wallet balance is insufficient. Add service credits or crypto to continue.',
      409,
    )
  return funded
}
export function paymentAvailability(config) {
  return {
    binance: false,
    ...Object.fromEntries(
      manualCryptoMethods.map((method) => [method, false]),
    ),
    card: false,
    heleket: config.enableHeleket && heleketReady(),
    changenow: config.enableChangeNow && changeNowReady(),
    demo,
  }
}
const scope = (user) => ({ $or: [{ buyer: user }, { seller: user }] })
const dealForParticipant = (deal, user) => {
  if (!same(deal.seller, user)) return deal
  const { accessEmail, ...visible } = deal
  return visible
}
const rowId = (req) => id(req.params.id)
const mode = z.literal('fastest')
export const dealStartInput = z.object({
  listing: z.string(),
  mode,
  expectedPrice: money,
  accessEmail: email.optional(),
  facebookProfileLink: z
    .string()
    .trim()
    .max(2048)
    .optional(),
  termsAccepted: z.literal(true),
})
const premiumTerm = z.union([z.literal(2), z.literal(12), z.literal(24)])
export const walletUpgradeInput = z
  .object({
    kind: z.enum(['pin', 'premium', 'reseller']),
    listing: z.string().optional(),
    months: premiumTerm.optional(),
    pinDays: z.union([z.literal(14), z.literal(30)]).optional(),
  })
  .superRefine((input, context) => {
    if (input.kind === 'premium' && input.months === undefined)
      context.addIssue({
        code: 'custom',
        path: ['months'],
        message: 'Choose a Premium membership term.',
      })
  })
const reviewReason = text(900, 5)

export function canReleaseDeal(deal, now = date()) {
  const releaseTime = new Date(deal.releaseAt).getTime()
  if (!deal.escrowWorkflow && deal.status === 'confirmed')
    return Boolean(deal.releaseAt) && Number.isFinite(releaseTime) && releaseTime <= now.getTime()
  if (deal.platform === 'youtube')
    return deal.status === 'seven_day_hold' && Boolean(deal.releaseAt) && Number.isFinite(releaseTime) && releaseTime <= now.getTime()
  return ['instagram', 'tiktok', 'facebook'].includes(deal.platform) && deal.status === 'payment_received'
}

export async function resolveDeal(
  db,
  client,
  dealId,
  action,
  actor,
  note = '',
) {
  const deals = db.collection('deals')
  const listings = db.collection('listings')
  return transact(client, async (session) => {
    const deal = await required(deals, { _id: dealId }, undefined, { session })
    if (action === 'secure' || action === 'start_hold') {
      if (deal.status !== 'funded' || (action === 'start_hold' ? deal.platform !== 'youtube' : !['instagram', 'tiktok', 'facebook'].includes(deal.platform)))
        throw bad('This action is not available for this deal.', 409)
      const status = action === 'secure' ? 'account_secured' : 'seven_day_hold'
      const entry = { status, at: date(), actor, note }
      const extra = action === 'start_hold' ? { releaseAt: new Date(Date.now() + days(7)) } : {}
      const changed = await deals.updateOne({ _id: deal._id, status: 'funded' }, { $set: { status, ...extra, updatedAt: date() }, $push: { timeline: entry } }, { session })
      if (!changed.modifiedCount) throw bad('This deal has already changed. Refresh and try again.', 409)
      for (const user of [deal.buyer, deal.seller])
        await notify(db, user, 'Deal ' + status, deal.title, '/app/deals/' + deal._id, session)
      await db.collection('audit').insertOne({ actor, action: 'deal.' + action, target: deal._id, createdAt: date() }, { session })
      return { ...deal, ...extra, status, timeline: [...deal.timeline, entry] }
    }
    if (action === 'release') {
      if (!canReleaseDeal(deal))
        throw bad('The required payment and transfer steps must be completed first.', 409)
      if (deal.mode === 'fastest' && deal.platform === 'youtube')
        await ledger(
          db,
          deal.seller,
          { earnings: deal.price },
          'sale_earnings',
          deal._id,
          session,
        )
    } else if (action === 'refund') {
      if (['complete', 'refunded'].includes(deal.status))
        throw bad('This deal is already closed.', 409)
      if (deal.funded.credits || deal.funded.crypto)
        await ledger(
          db,
          deal.buyer,
          deal.funded,
          'deal_refund',
          deal._id,
          session,
        )
    } else if (action === 'resume') {
      if (deal.status !== 'disputed')
        throw bad('The deal is not disputed.', 409)
    }
    const status = {
      release: 'complete',
      refund: 'refunded',
      resume: deal.previousStatus,
    }[action]
    const entry = { status, at: date(), actor, note }
    const changed = await deals.updateOne(
      { _id: deal._id, status: deal.status },
      { $set: { status, updatedAt: date() }, $push: { timeline: entry } },
      { session },
    )
    if (!changed.modifiedCount) throw bad('This deal has already changed. Refresh and try again.', 409)
    if (action !== 'resume') {
      await db.collection('deal_credentials').deleteOne({ _id: deal._id }, { session })
      const seller =
        action === 'refund'
          ? await db
              .collection('users')
              .findOne(
                { _id: deal.seller },
                { session, projection: { blocked: 1 } },
              )
          : null
      const listingStatus =
        action === 'release'
          ? 'sold'
          : seller && !seller.blocked
            ? 'live'
            : 'hidden'
      await listings.updateOne(
        { _id: deal.listing, status: 'reserved' },
        { $set: { status: listingStatus } },
        { session },
      )
    }
    for (const user of [deal.buyer, deal.seller])
      await notify(
        db,
        user,
        'Deal ' + status,
        deal.title,
        '/app/deals/' + deal._id,
        session,
      )
    if (action === 'release' && deal.platform === 'youtube') {
      for (const user of [deal.buyer, deal.seller])
        await db.collection('notifications').insertOne({
          user, title: 'Escrow Receipt', body: 'Your YouTube escrow deal is complete.',
          href: '/app/deals/' + deal._id, createdAt: date(), read: false, escrowReceipt: true, emailPending: true,
        }, { session })
    }
    await db.collection('audit').insertOne(
      {
        actor,
        action: 'deal.' + action,
        target: deal._id,
        createdAt: date(),
      },
      { session },
    )
    return { ...deal, status, timeline: [...deal.timeline, entry] }
  })
}
export async function finishPayout(
  db,
  client,
  payoutId,
  status,
  reference,
  actor,
) {
  return transact(client, async (session) => {
    const payouts = db.collection('payouts')
    const payout = await required(
      payouts,
      { _id: payoutId, status: 'pending' },
      'Payout is already processed or unavailable.',
      { session },
    )
    if (status === 'paid' && !demo) {
      const seller = await required(
        db.collection('users'),
        { _id: payout.user },
        undefined,
        { session },
      )
      if (seller.kyc !== 'verified' || seller.blocked)
        throw bad('Seller identity verification is required.', 409)
    }
    if (status === 'rejected')
      await ledger(
        db,
        payout.user,
        { earnings: payout.amount },
        'withdrawal_reversal',
        payout._id,
        session,
      )
    await payouts.updateOne(
      { _id: payout._id },
      {
        $set: {
          status,
          settlement: reference,
          reviewedBy: actor,
          reviewedAt: date(),
        },
      },
      { session },
    )
    await notify(
      db,
      payout.user,
      'Withdrawal ' + status,
      'Check your wallet history.',
      '/app/wallet',
      session,
    )
    await db.collection('audit').insertOne(
      {
        actor,
        action: 'withdrawal.' + status,
        target: payout._id,
        createdAt: date(),
      },
      { session },
    )
    return { ok: true }
  })
}
export async function reconcilePayment(db, client, payment) {
  if (payment.status === 'paid') return { status: 'paid' }
  if (payment.method === 'changenow') {
    if (payment.status !== 'pending') return { status: payment.status }
    const result = await getChangeNowStatus(payment)
    const outcome = interpretChangeNowStatus(payment, result)
    const fields = {
      ...outcome.details,
      ...(outcome.status === 'review'
        ? {
            reviewNote:
              'ChangeNOW payment details did not match the quoted order. This deposit needs admin review.',
          }
        : {}),
    }
    if (outcome.status === 'pending') {
      await db.collection('payments').updateOne(
        { _id: payment._id, method: 'changenow', status: 'pending' },
        { $set: fields },
      )
      return { status: 'pending' }
    }
    if (outcome.status === 'review') {
      await transact(client, async (session) => {
        const changed = await db.collection('payments').updateOne(
          { _id: payment._id, method: 'changenow', status: 'pending' },
          { $set: { ...fields, status: 'review' } },
          { session },
        )
        if (changed.modifiedCount)
          await notify(
            db,
            payment.user,
            'Deposit needs review',
            fields.reviewNote,
            '/app/wallet',
            session,
          )
      })
      return { status: 'review' }
    }
    if (outcome.status === 'rejected') {
      await transact(client, async (session) => {
        const changed = await db.collection('payments').updateOne(
          { _id: payment._id, method: 'changenow', status: 'pending' },
          {
            $set: {
              ...fields,
              status: 'rejected',
              reviewNote: 'ChangeNOW reports this exchange as failed or refunded.',
            },
          },
          { session },
        )
        if (changed.modifiedCount)
          await notify(
            db,
            payment.user,
            'Deposit not completed',
            'ChangeNOW reports this exchange as failed or refunded. Contact support if you believe funds were sent.',
            '/app/wallet',
            session,
          )
      })
      return { status: 'rejected' }
    }
    await transact(client, async (session) => {
      const changed = await db.collection('payments').updateOne(
        { _id: payment._id, method: 'changenow', status: 'pending' },
        { $set: { ...fields, status: 'paid', paidAt: date() } },
        { session },
      )
      if (!changed.modifiedCount) return
      await ledger(
        db,
        payment.user,
        { crypto: payment.amount },
        'deposit',
        payment._id,
        session,
      )
      await notify(
        db,
        payment.user,
        'Deposit confirmed',
        'Your ChangeNOW deposit has been verified and added to your wallet.',
        '/app/wallet',
        session,
      )
    })
    return { status: 'paid' }
  }
  if (payment.status !== 'pending') throw bad('Payment was not started.', 409)
  if (isManualCryptoMethod(payment.method))
    throw bad('This deposit is awaiting manual admin review.', 409)
  if (payment.method === 'heleket') return { status: 'pending' }
  if (
    (payment.method === 'demo' && !demo) ||
    (payment.method === 'binance' && !binanceReady()) ||
    (payment.method === 'card' && !cardReady())
  ) {
    throw bad('Payment verification is currently unavailable.', 503)
  }
  const confirmed =
    payment.method === 'demo' ? demo : await checkCheckout(payment)
  if (!confirmed) return { status: 'pending' }
  await transact(client, async (session) => {
    const changed = await db
      .collection('payments')
      .updateOne(
        { _id: payment._id, status: 'pending' },
        { $set: { status: 'paid', paidAt: date() } },
        { session },
      )
    if (!changed.modifiedCount) return
    const bucket = payment.method === 'card' ? 'credits' : 'crypto'
    await ledger(
      db,
      payment.user,
      { [bucket]: payment.amount },
      'deposit',
      payment._id,
      session,
    )
    await notify(db, payment.user, 'Deposit confirmed', 'Your deposit has been credited.', '/app/wallet', session)
  })
  return { status: 'paid' }
}
export async function reviewChangeNowDeposit(
  db,
  client,
  paymentId,
  action,
  note,
  actor,
  creditAmount,
) {
  if (!['approve', 'reject'].includes(action))
    throw bad('Choose an admin review action.')
  if (
    action === 'approve' &&
    (!Number.isSafeInteger(creditAmount) || creditAmount < 1)
  )
    throw bad('Enter the wallet credit amount to approve.')
  await transact(client, async (session) => {
    const payments = db.collection('payments')
    const filter = {
      _id: paymentId,
      method: 'changenow',
      status: 'review',
    }
    const payment = await payments.findOne(filter, { session })
    if (!payment) throw bad('This deposit is no longer awaiting review.', 409)
    if (action === 'approve' && creditAmount > payment.amount)
      throw bad('Approved wallet credit cannot exceed the requested amount.')
    const status = action === 'approve' ? 'paid' : 'rejected'
    const changed = await payments.updateOne(
      filter,
      {
        $set: {
          status,
          reviewNote: note,
          reviewedAt: date(),
          reviewedBy: actor,
          ...(status === 'paid'
            ? { paidAt: date(), creditedAmount: creditAmount }
            : {}),
        },
      },
      { session },
    )
    if (!changed.modifiedCount)
      throw bad('This deposit is no longer awaiting review.', 409)
    if (status === 'paid')
      await ledger(
        db,
        payment.user,
        { crypto: creditAmount },
        'deposit',
        paymentId,
        session,
      )
    await notify(
      db,
      payment.user,
      status === 'paid' ? 'Deposit approved' : 'Deposit rejected',
      status === 'paid'
        ? `Your ChangeNOW deposit has been approved for $${(creditAmount / 100).toFixed(2)}.`
        : `Your ChangeNOW deposit was rejected: ${note}`,
      '/app/wallet',
      session,
    )
    await db.collection('audit').insertOne(
      {
        actor,
        action: 'payment.' + status,
        target: paymentId,
        createdAt: date(),
      },
      { session },
    )
  })
  return { status: action === 'approve' ? 'paid' : 'rejected' }
}
export async function creditHeleketPayment(db, client, payment) {
  if (payment.status === 'paid') return
  if (
    payment.method !== 'heleket' ||
    !['draft', 'pending'].includes(payment.status)
  )
    throw bad('This payment is no longer awaiting confirmation.', 409)
  await transact(client, async (session) => {
    const changed = await db.collection('payments').updateOne(
      {
        _id: payment._id,
        method: 'heleket',
        status: { $in: ['draft', 'pending'] },
      },
      { $set: { status: 'paid', paidAt: date() } },
      { session },
    )
    if (!changed.modifiedCount) return
    await ledger(
      db,
      payment.user,
      { crypto: payment.amount },
      'deposit',
      payment._id,
      session,
    )
    await notify(db, payment.user, 'Deposit confirmed', 'Your deposit has been credited.', '/app/wallet', session)
  })
}
export async function reviewManualDeposit(
  db,
  client,
  paymentId,
  action,
  note,
  actor,
) {
  const status = action === 'approve' ? 'paid' : 'rejected'
  await transact(client, async (session) => {
    const payments = db.collection('payments')
    const filter = {
      _id: paymentId,
      method: { $in: manualCryptoMethods },
      status: 'pending',
    }
    const payment = await payments.findOne(filter, { session })
    if (!payment) throw bad('This deposit is no longer awaiting review.', 409)
    const changed = await payments.updateOne(
      filter,
      {
        $set: {
          status,
          reviewNote: action === 'reject' ? note : '',
          reviewedAt: date(),
          reviewedBy: actor,
          ...(status === 'paid' ? { paidAt: date() } : {}),
        },
      },
      { session },
    )
    if (!changed.modifiedCount)
      throw bad('This deposit is no longer awaiting review.', 409)
    if (status === 'paid')
      await ledger(
        db,
        payment.user,
        { crypto: payment.amount },
        'deposit',
        paymentId,
        session,
      )
    await notify(
      db,
      payment.user,
      status === 'paid' ? 'Deposit approved' : 'Deposit rejected',
      status === 'paid'
        ? `Your ${manualCryptoLabel(payment.method)} deposit has been approved and added to your wallet.`
        : `Your ${manualCryptoLabel(payment.method)} deposit was rejected: ${note}`,
      '/app/wallet',
      session,
    )
    await db
      .collection('audit')
      .insertOne(
        { actor, action: 'payment.' + status, target: paymentId, createdAt: date() },
        { session },
      )
  })
  return { status }
}
export function dealsRoutes(db, client, settings, getThread) {
  const router = Router()
  const deals = db.collection('deals')
  const listings = db.collection('listings')
  const payments = db.collection('payments')
  const payouts = db.collection('payouts')
  const users = db.collection('users')
  router.use(['/deals', '/wallet', '/invoices'], signedIn)
  router.get('/deals', async (req, res) => {
    const rows = await deals
      .find(scope(req.user._id))
      .sort({ createdAt: -1 })
      .limit(100)
      .toArray()
    res.json(rows.map((row) => dealForParticipant(row, req.user._id)))
  })
  router.get('/deals/:id', async (req, res) => {
    const deal = await required(deals, {
      _id: rowId(req),
      ...scope(req.user._id),
    })
    res.json(dealForParticipant(deal, req.user._id))
  })
  router.post('/deals/:id/account-details', async (req, res) => {
    const input = json(z.object({ username: text(254), password: z.string().min(1).max(512), recovery: z.string().max(4000) }), req.body)
    const dealId = rowId(req)
    const encrypted = encryptCredentials(input, dealId)
    await transact(client, async (session) => {
      const deal = await required(deals, { _id: dealId, seller: req.user._id, status: 'funded', sellerAcceptedAt: { $exists: true }, platform: { $in: ['tiktok', 'instagram'] } }, 'Accept the deal before submitting account details.', { session })
      const updated = await deals.updateOne({ _id: deal._id, status: 'funded', accountDetailsSubmittedAt: { $exists: false } }, { $set: { accountDetailsSubmittedAt: date() } }, { session })
      if (!updated.modifiedCount) throw bad('Account details have already been submitted.', 409)
      await db.collection('deal_credentials').insertOne({ _id: deal._id, ...encrypted, createdAt: date() }, { session })
    })
    res.status(201).json({ ok: true })
  })
  router.post('/deals', async (req, res) => {
    const input = json(dealStartInput, req.body)
    const config = await settings()
    const dealId = new ObjectId()
    const transactionId = await nextTransactionId(db)
    const deal = await transact(client, async (session) => {
      const listing = await required(
        listings,
        {
          _id: id(input.listing),
          status: 'live',
          platform: { $in: config.enabledPlatforms },
        },
        'This listing is no longer available.',
        { session },
      )
      if (listing.demoOnly)
        throw bad(
          'This is an example listing. Publish your own listing to test deals.',
        )
      if (['youtube', 'tiktok', 'instagram'].includes(listing.platform) && !input.accessEmail)
        throw bad(listing.platform === 'youtube' ? 'A YouTube access email is required.' : 'A recovery email for handover is required.', 400)
      if (same(listing.owner, req.user._id))
        throw bad('You cannot buy your own listing.')
      if (listing.price !== input.expectedPrice)
        throw bad('Price changed. Reload the listing before continuing.', 409)
      if (listing.platform === 'facebook') {
        if (!input.facebookProfileLink)
          throw bad('A Facebook profile link is required.', 400)
        let host = ''
        try {
          host = new URL(input.facebookProfileLink).hostname
        } catch {
          throw bad('Enter a valid Facebook profile link.', 400)
        }
        if (
          host !== 'facebook.com' &&
          host !== 'www.facebook.com' &&
          host !== 'fb.com' &&
          host !== 'www.fb.com'
        )
          throw bad('Enter a valid Facebook profile link.', 400)
      }
      const seller = await required(
        users,
        { _id: listing.owner, blocked: { $ne: true } },
        undefined,
        { session },
      )
      if (!sellerModes(seller).includes(input.mode))
        throw bad('The seller does not accept this deal type.', 409)
      if (!demo && seller.kyc !== 'verified')
        throw bad(
          'The seller must verify their identity before accepting paid deals.',
          409,
        )
      const tier = hasPremium(req.user)
        ? 'premium'
        : req.user.kyc === 'verified'
          ? 'verified'
          : 'standard'
      const charge = fee(listing.price, config.fees, tier)
      const wallet = await balance(db, req.user._id, session)
      const funded = fundDeal(
        wallet,
        charge,
        input.mode === 'fastest' && listing.platform === 'youtube'
          ? listing.price
          : 0,
      )
      const createdAt = date()
      const row = {
        _id: dealId,
        transactionId,
        listing: listing._id,
        buyer: req.user._id,
        seller: listing.owner,
        title: listing.title,
        platform: listing.platform,
        price: listing.price,
        fee: charge,
        mode: input.mode,
        ...(listing.platform !== 'facebook' ? { accessEmail: input.accessEmail } : {}),
        ...(input.facebookProfileLink
          ? { facebookProfileLink: input.facebookProfileLink }
          : {}),
        termsAcceptedAt: createdAt,
        funded,
        holdDays: config.holdDays,
        escrowWorkflow: 2,
        status: 'funded',
        createdAt,
        updatedAt: createdAt,
        timeline: [{ status: 'funded', at: createdAt, actor: req.user._id }],
      }
      await ledger(
        db,
        req.user._id,
        { credits: -funded.credits, crypto: -funded.crypto },
        'deal_funding',
        dealId,
        session,
      )
      await deals.insertOne(row, { session })
      if (getThread)
        await getThread(
          'deal',
          row._id,
          [row.buyer, row.seller],
          row.title,
          session,
        )
      await listings.updateOne(
        { _id: listing._id },
        { $set: { status: 'reserved' } },
        { session },
      )
      await notify(
        db,
        seller._id,
        'New purchase deal',
        listing.title,
        '/app/deals/' + dealId,
        session,
      )
      await notify(db, req.user._id, 'Deal funded', listing.title, '/app/deals/' + dealId, session)
      return row
    })
    res.status(201).json(deal)
  })
  router.get('/deals/:id/review', async (req, res) => {
    const deal = await required(deals, { _id: rowId(req), buyer: req.user._id })
    const review = await db
      .collection('reviews')
      .findOne({ deal: deal._id, buyer: req.user._id })
    res.json(review)
  })
  router.post('/deals/:id/review', async (req, res) => {
    const deal = await required(deals, {
      _id: rowId(req),
      buyer: req.user._id,
      status: 'complete',
    })
    const { rating, comment } = json(
      z.object({
        rating: z.number().int().min(1).max(5),
        comment: text(650, 3),
      }),
      req.body,
    )
    requireClean(comment)
    const reviews = db.collection('reviews')
    const row = await reviews.findOneAndUpdate(
      { deal: deal._id, buyer: req.user._id },
      {
        $setOnInsert: {
          deal: deal._id,
          buyer: deal.buyer,
          seller: deal.seller,
          listing: deal.title,
          rating,
          comment,
          createdAt: date(),
        },
      },
      { upsert: true, returnDocument: 'after' },
    )
    res.json(row)
  })
  router.post('/deals/:id/thread', async (req, res) => {
    const deal = await required(deals, {
      _id: rowId(req),
      ...scope(req.user._id),
    })
    res.json(
      await getThread('deal', deal._id, [deal.buyer, deal.seller], deal.title),
    )
  })
  router.post('/deals/:id/action', async (req, res) => {
    const input = json(
      z.object({
        action: z.enum(['accept', 'decline', 'sent', 'confirm', 'payment_sent', 'payment_received', 'dispute']),
        note: text(900, 0).optional(),
      }),
      req.body,
    )
    const dealId = rowId(req),
      user = req.user._id
    const row = await transact(client, async (session) => {
      const deal = await required(
        deals,
        { _id: dealId, ...scope(user) },
        undefined,
        { session },
      )
      const status = {
        accept: 'funded',
        decline: 'refunded',
        payment_sent: 'payment_sent',
        payment_received: 'payment_received',
        sent: 'transferring',
        confirm: 'confirmed',
        dispute: 'disputed',
      }[input.action]
      let extra = {}
      if (['accept', 'decline'].includes(input.action)) {
        if (deal.status !== 'funded' || !same(user, deal.seller) || deal.sellerAcceptedAt)
          throw bad('Only the seller can accept or decline a pending deal.', 409)
        if (input.action === 'accept') extra = { sellerAcceptedAt: date() }
        else {
          if (deal.funded.credits || deal.funded.crypto)
            await ledger(db, deal.buyer, deal.funded, 'deal_refund', deal._id, session)
          await db.collection('deal_credentials').deleteOne({ _id: deal._id }, { session })
          const seller = await users.findOne({ _id: deal.seller }, { session, projection: { blocked: 1 } })
          await listings.updateOne(
            { _id: deal.listing, status: 'reserved' },
            { $set: { status: seller && !seller.blocked ? 'live' : 'hidden' } },
            { session },
          )
        }
      }
      if (input.action === 'payment_sent') {
        if (deal.platform === 'youtube' || deal.status !== 'account_secured' || !same(user, deal.buyer))
          throw bad('Only the buyer can mark direct payment sent after the account is secured.', 409)
      }
      if (input.action === 'payment_received') {
        if (deal.platform === 'youtube' || deal.status !== 'payment_sent' || !same(user, deal.seller))
          throw bad('Only the seller can confirm receipt after the buyer marks payment sent.', 409)
      }
      if (input.action === 'sent') {
        if (deal.escrowWorkflow || deal.status !== 'funded' || !same(user, deal.seller) || !deal.sellerAcceptedAt)
          throw bad('This legacy transfer action is unavailable.', 409)
        extra = { releaseAt: new Date(Date.now() + days(deal.platform === 'youtube' ? deal.holdDays : 0)) }
      }
      if (input.action === 'confirm') {
        if (deal.escrowWorkflow || deal.status !== 'transferring' || !same(user, deal.buyer) || new Date(deal.releaseAt) > date())
          throw bad('This legacy confirmation is unavailable.', 409)
      }
      if (input.action === 'dispute') {
        if (!['funded', 'transferring', 'confirmed', 'account_secured', 'payment_sent', 'payment_received', 'seven_day_hold'].includes(deal.status))
          throw bad('This deal cannot be disputed.', 409)
        reviewReason.parse(input.note)
        extra = { previousStatus: deal.status }
      }
      const next = await deals.findOneAndUpdate(
        { _id: dealId },
        {
          $set: { status, ...extra, updatedAt: date() },
          $push: {
            timeline: {
              status: input.action === 'accept' ? 'accepted' : status,
              at: date(),
              actor: user,
              note: input.note || '',
            },
          },
        },
        { session, returnDocument: 'after' },
      )
      await notify(
        db,
        same(user, deal.buyer) ? deal.seller : deal.buyer,
        input.action === 'accept' ? 'Deal accepted' : input.action === 'decline' ? 'Deal declined and refunded' : 'Deal ' + status,
        deal.title,
        '/app/deals/' + dealId,
        session,
      )
      return next
    })
    res.json(dealForParticipant(row, req.user._id))
  })
  router.get('/wallet', async (req, res) => {
    const user = req.user._id
    const [wallet, history, topups, withdrawals, config, totals] =
      await Promise.all([
        balance(db, user),
        db
          .collection('ledger')
          .find({ user })
          .sort({ createdAt: -1 })
          .limit(100)
          .toArray(),
        payments.find({ user }).sort({ createdAt: -1 }).limit(30).toArray(),
        payouts.find({ user }).sort({ createdAt: -1 }).limit(30).toArray(),
        settings(),
        db
          .collection('ledger')
          .aggregate([
            {
              $match: {
                user,
                kind: {
                  $in: [
                    'deposit',
                    'deal_funding',
                    'pin',
                    'premium',
                    'reseller',
                    'deal_refund',
                  ],
                },
              },
            },
            {
              $group: {
                _id: null,
                deposits: {
                  $sum: {
                    $cond: [
                      { $eq: ['$kind', 'deposit'] },
                      {
                        $add: [
                          { $ifNull: ['$changes.credits', 0] },
                          { $ifNull: ['$changes.crypto', 0] },
                        ],
                      },
                      0,
                    ],
                  },
                },
                spending: {
                  $sum: {
                    $cond: [
                      { $ne: ['$kind', 'deposit'] },
                      {
                        $multiply: [
                          -1,
                          {
                            $add: [
                              { $ifNull: ['$changes.credits', 0] },
                              { $ifNull: ['$changes.crypto', 0] },
                            ],
                          },
                        ],
                      },
                      0,
                    ],
                  },
                },
              },
            },
          ])
          .next(),
      ])
    res.json({
      balances: {
        credits: wallet.credits,
        crypto: wallet.crypto,
        earnings: wallet.earnings,
      },
      history,
      topups,
      withdrawals,
      totals: {
        deposits: totals?.deposits || 0,
        spending: totals?.spending || 0,
      },
      methods: paymentAvailability(config),
    })
  })
  router.post('/wallet/topups', async (req, res) => {
    const input = json(
      z.object({
        method: z.enum([
          'usdt_bep20',
          'usdt_trc20',
          'bitcoin_btc',
          'changenow',
          'heleket',
          'card',
          'demo',
        ]),
        amount: money,
        network: z.enum(['TRC20', 'ERC20', 'BTC']).optional(),
        proof: z.string().regex(/^[a-f\d]{24}$/i).optional(),
      }),
      req.body,
    )
    const available = paymentAvailability(await settings())
    if (!available[input.method])
      throw bad('This payment method is currently unavailable.', 503)
    if (input.method === 'changenow' && !input.network)
      throw bad('Choose a ChangeNOW deposit network.')
    if (input.method !== 'changenow' && input.network)
      throw bad('A deposit network is only used for ChangeNOW payments.')
    if (
      input.method === 'changenow' &&
      input.amount < 100
    )
      throw bad('The minimum ChangeNOW wallet credit is $1.00.')
    if (
      input.method !== 'heleket' &&
      input.method !== 'changenow' &&
      input.amount < 200
    )
      throw bad('The minimum deposit for this payment method is $2.00.')
    if (isManualCryptoMethod(input.method) && !input.proof)
      throw bad('Upload a screenshot of your crypto payment.')
    if (!isManualCryptoMethod(input.method) && input.proof)
      throw bad('Payment proof is only required for crypto deposits.')
    const payment = {
      _id: new ObjectId(),
      user: req.user._id,
      method: input.method,
      amount: input.amount,
      createdAt: date(),
    }
    if (isManualCryptoMethod(input.method)) {
      payment.proof = id(input.proof)
      payment.network = {
        usdt_bep20: 'BEP20',
        usdt_trc20: 'TRC20',
        bitcoin_btc: 'Bitcoin',
      }[input.method]
      payment.asset = input.method === 'bitcoin_btc' ? 'BTC' : 'USDT'
      payment.status = 'pending'
      await transact(client, async (session) => {
        const media = db.collection('media')
        const receipt = await media.findOne(
          {
            _id: payment.proof,
            owner: req.user._id,
            purpose: 'deposit-upload',
            expiresAt: { $gt: date() },
          },
          { session },
        )
        if (!receipt) throw bad('Payment screenshot is expired or unavailable.', 409)
        const claimed = await media.updateOne(
          {
            _id: payment.proof,
            owner: req.user._id,
            purpose: 'deposit-upload',
          },
          {
            $set: { purpose: 'deposit-proof', payment: payment._id },
            $unset: { expiresAt: '' },
          },
          { session },
        )
        if (!claimed.modifiedCount)
          throw bad('Payment screenshot has already been submitted.', 409)
        await payments.insertOne(payment, { session })
      })
      res.status(201).json(payment)
      return
    }
    payment.status = 'draft'
    if (input.method === 'changenow') payment.network = input.network
    await payments.insertOne(payment)
    let checkout
    try {
      checkout =
        input.method === 'demo' ? {} : await createCheckout(payment)
    } catch (error) {
      if (input.method === 'changenow')
        await payments.updateOne(
          { _id: payment._id, status: 'draft' },
          {
            $set: {
              status: 'rejected',
              reviewNote:
                'ChangeNOW could not create payment instructions. No wallet credit was issued.',
            },
          },
        )
      throw error
    }
    await payments.updateOne(
      { _id: payment._id, status: 'draft' },
      { $set: { ...checkout, status: 'pending' } },
    )
    const savedPayment = await payments.findOne({ _id: payment._id })
    res.status(201).json(savedPayment)
  })
  router.post('/integrations/heleket', async (req, res) => {
    if (!heleketReady() || !verifyHeleketSignature(req.body))
      return res.status(401).json({ error: 'Invalid payment notification.' })
    const notification = req.body
    if (notification.status !== 'paid') return res.json({ ok: true })
    if (
      typeof notification.order_id !== 'string' ||
      !/^[a-f\d]{24}$/i.test(notification.order_id)
    )
      return res.status(400).json({ error: 'Invalid payment notification.' })
    const payment = await payments.findOne({
      _id: id(notification.order_id),
      method: 'heleket',
    })
    if (!payment)
      return res.status(404).json({ error: 'Payment order not found.' })
    const cents = (value) => {
      if (
        (typeof value !== 'string' && typeof value !== 'number') ||
        !/^\d+(?:\.\d{1,2})?$/.test(String(value))
      )
        return null
      const [whole, fraction = ''] = String(value).split('.')
      const amount = Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
      return Number.isSafeInteger(amount) ? amount : null
    }
    if (
      notification.uuid !== payment.heleketUuid ||
      notification.currency !== 'USD' ||
      cents(notification.amount) !== payment.amount
    )
      return res.status(400).json({ error: 'Payment details do not match.' })
    await creditHeleketPayment(db, client, payment)
    res.json({ ok: true })
  })
  router.get('/wallet/topups/:id', async (req, res) => {
    const payment = await required(payments, {
      _id: rowId(req),
      user: req.user._id,
    })
    res.json(payment)
  })
  router.post('/wallet/topups/:id/check', async (req, res) => {
    const payment = await required(payments, {
      _id: rowId(req),
      user: req.user._id,
    })
    res.json(await reconcilePayment(db, client, payment))
  })
  router.post('/wallet/withdrawals', async (req, res) => {
    const input = json(
      z.object({
        amount: money,
        destination: z.string().regex(/^[a-zA-Z0-9]{20,100}$/),
        network: z.enum(['BEP20', 'TRC20']),
      }),
      req.body,
    )
    const addressOk =
      input.network === 'BEP20'
        ? /^0x[a-f\d]{40}$/i.test(input.destination)
        : /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(input.destination)
    if (!addressOk)
      throw bad('The destination address does not match that network.')
    if (!demo && req.user.kyc !== 'verified')
      throw bad(
        'Complete identity verification before requesting withdrawals.',
        403,
      )
    const row = {
      _id: new ObjectId(),
      user: req.user._id,
      ...input,
      status: 'pending',
      createdAt: date(),
    }
    await transact(client, async (session) => {
      await ledger(
        db,
        req.user._id,
        { earnings: -input.amount },
        'withdrawal_requested',
        row._id,
        session,
      )
      await payouts.insertOne(row, { session })
      await notify(db, req.user._id, 'Withdrawal requested', 'Your withdrawal request is awaiting review.', '/app/wallet', session)
    })
    res.status(201).json(row)
  })
  router.post('/wallet/upgrade', async (req, res) => {
    const input = json(walletUpgradeInput, req.body)
    const config = await settings()
    await transact(client, async (session) => {
      const user = await required(users, { _id: req.user._id }, undefined, {
        session,
      })
      const target =
        input.kind === 'pin'
          ? await required(
              listings,
              { _id: id(input.listing), owner: user._id, status: 'live' },
              undefined,
              { session },
            )
          : null
      if (input.kind !== 'pin' && !demo && user.kyc !== 'verified')
        throw bad('Verify your identity first.', 403)
      const months = input.kind === 'pin' ? undefined : input.months ?? 2
      const pinDays = input.kind === 'pin' ? input.pinDays ?? 14 : undefined
      const amount =
        input.kind === 'pin'
          ? config.pinPrice * (pinDays === 30 ? 2 : 1)
          : premiumPrice(config.resellerPrice, months)
      const funded = splitFee(await balance(db, user._id, session), amount)
      await ledger(
        db,
        user._id,
        { credits: -funded.credits, crypto: -funded.crypto },
        input.kind === 'pin' ? 'pin' : 'premium',
        target?._id || user._id,
        session,
      )
      if (target)
        await listings.updateOne(
          { _id: target._id },
          {
            $set: {
              pinnedUntil: new Date(
                Math.max(Date.now(), +target.pinnedUntil || 0) + days(pinDays),
              ),
            },
          },
          { session },
        )
      else {
        const currentUntil = new Date(
          user.premiumUntil || user.resellerUntil || 0,
        ).getTime()
        const premiumUntil = addCalendarMonths(
          new Date(
            Math.max(
              Date.now(),
              Number.isFinite(currentUntil) ? currentUntil : 0,
            ),
          ),
          months,
        )
        await users.updateOne(
          { _id: user._id },
          {
            $set: {
              tier: 'premium',
              premiumUntil,
            },
          },
          { session },
        )
      }
    })
    res.json({ ok: true })
  })
  router.post('/my/listings/:id/bump', signedIn, async (req, res) => {
    const now = date()
    const eligibleAt = new Date(now.getTime() - days(7))
    const nextBumpAt = new Date(now.getTime() + days(7))
    await transact(client, async (session) => {
      const user = await required(users, { _id: req.user._id }, undefined, {
        session,
      })
      const target = await required(
        listings,
        {
          _id: id(req.params.id),
          owner: user._id,
          status: 'live',
        },
        'Listing cannot be bumped.',
        { session },
      )
      if (
        user.lastListingBumpAt &&
        +user.lastListingBumpAt > eligibleAt.getTime()
      )
        throw bad('You can bump one listing every 7 days.', 429)
      const claimed = await users.updateOne(
        {
          _id: user._id,
          $or: [
            { lastListingBumpAt: { $exists: false } },
            { lastListingBumpAt: { $lte: eligibleAt } },
          ],
        },
        { $set: { lastListingBumpAt: now } },
        { session },
      )
      if (!claimed.matchedCount)
        throw bad('You can bump one listing every 7 days.', 429)
      const bumped = await listings.updateOne(
        { _id: target._id, owner: user._id, status: 'live' },
        {
          $set: {
            bumpedAt: now,
            bumpedUntil: nextBumpAt,
          },
        },
        { session },
      )
      if (!bumped.matchedCount) throw bad('Listing cannot be bumped.', 409)
    })
    res.json({ ok: true, nextBumpAt })
  })
  router.get('/invoices', async (req, res) => {
    const rows = await deals
      .find({ buyer: req.user._id, status: 'complete' })
      .sort({ createdAt: -1 })
      .limit(100)
      .toArray()
    res.json(
      rows.map((row) => ({
        _id: row._id,
        title: row.title,
        price: row.price,
        fee: row.fee,
        date: row.updatedAt,
        mode: row.mode,
        platform: row.platform,
      })),
    )
  })
  return router
}
