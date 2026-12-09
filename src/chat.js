import { Router } from 'express'
import { EventEmitter } from 'node:events'
import { z } from 'zod'
import {
  bad,
  date,
  id,
  json,
  publicUser,
  required,
  same,
  text,
} from './core.js'
import { signedIn } from './auth.js'
import { transact } from './deals.js'
import { notify } from './market.js'

export function chatRoutes(db, client, settings) {
  const router = Router()
  const threads = db.collection('threads'),
    messages = db.collection('messages'),
    users = db.collection('users')
  const deals = db.collection('deals')
  const events = new EventEmitter()
  events.setMaxListeners(0)
  const threadFor = (thread, user) =>
    required(
      threads,
      { _id: id(thread), members: user },
      'Conversation not found.',
    )
  async function getThread(kind, source, members, title, session) {
    const key = [kind, source, ...members.map(String).sort()].join(':')
    return threads.findOneAndUpdate(
      { key },
      {
        $setOnInsert: {
          kind,
          source,
          title,
          createdAt: date(),
          updatedAt: date(),
          seen: {},
        },
        $addToSet: { members: { $each: members } },
      },
      { upsert: true, returnDocument: 'after', session },
    )
  }
  router.use('/chat', signedIn)
  router.get('/chat', async (req, res) => {
    const participantDeals = await deals
      .find(
        { $or: [{ buyer: req.user._id }, { seller: req.user._id }] },
        { projection: { _id: 1 } },
      )
      .sort({ updatedAt: -1 })
      .limit(100)
      .toArray()
    const dealIds = participantDeals.map((deal) => deal._id)
    if (dealIds.length) {
      await threads.updateMany(
        {
          kind: 'deal',
          source: { $in: dealIds },
          members: { $ne: req.user._id },
        },
        { $addToSet: { members: req.user._id } },
      )
    }
    const recent = await threads
      .find({ members: req.user._id })
      .sort({ updatedAt: -1 })
      .limit(100)
      .toArray()
    const support = await threads.findOne(
      { members: req.user._id, kind: 'support' },
      { sort: { updatedAt: -1 } },
    )
    const rows = support
      ? [support, ...recent.filter((row) => !same(row._id, support._id))]
      : recent
    // A thread's `seen` timestamp is per user, so calculate the exact number
    // of messages received after that point for the inbox badge.
    const unseen = rows.length && typeof messages.aggregate === 'function'
      ? await messages
          .aggregate([
            {
              $match: {
                sender: { $ne: req.user._id },
                $or: rows.map((row) => ({
                  thread: row._id,
                  createdAt: {
                    $gt: row.seen?.[req.user._id] || new Date(0),
                  },
                })),
              },
            },
            { $group: { _id: '$thread', count: { $sum: 1 } } },
          ])
          .toArray()
      : []
    const unreadByThread = new Map(
      unseen.map((row) => [String(row._id), row.count]),
    )
    const members = await users
      .find({ _id: { $in: rows.flatMap((row) => row.members) } })
      .toArray()
    const threadDealIds = rows
      .filter((row) => row.kind === 'deal')
      .map((row) => row.source)
    const dealRows = await db
      .collection('deals')
      .find(
        { _id: { $in: threadDealIds } },
        { projection: { status: 1, releaseAt: 1, listing: 1 } },
      )
      .toArray()
    const listingIds = dealRows.map((deal) => deal.listing).filter(Boolean)
    const listingRows = listingIds.length
      ? await db.collection('listings').find(
          { _id: { $in: listingIds } },
          { projection: { cover: 1, featureImage: 1 } },
        ).toArray()
      : []
    const listingsById = new Map(listingRows.map((listing) => [String(listing._id), listing]))
    const dealsById = new Map(dealRows.map((deal) => [String(deal._id), deal]))
    res.json(
      rows.map((row) => ({
        ...row,
        unreadCount: unreadByThread.get(String(row._id)) || 0,
        dealStage: dealsById.get(String(row.source))?.status,
        ...(row.kind === 'deal' ? {
          listingImage: listingsById.get(String(dealsById.get(String(row.source))?.listing))?.cover || null,
          listingFeatureImage: listingsById.get(String(dealsById.get(String(row.source))?.listing))?.featureImage || null,
        } : {}),
        people: row.members
          .map((key) => members.find((user) => same(user._id, key)))
          .filter(Boolean)
          .map(publicUser),
      })),
    )
  })
  router.post('/chat/support', async (req, res) => {
    const operator = await users.findOne(
      { role: 'admin', blocked: { $ne: true }, _id: { $ne: req.user._id } },
      { sort: { _id: 1 } },
    )
    if (!operator)
      throw bad('Use a support ticket to contact the Accswap team.', 503)
    res.json(
      await getThread(
        'support',
        operator._id,
        [req.user._id, operator._id],
        'Accswap support',
      ),
    )
  })
  router.post('/chat/inquiry/:id', async (req, res) => {
    const { agreed } = json(z.object({ agreed: z.literal(true) }), req.body)
    const listing = await required(db.collection('listings'), {
      _id: id(req.params.id),
      status: 'live',
      platform: { $in: (await settings()).enabledPlatforms },
    })
    if (listing.demoOnly)
      throw bad('This example listing does not accept messages.')
    if (same(listing.owner, req.user._id)) throw bad('You own this listing.')
    if (agreed)
      await users.updateOne(
        { _id: req.user._id },
        { $set: { guidelinesAcceptedAt: date() } },
      )
    res.json(
      await getThread(
        'inquiry',
        listing._id,
        [req.user._id, listing.owner],
        listing.title,
      ),
    )
  })
  router.get('/chat/events/inbox', async (req, res) => {
    res.set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
    }).flushHeaders()
    res.write('retry: 2000\n\n')
    const key = 'inbox:' + req.user._id
    const send = () => res.write('data: update\n\n')
    const timer = setInterval(() => res.write(': keepalive\n\n'), 15000)
    const expire = setTimeout(() => res.end(), 60000)
    events.on(key, send)
    res.on('close', () => {
      clearInterval(timer)
      clearTimeout(expire)
      events.off(key, send)
    })
  })
  router.get('/chat/:id', async (req, res) => {
    const thread = await threadFor(req.params.id, req.user._id)
    const people = await users.find({ _id: { $in: thread.members } }).toArray()
    res.json({ ...thread, people: people.map(publicUser) })
  })
  router.get('/chat/:id/messages', async (req, res) => {
    const thread = await threadFor(req.params.id, req.user._id)
    const filter = {
      thread: thread._id,
      ...(req.query.before ? { _id: { $lt: id(req.query.before) } } : {}),
    }
    const rows = await messages
      .find(filter)
      .sort({ _id: -1 })
      .limit(50)
      .toArray()
    if (!req.query.before)
      await threads.updateOne(
        { _id: thread._id },
        { $max: { ['seen.' + req.user._id]: rows[0]?.createdAt || date() } },
      )
    res.json(rows.reverse().map((row) =>
      thread.kind === 'support' && same(row.sender, thread.source)
        ? { ...row, staff: true }
        : row,
    ))
  })
  router.get('/chat/:id/events', async (req, res) => {
    const thread = await threadFor(req.params.id, req.user._id)
    res
      .set({
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-store',
        'X-Accel-Buffering': 'no',
      })
      .flushHeaders()
    res.write('retry: 2000\n\n')
    const send = () => res.write('data: update\n\n')
    const timer = setInterval(() => res.write(': keepalive\n\n'), 15000)
    const expire = setTimeout(() => res.end(), 60000)
    events.on(String(thread._id), send)
    res.on('close', () => {
      clearInterval(timer)
      clearTimeout(expire)
      events.off(String(thread._id), send)
    })
  })
  async function sendMessage(thread, sender, input, staff = false) {
    const message = {
      ...input,
      thread: thread._id,
      sender: sender,
      createdAt: date(),
      ...(staff ? { staff: true } : {}),
    }
    await transact(client, async (session) => {
      const row = await messages.insertOne(message, { session })
      if (staff)
        await db.collection('audit').insertOne(
          {
            actor: sender,
            action:
              thread.kind === 'deal'
                ? 'deal.message.sent'
                : 'support.message.sent',
            target: thread.kind === 'deal' ? thread.source : thread._id,
            createdAt: date(),
          },
          { session },
        )
      message._id = row.insertedId
      await threads.updateOne(
        { _id: thread._id },
        {
          $set: {
            updatedAt: message.createdAt,
            lastMessage: input.body || 'Image attachment',
            lastSender: sender,
            ...(!staff ? { ['seen.' + sender]: message.createdAt } : {}),
          },
        },
        { session },
      )
      for (const user of thread.members.filter(
        (member) => !same(member, sender),
      )) {
        await notify(
          db,
          user,
          'New message in ' + thread.title,
          input.body.slice(0, 100) || 'Image attachment',
          '/app/chat/' + thread._id,
          session,
        )
      }
    })
    events.emit(String(thread._id))
    for (const member of thread.members) events.emit('inbox:' + member)
    return message
  }
  async function sendDealMessage(deal, sender, body) {
    const thread = await getThread(
      'deal',
      deal._id,
      [deal.buyer, deal.seller],
      deal.title,
    )
    return sendMessage(thread, sender, { body }, true)
  }
  async function sendSupportMessage(thread, sender, input) {
    if (thread.kind !== 'support')
      throw bad('Support conversation not found.', 404)
    return sendMessage(thread, sender, input, true)
  }
  router.post('/chat/:id/messages', async (req, res) => {
    const input = json(
      z.object({ body: text(1800, 0), image: z.string().optional() }),
      req.body,
    )
    if (!input.body && !input.image)
      throw bad('Write a message or attach an image.')
    const thread = await threadFor(req.params.id, req.user._id)
    if (input.image)
      await required(db.collection('media'), {
        _id: id(input.image),
        owner: req.user._id,
        purpose: { $nin: ['identity', 'identity-upload'] },
      })
    const staff = thread.kind === 'support' &&
      same(thread.source, req.user._id) && req.user.role === 'admin'
    res.status(201).json(await sendMessage(thread, req.user._id, input, staff))
  })
  return { router, getThread, sendDealMessage, sendSupportMessage }
}
