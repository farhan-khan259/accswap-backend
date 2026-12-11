import { Router } from 'express'
import { timingSafeEqual } from 'node:crypto'
import webPush from 'web-push'
import { z } from 'zod'
import { bad, code, date, digest, env, json, origin } from './core.js'
import { signedIn } from './auth.js'
import { mail, notificationEmail, sendEmail } from './mail.js'

const telegramReady = Boolean(
  env.TELEGRAM_BOT_TOKEN &&
    /^[A-Za-z0-9_]{5,32}$/.test(env.TELEGRAM_BOT_USERNAME || '') &&
    /^[A-Za-z0-9_-]{16,256}$/.test(env.TELEGRAM_WEBHOOK_SECRET || ''),
)
const pushReady = Boolean(
  env.WEB_PUSH_PUBLIC_KEY && env.WEB_PUSH_PRIVATE_KEY && env.WEB_PUSH_SUBJECT,
)
if (pushReady)
  webPush.setVapidDetails(
    env.WEB_PUSH_SUBJECT,
    env.WEB_PUSH_PUBLIC_KEY,
    env.WEB_PUSH_PRIVATE_KEY,
  )
const preferences = z.object({
  email: z.boolean(),
  push: z.boolean(),
  telegram: z.boolean(),
  messages: z.boolean(),
  deals: z.boolean(),
  listings: z.boolean(),
})
const pushSchema = z.object({
  endpoint: z.url().max(2048),
  keys: z.object({
    p256dh: z.string().regex(/^[A-Za-z0-9_-]{87}$/),
    auth: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
  }),
})
const pushHosts = new Set([
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
  'web.push.apple.com',
  'push.services.mozilla.com',
])
function inspectPush(origin) {
  const url = new URL(origin)
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    !pushHosts.has(url.hostname)
  )
    throw bad('This push service is unsupported.')
}
function sameSecret(received, expected) {
  if (typeof received !== 'string') return false
  const a = Buffer.from(received),
    b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}
export const deliveryState = (user) => ({
  emailReady: Boolean(mail),
  pushKey: pushReady ? env.WEB_PUSH_PUBLIC_KEY : null,
  telegramReady,
  telegramLinked: Boolean(user.telegramChat),
  pushSubscribed: Boolean(user.pushSubscriptions?.length),
  preferences: preferences.parse({
    email: true,
    push: false,
    telegram: false,
    messages: true,
    deals: true,
    listings: true,
    ...user.deliveryPreferences,
  }),
})
function category(href) {
  if (href.startsWith('/app/chat/')) return 'messages'
  if (href.startsWith('/listing/') || href.startsWith('/app/listings')) return 'listings'
  return 'deals'
}
export function deliveryRoutes(db) {
  const router = Router()
  const users = db.collection('users')
  router.get('/account/delivery', signedIn, (req, res) =>
    res.json(deliveryState(req.user)),
  )
  router.put('/account/delivery', signedIn, async (req, res) => {
    const input = json(preferences, req.body)
    if (
      (input.email && !mail) ||
      (input.push && !pushReady) ||
      (input.telegram && !telegramReady)
    )
      throw bad('The selected notification service is unavailable.')
    const row = await users.findOneAndUpdate(
      { _id: req.user._id },
      { $set: { deliveryPreferences: input } },
      { returnDocument: 'after' },
    )
    res.json(deliveryState(row))
  })
  router.post('/account/delivery/push', signedIn, async (req, res) => {
    if (!pushReady) throw bad('Browser push is not configured.', 503)
    const input = json(pushSchema, req.body)
    inspectPush(input.endpoint)
    await users.updateOne({ _id: req.user._id }, [
      {
        $set: {
          pushSubscriptions: {
            $slice: [
              {
                $concatArrays: [
                  {
                    $filter: {
                      input: { $ifNull: ['$pushSubscriptions', []] },
                      as: 'entry',
                      cond: {
                        $ne: ['$$entry.endpoint', { $literal: input.endpoint }],
                      },
                    },
                  },
                  [{ $literal: input }],
                ],
              },
              -5,
            ],
          },
        },
      },
    ])
    res.json({ ok: true })
  })
  router.post('/account/delivery/telegram', signedIn, async (req, res) => {
    if (!telegramReady)
      throw bad('Telegram notifications are not configured.', 503)
    const token = code(18)
    const tokens = db.collection('tokens')
    await tokens.insertOne({
      _id: digest(token),
      kind: 'telegram',
      user: req.user._id,
      expiresAt: new Date(Date.now() + 600000),
    })
    res.json({
      url: 'https://t.me/' + env.TELEGRAM_BOT_USERNAME + '?start=' + token,
    })
  })
  router.delete('/account/delivery/telegram', signedIn, async (req, res) => {
    await users.updateOne(
      { _id: req.user._id },
      {
        $unset: { telegramChat: '' },
        $set: { 'deliveryPreferences.telegram': false },
      },
    )
    res.json({ ok: true })
  })
  router.post('/integrations/telegram', async (req, res) => {
    if (
      !telegramReady ||
      !sameSecret(
        req.get('X-Telegram-Bot-Api-Secret-Token'),
        env.TELEGRAM_WEBHOOK_SECRET,
      )
    )
      throw bad('Invalid integration request.', 403)
    const message = req.body?.message
    const match = /^\/start ([a-f0-9]{36})$/.exec(
      typeof message?.text === 'string' ? message.text : '',
    )
    if (
      match &&
      message.chat?.type === 'private' &&
      Number.isSafeInteger(message.chat.id)
    ) {
      const token = await db.collection('tokens').findOneAndDelete({
        _id: digest(match[1]),
        kind: 'telegram',
        expiresAt: { $gt: date() },
      })
      if (token)
        await users.updateOne(
          { _id: token.user, blocked: { $ne: true } },
          {
            $set: {
              telegramChat: message.chat.id,
              'deliveryPreferences.telegram': true,
            },
          },
        )
    }
    res.json({ ok: true })
  })
  return router
}

export function startDelivery(db) {
  if (!mail && !pushReady && !telegramReady) return
  const notifications = db.collection('notifications')
  const users = db.collection('users')
  const since = new Date(Date.now() - 86400000)
  let running = false
  let emailRunning = false
  const deliverEmails = async () => {
    if (!mail || emailRunning) return
    emailRunning = true
    try {
      const now = date()
      const rows = await notifications.find({
        $or: [{ emailPending: true }, { escrowReceipt: true, emailPending: { $exists: false }, deliveryClaimed: { $exists: false } }],
        $and: [
          { $or: [{ emailNextAttempt: { $exists: false } }, { emailNextAttempt: { $lte: now } }] },
          { $or: [{ emailLeaseUntil: { $exists: false } }, { emailLeaseUntil: { $lte: now } }] },
        ],
      }).sort({ createdAt: 1 }).limit(20).toArray()
      for (const row of rows) {
        const claim = await notifications.updateOne({
          _id: row._id,
          $or: [{ emailLeaseUntil: { $exists: false } }, { emailLeaseUntil: { $lte: now } }],
          ...(row.emailPending ? { emailPending: true } : { emailPending: { $exists: false }, deliveryClaimed: { $exists: false } }),
        }, { $set: { emailLeaseUntil: new Date(Date.now() + 120000) } })
        if (!claim.modifiedCount) continue
        try {
          const user = await users.findOne({ _id: row.user, blocked: { $ne: true } })
          const pref = user && deliveryState(user).preferences
          if (!user?.email || (!row.escrowReceipt && (!pref.email || !pref[category(row.href || '')]))) {
            await notifications.updateOne({ _id: row._id }, { $set: { emailPending: false, emailSkippedAt: date() }, $unset: { emailLeaseUntil: '' } })
            continue
          }
          await sendEmail(notificationEmail(row, user))
          await notifications.updateOne({ _id: row._id }, { $set: { emailPending: false, emailSentAt: date() }, $unset: { emailLeaseUntil: '', emailNextAttempt: '', emailError: '' } })
        } catch (error) {
          const attempts = (row.emailAttempts || 0) + 1
          const delay = Math.min(3600000, 30000 * 2 ** Math.min(attempts - 1, 7))
          const errorCode =
            typeof error?.code === 'string'
              ? error.code.slice(0, 64)
              : typeof error?.name === 'string'
                ? error.name.slice(0, 64)
                : 'EMAIL_DELIVERY_ERROR'
          console.error('Notification email delivery failed', {
            notificationId: String(row._id),
            attempt: attempts,
            code: errorCode,
            responseCode: Number.isInteger(error?.responseCode)
              ? error.responseCode
              : undefined,
          })
          await notifications.updateOne(
            { _id: row._id },
            {
              $set: {
                emailPending: true,
                emailAttempts: attempts,
                emailNextAttempt: new Date(Date.now() + delay),
                emailError: true,
                emailErrorCode: errorCode,
                ...(Number.isInteger(error?.responseCode)
                  ? { emailErrorResponseCode: error.responseCode }
                  : {}),
              },
              $unset: { emailLeaseUntil: '' },
            },
          )
        }
      }
    } catch (error) {
      console.error('Email notification worker:', error.name)
    } finally {
      emailRunning = false
    }
  }
  const timer = setInterval(async () => {
    void deliverEmails()
    if (running) return
    running = true
    try {
      const rows = await notifications
        .find({
          createdAt: { $gte: since },
          deliveryClaimed: { $exists: false },
          escrowReceipt: { $ne: true },
        })
        .sort({ createdAt: 1 })
        .limit(20)
        .toArray()
      for (const row of rows) {
        const claimed = await notifications.updateOne(
          { _id: row._id, deliveryClaimed: { $exists: false } },
          { $set: { deliveryClaimed: date() } },
        )
        if (!claimed.modifiedCount) continue
        const user = await users.findOne({
          _id: row.user,
          blocked: { $ne: true },
        })
        if (!user) continue
        const kind = category(row.href)
        const pref = deliveryState(user).preferences
        if (!pref[kind]) continue
        // Keep private messages and transaction details within the authenticated app.
        const destination = new URL(row.href, origin).href
        const payload = {
          title: kind === 'messages'
            ? 'You have a new message from Accswap'
            : 'New Accswap update',
          body: kind === 'messages'
            ? 'Someone has sent you a new message. Open Accswap to reply.'
            : 'Sign in to view your latest activity.',
          url: destination,
        }
        const sent = []
        if (pushReady && pref.push)
          for (const subscription of user.pushSubscriptions || []) {
            sent.push(
              webPush
                .sendNotification(subscription, JSON.stringify(payload), {
                  TTL: 600,
                  timeout: 8000,
                })
                .catch(async (error) => {
                  if ([404, 410].includes(error.statusCode))
                    await users.updateOne(
                      { _id: user._id },
                      {
                        $pull: {
                          pushSubscriptions: {
                            endpoint: subscription.endpoint,
                          },
                        },
                      },
                    )
                  else throw error
                }),
            )
          }
        if (telegramReady && pref.telegram && user.telegramChat)
          sent.push(
            fetch(
              'https://api.telegram.org/bot' +
                env.TELEGRAM_BOT_TOKEN +
                '/sendMessage',
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                signal: AbortSignal.timeout(8000),
                body: JSON.stringify({
                  chat_id: user.telegramChat,
                  text: payload.body + '\n' + destination,
                  disable_web_page_preview: true,
                }),
              },
            ).then((response) => {
              if (!response.ok) throw new Error('Telegram delivery failed.')
            }),
          )
        const outcomes = await Promise.allSettled(sent)
        if (outcomes.some((item) => item.status === 'rejected'))
          await notifications.updateOne(
            { _id: row._id },
            { $set: { deliveryError: true } },
          )
      }
    } catch (error) {
      console.error('Notification delivery worker:', error.name)
    } finally {
      running = false
    }
  }, 3000)
  timer.unref()
}
