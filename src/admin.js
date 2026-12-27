import { Router } from 'express'
import { decryptCredentials } from './credentials.js'
import { z } from 'zod'
import {
  bad,
  cents,
  date,
  demo,
  email,
  id,
  json,
  money,
  publicUser,
  requireClean,
  required,
  same,
  settingsSchema,
  text,
} from './core.js'
import { adminOnly, ownerOnly, signedIn } from './auth.js'
import { listingNotice, notify } from './market.js'
import {
  finishPayout,
  reconcilePayment,
  reviewChangeNowDeposit,
  reviewManualDeposit,
  resolveDeal,
  transact,
} from './deals.js'
import { isManualCryptoMethod } from './services.js'

const tables = {
  listings: {
    proof: 1,
    status: 1,
    title: 1,
    description: 1,
    category: 1,
    url: 1,
    platform: 1,
    createdAt: 1,
    owner: 1,
    verification: 1,
    featured: 1,
    price: 1,
    reviewNote: 1,
  },
  users: {
    name: 1,
    username: 1,
    email: 1,
    role: 1,
    blocked: 1,
    kyc: 1,
    verified: 1,
    tier: 1,
    country: 1,
    'identityVerification.status': 1,
    'identityVerification.submittedAt': 1,
    createdAt: 1,
  },
  deals: {
    transactionId: 1,
    title: 1,
    platform: 1,
    status: 1,
    price: 1,
    fee: 1,
    funded: 1,
    mode: 1,
    buyer: 1,
    seller: 1,
    listing: 1,
    releaseAt: 1,
    escrowWorkflow: 1,
    createdAt: 1,
    timeline: 1,
  },
  payments: {
    user: 1,
    method: 1,
    amount: 1,
    status: 1,
    createdAt: 1,
    network: 1,
    asset: 1,
    proof: 1,
    reviewNote: 1,
    reviewedAt: 1,
    reviewedBy: 1,
    changeNowId: 1,
    changeNowPayinAddress: 1,
    changeNowPayoutAddress: 1,
    changeNowPayinAmount: 1,
    changeNowExpectedToAmount: 1,
    changeNowValidUntil: 1,
    changeNowFee: 1,
    changeNowFromCurrency: 1,
    changeNowFromNetwork: 1,
    changeNowToCurrency: 1,
    changeNowToNetwork: 1,
    changeNowProviderStatus: 1,
    changeNowReceivedAmount: 1,
    changeNowReceivedToAmount: 1,
    changeNowPayinHash: 1,
    changeNowPayoutHash: 1,
    creditedAmount: 1,
  },
  payouts: {
    user: 1,
    network: 1,
    destination: 1,
    amount: 1,
    status: 1,
    settlement: 1,
    createdAt: 1,
  },
  tickets: {
    user: 1,
    subject: 1,
    message: 1,
    requestedEmail: 1,
    emailChangeDecision: 1,
    status: 1,
    response: 1,
    createdAt: 1,
    type: 1,
  },
  reports: { listing: 1, user: 1, reason: 1, status: 1, createdAt: 1 },
  audit: { actor: 1, action: 1, target: 1, createdAt: 1 },
}
function requestedEmailForTicket(ticket) {
  if (ticket.requestedEmail) return email.parse(ticket.requestedEmail)
  const matches =
    String(ticket.message || '').match(
      /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,
    ) || []
  if (matches.length !== 1)
    throw bad('This request must contain exactly one new email address.')
  return email.parse(matches[0])
}
export function adminRoutes(
  db,
  client,
  settings,
  sendDealMessage,
  sendSupportMessage,
) {
  const router = Router()
  router.use(signedIn, adminOnly)
  const listings = db.collection('listings'),
    users = db.collection('users'),
    threads = db.collection('threads'),
    messages = db.collection('messages'),
    media = db.collection('media')
  const audit = (actor, action, target, session) =>
    db
      .collection('audit')
      .insertOne({ actor, action, target, createdAt: date() }, { session })
  router.get('/account-details', ownerOnly, async (_req, res) => {
    res.set('Cache-Control', 'no-store')
    const rows = await db.collection('deals').find({ accountDetailsSubmittedAt: { $exists: true }, status: { $nin: ['complete', 'refunded'] } }, { projection: { title: 1, platform: 1, status: 1, accountDetailsSubmittedAt: 1 } }).sort({ accountDetailsSubmittedAt: -1 }).limit(100).toArray()
    res.json(rows)
  })
  router.get('/account-details/:id', ownerOnly, async (req, res) => {
    const dealId = id(req.params.id)
    const record = await required(db.collection('deal_credentials'), { _id: dealId }, 'Account details not found.')
    await audit(req.user._id, 'deal.account_details.viewed', dealId)
    res.set('Cache-Control', 'no-store')
    res.json(decryptCredentials(record, dealId))
  })
  const supportThread = (threadId) =>
    required(
      threads,
      { _id: id(threadId), kind: 'support' },
      'Support conversation not found.',
    )
  const supportPerson = (person) => ({
    ...publicUser(person),
    email: person.email,
    role: person.role,
  })
  const threadPeople = async (thread) => {
    const people = await users
      .find(
        { _id: { $in: thread.members } },
        { projection: { name: 1, username: 1, email: 1, role: 1, avatar: 1, lastSeenAt: 1 } },
      )
      .toArray()
    return thread.members
      .map((member) => people.find((person) => same(person._id, member)))
      .filter(Boolean)
      .map(supportPerson)
  }
  router.get('/messages', async (req, res) => {
    const rows = await threads
      .find({ kind: 'support' })
      .sort({ updatedAt: -1 })
      .limit(100)
      .toArray()
    const unseen = rows.length && typeof messages.aggregate === 'function'
      ? await messages.aggregate([
          { $match: { staff: { $ne: true }, $or: rows.map((row) => ({
            thread: row._id,
            sender: { $ne: row.source },
            createdAt: { $gt: row.seen?.[req.user._id] || new Date(0) },
          })) } },
          { $group: { _id: '$thread', count: { $sum: 1 } } },
        ]).toArray()
      : []
    const unread = new Map(unseen.map((row) => [String(row._id), row.count]))
    const people = await users
      .find(
        { _id: { $in: rows.flatMap((row) => row.members) } },
        { projection: { name: 1, username: 1, email: 1, role: 1, avatar: 1, lastSeenAt: 1 } },
      )
      .toArray()
    res.json(
      rows.map((row) => ({
        ...row,
        unreadCount: unread.get(String(row._id)) || 0,
        people: row.members
          .map((member) => people.find((person) => same(person._id, member)))
          .filter(Boolean)
          .map(supportPerson),
      })),
    )
  })
  router.get('/messages/:id', async (req, res) => {
    const thread = await supportThread(req.params.id)
    res.json({ ...thread, people: await threadPeople(thread) })
  })
  router.get('/messages/:id/messages', async (req, res) => {
    const thread = await supportThread(req.params.id)
    const before = req.query.before ? id(req.query.before) : null
    const rows = await messages
      .find({
        thread: thread._id,
        ...(before ? { _id: { $lt: before } } : {}),
      })
      .sort({ _id: -1 })
      .limit(50)
      .toArray()
    if (!before)
      await threads.updateOne(
        { _id: thread._id },
        { $max: { ['seen.' + req.user._id]: rows[0]?.createdAt || date() } },
      )
    const people = await threadPeople(thread)
    res.json(
      rows.reverse().map((row) => ({
        ...row,
        name:
          people.find((person) => same(person._id, row.sender))?.name ||
          (row.staff ? 'Accswap team' : 'Marketplace user'),
      })),
    )
  })
  router.post('/messages/:id/messages', async (req, res) => {
    const thread = await supportThread(req.params.id)
    const input = json(
      z.object({ body: text(1800, 0), image: z.string().optional() }),
      req.body,
    )
    if (!input.body && !input.image)
      throw bad('Write a message or attach an image.')
    if (input.image)
      await required(
        media,
        {
          _id: id(input.image),
          owner: req.user._id,
          purpose: { $nin: ['identity', 'identity-upload'] },
        },
        'The attachment is unavailable.',
      )
    res
      .status(201)
      .json(await sendSupportMessage(thread, req.user._id, input))
  })
  router.get('/overview', async (_req, res) => {
    const [
      users,
      pendingIdentity,
      listings,
      pending,
      deals,
      disputes,
      payouts,
      tickets,
      volume,
      recent,
    ] = await Promise.all([
      db.collection('users').countDocuments(),
      db.collection('users').countDocuments({
        'identityVerification.status': 'pending',
      }),
      db.collection('listings').countDocuments({ status: 'live' }),
      db.collection('listings').countDocuments({ status: 'pending' }),
      db.collection('deals').countDocuments(),
      db.collection('deals').countDocuments({ status: 'disputed' }),
      db.collection('payouts').countDocuments({ status: 'pending' }),
      db.collection('tickets').countDocuments({ status: 'open' }),
      db
        .collection('deals')
        .aggregate([
          { $match: { status: 'complete' } },
          {
            $group: {
              _id: null,
              total: { $sum: '$price' },
              fees: { $sum: '$fee' },
            },
          },
        ])
        .toArray(),
      db
        .collection('audit')
        .find({})
        .sort({ createdAt: -1 })
        .limit(8)
        .toArray(),
    ])
    res.json({
      users,
      pendingIdentity,
      listings,
      pending,
      deals,
      disputes,
      payouts,
      tickets,
      volume: volume[0]?.total || 0,
      fees: volume[0]?.fees || 0,
      recent,
    })
  })
  router.get('/records/:table', async (req, res) => {
    const { table } = req.params
    if (!Object.hasOwn(tables, table)) throw bad('Unknown admin section.', 404)
    if (
      ['payments', 'payouts', 'audit'].includes(table) &&
      req.user.role !== 'admin'
    )
      throw bad('Full admin access required.', 403)
    const filter = {}
    if (typeof req.query.status === 'string' && table === 'users')
      filter['identityVerification.status'] = req.query.status.slice(0, 40)
    else if (typeof req.query.status === 'string' && table !== 'audit')
      filter.status = req.query.status.slice(0, 40)
    if (typeof req.query.q === 'string' && req.query.q.trim()) {
      const q = req.query.q
        .trim()
        .slice(0, 90)
        .split('')
        .map((ch) => (/[a-zA-Z0-9 ]/.test(ch) ? ch : '\\' + ch))
        .join('')
      const fields = {
        users: ['name', 'username', 'email'],
        listings: ['title', 'url'],
        deals: ['title'],
        tickets: ['subject', 'requestedEmail'],
        reports: ['reason'],
        payments: ['method'],
        payouts: ['destination'],
        audit: ['action'],
      }[table]
      filter.$or = fields.map((field) => ({
        [field]: { $regex: q, $options: 'i' },
      }))
      if (table === 'deals' && /^#?\d+$/.test(req.query.q.trim())) {
        const transactionId = Number(req.query.q.trim().replace(/^#/, ''))
        if (Number.isSafeInteger(transactionId)) filter.$or.push({ transactionId })
      }
    }
    const page = Math.min(100000, Math.max(1, cents(req.query.page, 1)))
    const collection = db.collection(table)
    const [rows, total] = await Promise.all([
      collection
        .find(filter, {
          projection:
            table === 'deals' && req.user.role === 'admin'
              ? {
                  ...tables.deals,
                  accessEmail: 1,
                  facebookProfileLink: 1,
                }
              : tables[table],
        })
        .sort({ createdAt: -1, _id: 1 })
        .skip((page - 1) * 25)
        .limit(25)
        .toArray(),
      collection.countDocuments(filter),
    ])
    let items = rows
    if (table === 'deals' && rows.some((row) => !row.platform && row.listing)) {
      const listings = await db.collection('listings').find(
        { _id: { $in: rows.filter((row) => !row.platform && row.listing).map((row) => row.listing) } },
        { projection: { platform: 1 } },
      ).toArray()
      const platforms = new Map(listings.map((listing) => [String(listing._id), listing.platform]))
      items = rows.map((row) => ({ ...row, platform: row.platform || platforms.get(String(row.listing)) }))
    }
    if (table === 'deals' && req.user.role === 'admin' && items.length) {
      const accounts = await users.find(
        { _id: { $in: items.map((row) => row.buyer).filter(Boolean) } },
        { projection: { email: 1 } },
      ).toArray()
      const emails = new Map(accounts.map((account) => [String(account._id), account.email]))
      items = items.map((row) => ({
        ...row,
        buyerAccountEmail: emails.get(String(row.buyer)),
      }))
    }
    if (table === 'payments' && rows.length) {
      const accounts = await users
        .find(
          { _id: { $in: rows.map((row) => row.user) } },
          { projection: { name: 1, username: 1, email: 1 } },
        )
        .toArray()
      const byId = new Map(accounts.map((account) => [String(account._id), account]))
      items = rows.map((row) => ({
        ...row,
        account: byId.get(String(row.user)) || null,
      }))
    }
    res.json({ items, total, page, pageSize: 25 })
  })
  router.get('/users/:id/identity', ownerOnly, async (req, res) => {
    const user = await required(users, { _id: id(req.params.id) })
    if (!user.identityVerification)
      throw bad('No identity submission is available.', 404)
    await audit(req.user._id, 'user.identity.viewed', user._id)
    const current = user.identityVerification
    const submission =
      current.status === 'pending'
        ? current
        : {
            documentType: current.documentType,
            status: current.status,
            submittedAt: current.submittedAt,
            reviewedAt: current.reviewedAt,
            reviewedBy: current.reviewedBy,
            reviewNote: current.reviewNote,
            video: current.video,
          }
    res
      .set('Cache-Control', 'private, no-store')
      .json({
        submission,
        history: user.identityVerificationHistory || [],
      })
  })
  router.put('/settings', ownerOnly, async (req, res) => {
    const config = json(settingsSchema, req.body)
    for (const asset of [config.logo, config.heroImage].filter(Boolean)) {
      await required(
        db.collection('media'),
        {
          _id: id(asset),
          owner: req.user._id,
          purpose: { $nin: ['identity', 'identity-upload'] },
        },
        'Brand asset is unavailable.',
      )
    }
    await transact(client, async (session) => {
      await db
        .collection('settings')
        .updateOne({ _id: 'site' }, { $set: config }, { upsert: true, session })
      await audit(req.user._id, 'settings.updated', 'site', session)
    })
    res.json(config)
  })
  router.put('/listings/:id', async (req, res) => {
    const input = json(
      z.object({
        title: text(90, 3),
        description: text(3500, 0),
        category: text(30),
        price: money,
      }),
      req.body,
    )
    requireClean(input.title)
    requireClean(input.description)
    if (!(await settings()).categories.includes(input.category))
      throw bad('Select an available category.')
    const listingId = id(req.params.id)
    const actor = req.user._id
    const next = await transact(client, async (session) => {
      const listing = await listings.findOneAndUpdate(
        {
          _id: listingId,
          status: { $in: ['pending', 'live', 'rejected', 'hidden'] },
        },
        { $set: { ...input, updatedAt: date() } },
        { session, returnDocument: 'after' },
      )
      if (!listing)
        throw bad('This listing cannot be edited in its current state.', 409)
      await audit(actor, 'listing.edited', listingId, session)
      await notify(
        db,
        listing.owner,
        'Listing updated',
        listing.title,
        '/app/listings',
        session,
      )
      return listing
    })
    res.json(next)
  })
  router.post('/listings/:id', async (req, res) => {
    const input = json(
      z.object({
        action: z.enum(['publish', 'reject', 'hide', 'feature', 'unfeature']),
        confirmed: z.boolean().optional(),
        note: text(650, 0).optional(),
      }),
      req.body,
    )
    const actor = req.user._id
    const config = await settings()
    const published = await transact(client, async (session) => {
      const listing = await required(
        listings,
        { _id: id(req.params.id) },
        undefined,
        { session },
      )
      let update
      if (input.action === 'publish') {
        if (
          listing.status !== 'pending' ||
          !config.enabledPlatforms.includes(listing.platform)
        )
          throw bad(
            'Only pending listings on enabled platforms can be published.',
            409,
          )
        if (!input.confirmed)
          throw bad(
            'Confirm ownership proof and transfer eligibility before publishing.',
          )
        const seller = await required(
          users,
          { _id: listing.owner, blocked: { $ne: true } },
          undefined,
          { session },
        )
        update = {
          status: 'live',
          verifiedAt: date(),
          verifiedSeller: seller.kyc === 'verified',
          reviewNote: '',
          publishedAt: date(),
        }
      } else if (['reject', 'hide'].includes(input.action)) {
        const expected = input.action === 'reject' ? 'pending' : 'live'
        if (listing.status !== expected)
          throw bad('That action is unavailable for this status.', 409)
        if (!input.note?.trim()) throw bad('Add a reason for the seller.')
        update = {
          status: input.action === 'reject' ? 'rejected' : 'hidden',
          reviewNote: input.note,
        }
      } else {
        if (listing.status !== 'live')
          throw bad('Only live listings can be featured.')
        update = { featured: input.action === 'feature' }
      }
      const next = await listings.findOneAndUpdate(
        { _id: listing._id },
        { $set: { ...update, updatedAt: date() } },
        { session, returnDocument: 'after' },
      )
      if (update.status && listing.notifyListingUpdates !== false)
        await notify(
          db,
          listing.owner,
          'Listing ' + update.status,
          input.note || listing.title,
          '/app/listings',
          session,
        )
      await audit(actor, 'listing.' + input.action, listing._id, session)
      return next
    })
    if (input.action === 'publish')
      await listingNotice(db, published).catch((error) =>
        console.error('Listing alert delivery failed:', error.name),
      )
    res.json(published)
  })
  router.post('/users/:id', ownerOnly, async (req, res) => {
    const input = json(
      z.object({
        action: z.enum([
          'block',
          'unblock',
          'moderator',
          'user',
          'verify_demo',
          'approve_kyc',
          'reject_kyc',
        ]),
        note: text(650, 0).optional(),
      }),
      req.body,
    )
    const user = await required(users, { _id: id(req.params.id) })
    if (['approve_kyc', 'reject_kyc'].includes(input.action)) {
      if (req.user.role !== 'admin')
        throw bad('Full admin access required.', 403)
      if (user.identityVerification?.status !== 'pending')
        throw bad('This identity submission is not awaiting review.', 409)
      if (input.action === 'reject_kyc' && !input.note?.trim())
        throw bad('Add a reason for rejecting the identity submission.')
    }
    if (same(user._id, req.user._id) || user.role === 'admin')
      throw bad('Admin accounts cannot be changed here.', 403)
    if (input.action === 'verify_demo' && !demo)
      throw bad('Demo verification is unavailable.', 403)
    if (
      input.action === 'verify_demo' &&
      user.identityVerification?.status === 'pending'
    )
      throw bad('Review the submitted identity documents instead.', 409)
    const changes = {
      block: { blocked: true },
      unblock: { blocked: false },
      moderator: { role: 'moderator' },
      user: { role: 'user' },
      verify_demo: { kyc: 'verified' },
      approve_kyc: {
        kyc: 'verified',
        identityVerification: {
          documentType: user.identityVerification.documentType,
          status: 'verified',
          submittedAt: user.identityVerification.submittedAt,
          reviewedAt: date(),
          reviewedBy: req.user._id,
          reviewNote: '',
          video: user.identityVerification.video,
        },
      },
      reject_kyc: {
        kyc: 'retry',
        identityVerification: {
          documentType: user.identityVerification.documentType,
          status: 'rejected',
          submittedAt: user.identityVerification.submittedAt,
          reviewedAt: date(),
          reviewedBy: req.user._id,
          reviewNote: input.note.trim(),
          video: user.identityVerification.video,
        },
      },
    }[input.action]
    await transact(client, async (session) => {
      const filter = { _id: user._id, role: { $ne: 'admin' } }
      if (['approve_kyc', 'reject_kyc'].includes(input.action)) {
        filter['identityVerification.status'] = 'pending'
        filter['identityVerification.front'] = user.identityVerification.front
        filter['identityVerification.back'] = user.identityVerification.back
      }
      const updated = await users.updateOne(
        filter,
        { $set: changes },
        { session },
      )
      if (
        ['approve_kyc', 'reject_kyc'].includes(input.action) &&
        !updated.modifiedCount
      )
        throw bad('This identity submission has changed. Reload and retry.', 409)
      if (['approve_kyc', 'reject_kyc'].includes(input.action)) {
        await db.collection('media').deleteMany(
          {
            _id: {
              $in: [
                user.identityVerification.front,
                user.identityVerification.back,
              ],
            },
            owner: user._id,
            purpose: 'identity',
          },
          { session },
        )
        if (input.action === 'approve_kyc')
          await listings.updateMany(
            { owner: user._id },
            { $set: { verifiedSeller: true } },
            { session },
          )
        await notify(
          db,
          user._id,
          input.action === 'approve_kyc'
            ? 'Identity verification approved'
            : 'Identity verification needs another submission',
          input.action === 'approve_kyc'
            ? 'Your identity check is complete.'
            : input.note.trim(),
          '/app/kyc',
          session,
        )
      }
      if (input.action === 'verify_demo')
        await listings.updateMany(
          { owner: user._id },
          { $set: { verifiedSeller: true } },
          { session },
        )
      if (input.action === 'block') {
        await db
          .collection('sessions')
          .deleteMany({ user: user._id }, { session })
        await listings.updateMany(
          { owner: user._id, status: 'live' },
          {
            $set: { status: 'hidden', reviewNote: 'Seller account suspended.' },
          },
          { session },
        )
      }
      await audit(req.user._id, 'user.' + input.action, user._id, session)
    })
    res.json({ ok: true })
  })
  router.post('/deals/:id', ownerOnly, async (req, res) => {
    const input = json(
      z.object({
        action: z.enum(['release', 'refund', 'resume', 'secure', 'start_hold']),
        note: text(900, 5),
      }),
      req.body,
    )
    const deal = await resolveDeal(
      db,
      client,
      id(req.params.id),
      input.action,
      req.user._id,
      input.note,
    )
    res.json(deal)
  })
  router.get('/deals/:id/messages', async (req, res) => {
    const deal = await required(db.collection('deals'), {
      _id: id(req.params.id),
    })
    const thread = await db
      .collection('threads')
      .findOne({ kind: 'deal', source: deal._id })
    if (!thread) return res.json([])
    const rows = await db
      .collection('messages')
      .find({ thread: thread._id })
      .sort({ _id: -1 })
      .limit(100)
      .toArray()
    const people = await users
      .find({ _id: { $in: thread.members } }, { projection: { name: 1 } })
      .toArray()
    await audit(req.user._id, 'deal.messages.viewed', deal._id)
    res.json(
      rows.reverse().map((row) => ({
        ...row,
        name:
          people.find((person) => same(person._id, row.sender))?.name ||
          (row.staff ? 'Accswap team' : 'Marketplace user'),
      })),
    )
  })
  router.post('/deals/:id/messages', async (req, res) => {
    const deal = await required(db.collection('deals'), {
      _id: id(req.params.id),
    })
    const { body } = json(z.object({ body: text(1800, 1) }), req.body)
    res.status(201).json(await sendDealMessage(deal, req.user._id, body))
  })
  router.post('/payments/:id', ownerOnly, async (req, res) => {
    const payments = db.collection('payments')
    const paymentId = id(req.params.id)
    const payment = await required(payments, { _id: paymentId })
    if (payment.method === 'changenow' && payment.status === 'review') {
      const input = json(
        z.object({
          action: z.enum(['approve', 'reject']),
          note: z.string().trim().max(650).default(''),
          amount: z.number().int().min(1).optional(),
        }),
        req.body,
      )
      if (input.note.length < 5)
        throw bad('Add a review note before resolving this deposit.')
      requireClean(input.note)
      res.json(
        await reviewChangeNowDeposit(
          db,
          client,
          paymentId,
          input.action,
          input.note,
          req.user._id,
          input.amount,
        ),
      )
      return
    }
    if (isManualCryptoMethod(payment.method)) {
      const input = json(
        z.object({
          action: z.enum(['approve', 'reject']),
          note: z.string().trim().max(650).optional().default(''),
        }),
        req.body,
      )
      if (input.action === 'reject' && input.note.length < 5)
        throw bad('Add a reason before rejecting this deposit.')
      requireClean(input.note)
      res.json(
        await reviewManualDeposit(
          db,
          client,
          paymentId,
          input.action,
          input.note,
          req.user._id,
        ),
      )
      return
    }
    const result = await reconcilePayment(db, client, payment)
    await audit(req.user._id, 'payment.checked', payment._id)
    res.json(result)
  })
  router.post('/payouts/:id', ownerOnly, async (req, res) => {
    const input = json(
      z.object({
        status: z.enum(['paid', 'rejected']),
        reference: text(240, 5),
      }),
      req.body,
    )
    const payoutId = id(req.params.id)
    await finishPayout(
      db,
      client,
      payoutId,
      input.status,
      input.reference,
      req.user._id,
    )
    res.json({ ok: true })
  })
  router.post('/tickets/:id', async (req, res) => {
    const input = json(
      z.union([
        z.object({
          action: z.enum(['approve_email_change', 'reject_email_change']),
          response: text(2000, 3),
        }),
        z.object({
          status: z.enum(['open', 'resolved']),
          response: text(2000, 3),
        }),
      ]),
      req.body,
    )
    const ticketId = id(req.params.id)
    if (input.action) {
      try {
        await transact(client, async (session) => {
          const tickets = db.collection('tickets')
          const ticket = await required(
            tickets,
            { _id: ticketId },
            'This email change request is already processed or unavailable.',
            { session },
          )
          if (
            ticket.type !== 'email_change' ||
            !['open', 'resolved'].includes(ticket.status) ||
            ticket.emailChangeDecision
          )
            throw bad(
              'This email change request is already processed or unavailable.',
              409,
            )
          let status = 'rejected'
          let requestedEmail
          if (input.action === 'approve_email_change') {
            const user = await required(
              users,
              { _id: ticket.user },
              'The account for this request no longer exists.',
              { session },
            )
            requestedEmail = requestedEmailForTicket(ticket)
            if (requestedEmail === user.email)
              throw bad('That email address is already on this account.', 409)
            const existing = await users.findOne(
              { email: requestedEmail, _id: { $ne: user._id } },
              { projection: { _id: 1 }, session },
            )
            if (existing)
              throw bad('That email address is already in use.', 409)
            const updatedUser = await users.updateOne(
              { _id: user._id, email: user.email },
              { $set: { email: requestedEmail, verified: false } },
              { session },
            )
            if (!updatedUser.modifiedCount)
              throw bad('This account changed while the request was reviewed.', 409)
            await db
              .collection('tokens')
              .deleteMany({ user: user._id, kind: 'verify' }, { session })
            status = 'approved'
          }
          const updatedTicket = await tickets.updateOne(
            {
              _id: ticket._id,
              status: ticket.status,
              emailChangeDecision: { $exists: false },
            },
            {
              $set: {
                status,
                emailChangeDecision: status,
                response: input.response,
                updatedAt: date(),
                ...(status === 'approved'
                  ? { requestedEmail, emailChangedAt: date() }
                  : {}),
              },
            },
            { session },
          )
          if (!updatedTicket.modifiedCount)
            throw bad('This request was already processed.', 409)
          await notify(
            db,
            ticket.user,
            status === 'approved'
              ? 'Email change approved'
              : 'Email change request declined',
            input.response,
            '/app',
            session,
          )
          await audit(
            req.user._id,
            'ticket.email_change_' + status,
            ticket._id,
            session,
          )
        })
      } catch (error) {
        if (error.code === 11000)
          throw bad('That email address is already in use.', 409)
        throw error
      }
    } else {
      await transact(client, async (session) => {
        const ticket = await required(
          db.collection('tickets'),
          { _id: ticketId },
          undefined,
          { session },
        )
        await db
          .collection('tickets')
          .updateOne(
            { _id: ticket._id },
            { $set: { ...input, updatedAt: date() } },
            { session },
          )
        await notify(
          db,
          ticket.user,
          'Support replied',
          ticket.subject,
          '/app/support',
          session,
        )
        await audit(
          req.user._id,
          'ticket.' + input.status,
          ticket._id,
          session,
        )
      })
    }
    res.json({ ok: true })
  })
  router.post('/reports/:id', async (req, res) => {
    const reportId = id(req.params.id)
    await transact(client, async (session) => {
      await required(db.collection('reports'), { _id: reportId }, undefined, {
        session,
      })
      await db
        .collection('reports')
        .updateOne(
          { _id: reportId },
          { $set: { status: 'resolved', reviewedAt: date() } },
          { session },
        )
      await audit(req.user._id, 'report.resolved', reportId, session)
    })
    res.json({ ok: true })
  })
  return router
}
