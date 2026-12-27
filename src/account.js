import { Router } from 'express'
import multer from 'multer'
import { z } from 'zod'
import {
  bad,
  date,
  email,
  id,
  json,
  me,
  platform,
  required,
  text,
} from './core.js'
import { signedIn } from './auth.js'
import { kycReady, sumsub } from './services.js'

const optionalText = (max) => text(max, 0)
const identityVideoUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 12 * 1024 * 1024, files: 1 },
})
const identitySubmission = z.object({
  documentType: z.enum([
    'identity_card',
    'passport',
    'driving_license',
  ]),
  legalName: text(100, 2),
  documentNumber: z
    .string()
    .trim()
    .min(3)
    .max(40)
    .regex(/^[A-Za-z0-9 /-]+$/),
  address: text(280, 5),
  front: z.string().regex(/^[a-f\d]{24}$/i),
  back: z.string().regex(/^[a-f\d]{24}$/i),
  video: z.string().regex(/^[a-f\d]{24}$/i),
})
const prefs = z.object({
  alerts: z.boolean(),
  platforms: z.array(platform).max(4),
  monetization: z.enum(['all', 'monetized', 'eligible', 'not_monetized']),
  verifiedOnly: z.boolean(),
  minAudience: z.number().int().nonnegative(),
  maxAudience: z.number().int().nonnegative(),
  minPrice: z.number().int().nonnegative(),
  maxPrice: z.number().int().nonnegative(),
  minRevenue: z.number().int().nonnegative(),
  maxRevenue: z.number().int().nonnegative(),
})
const profileSchema = z.object({
  name: text(70, 2),
  username: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9_]{3,25}$/),
  bio: optionalText(420),
  phone: z
    .string()
    .trim()
    .regex(/^(\+\d{8,15})?$/),
  country: z
    .string()
    .trim()
    .regex(/^([A-Z]{2})?$/),
  avatar: z
    .string()
    .regex(/^[a-f\d]{24}$/i)
    .nullable(),
  billing: optionalText(280),
})

export function accountRoutes(db, client) {
  const router = Router()
  router.use('/account', signedIn)
  const users = db.collection('users')
  router.put('/account/profile', async (req, res) => {
    const input = json(profileSchema, req.body)
    if (input.avatar)
      await required(
        db.collection('media'),
        {
          _id: id(input.avatar),
          owner: req.user._id,
          purpose: { $nin: ['identity', 'identity-upload'] },
        },
        'Invalid profile image.',
      )
    const row = await users.findOneAndUpdate(
      { _id: req.user._id },
      { $set: input },
      { returnDocument: 'after' },
    )
    res.json(me(row))
  })
  router.put('/account/selling', async (req, res) => {
    const selling = json(
      z.object({
        modes: z
          .array(z.enum(['fastest']))
          .min(1)
          .max(1)
          .transform((values) => [...new Set(values)]),
        network: z.enum(['BEP20', 'TRC20']),
        destination: z.string().trim().max(90),
      }),
      req.body,
    )
    const pattern =
      selling.network === 'BEP20'
        ? /^0x[a-f\d]{40}$/i
        : /^T[1-9A-HJ-NP-Za-km-z]{33}$/
    if (selling.destination && !pattern.test(selling.destination))
      throw bad('Enter a valid address for the chosen network.')
    const row = await users.findOneAndUpdate(
      { _id: req.user._id },
      { $set: { selling } },
      { returnDocument: 'after' },
    )
    res.json(me(row))
  })
  router.put('/account/preferences', async (req, res) => {
    const preferences = json(prefs, req.body)
    if (preferences.alerts && !preferences.platforms.length)
      throw bad('Select at least one platform.')
    for (const field of ['Audience', 'Price', 'Revenue']) {
      if (
        preferences['max' + field] &&
        preferences['min' + field] > preferences['max' + field]
      )
        throw bad('The low value cannot exceed the high value.')
    }
    await users.updateOne({ _id: req.user._id }, { $set: { preferences } })
    res.json(preferences)
  })
  router.get('/account/notifications', async (req, res) => {
    res.json(
      await db
        .collection('notifications')
        .find(
          { user: req.user._id },
          { projection: { deliveryClaimed: 0, deliveryError: 0 } },
        )
        .sort({ createdAt: -1 })
        .limit(100)
        .toArray(),
    )
  })
  router.post('/account/notifications/read', async (req, res) => {
    await db
      .collection('notifications')
      .updateMany({ user: req.user._id, read: false }, { $set: { read: true } })
    res.json({ ok: true })
  })
  router.get('/account/referrals', async (req, res) => {
    const invited = await users.countDocuments({ referrer: req.user._id })
    res.json({ code: req.user.referralCode, invited })
  })
  router.post('/account/requests', async (req, res) => {
    const input = json(
      z.object({
        type: z.enum(['deletion', 'email_change']),
        message: text(600, 5),
        requestedEmail: email.optional(),
      }).refine(
        (value) => value.type !== 'email_change' || value.requestedEmail,
        { message: 'Enter the new email address.' },
      ),
      req.body,
    )
    if (input.type === 'email_change') {
      if (input.requestedEmail === req.user.email)
        throw bad('That email address is already on your account.')
      const existing = await users.findOne(
        { email: input.requestedEmail, _id: { $ne: req.user._id } },
        { projection: { _id: 1 } },
      )
      if (existing) throw bad('That email address is already in use.', 409)
      const pending = await db.collection('tickets').findOne({
        user: req.user._id,
        type: 'email_change',
        status: 'open',
      })
      if (pending)
        throw bad('You already have an email change request awaiting review.', 409)
    }
    await db.collection('tickets').insertOne({
      user: req.user._id,
      subject:
        input.type === 'deletion'
          ? 'Account deletion request'
          : 'Email change request',
      message: input.message,
      type: input.type,
      ...(input.requestedEmail
        ? { requestedEmail: input.requestedEmail }
        : {}),
      status: 'open',
      createdAt: date(),
    })
    res.status(201).json({ ok: true })
  })
  router.put('/account/kyc/details', async (req, res) => {
    const details = json(
      z
        .object({
          country: z
            .string()
            .regex(/^[A-Z]{2}$/)
            .optional(),
          phone: z
            .string()
            .regex(/^\+\d{8,15}$/)
            .optional(),
        })
        .refine(
          (value) => Object.keys(value).length > 0,
          'Enter a country or phone number.',
        ),
      req.body,
    )
    const row = await users.findOneAndUpdate(
      { _id: req.user._id },
      { $set: details },
      { returnDocument: 'after' },
    )
    res.json(me(row))
  })
  router.post(
    '/account/kyc/video',
    identityVideoUpload.single('file'),
    async (req, res) => {
      const buffer = req.file?.buffer
      const mime =
        buffer?.subarray(0, 4).toString('hex') === '1a45dfa3'
          ? 'video/webm'
          : buffer?.length >= 12 &&
              buffer.subarray(4, 8).toString() === 'ftyp'
            ? 'video/mp4'
            : null
      if (!mime) throw bad('Record a WebM or MP4 video from your camera.')
      const since = new Date(Date.now() - 3600000)
      if (
        (await db.collection('media').countDocuments(
          { owner: req.user._id, createdAt: { $gte: since } },
          { limit: 30 },
        )) >= 30
      )
        throw bad('Hourly upload limit reached.', 429)
      const result = await db.collection('media').insertOne({
        owner: req.user._id,
        purpose: 'identity-upload',
        mime,
        bytes: buffer,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        createdAt: date(),
      })
      res.status(201).json({ _id: result.insertedId })
    },
  )
  router.post('/account/kyc/documents', async (req, res) => {
    const input = json(identitySubmission, req.body)
    if (new Set([input.front, input.back, input.video]).size !== 3)
      throw bad('Upload separate front, back, and video evidence.')
    if (req.user.kyc === 'verified')
      throw bad('Your account is already verified.', 409)
    if (req.user.identityVerification?.status === 'pending')
      throw bad('Your identity documents are already under review.', 409)
    const media = db.collection('media')
    const ids = [id(input.front), id(input.back), id(input.video)]
    if (
      (await media.countDocuments({
        _id: { $in: ids },
        owner: req.user._id,
        purpose: 'identity-upload',
      })) !== ids.length
    )
      throw bad('One or more identity images are unavailable.')
    const submittedAt = date()
    const row = await client.withSession((session) =>
      session.withTransaction(async () => {
        const marked = await media.updateMany(
          {
            _id: { $in: ids },
            owner: req.user._id,
            purpose: 'identity-upload',
          },
          {
            $set: { purpose: 'identity' },
            $unset: { expiresAt: '' },
          },
          { session },
        )
        if (marked.modifiedCount !== ids.length)
          throw bad('One or more identity images are no longer available.', 409)
        const update = {
          $set: {
            kyc: 'pending',
            identityVerification: {
              ...input,
              front: ids[0],
              back: ids[1],
              video: ids[2],
              status: 'pending',
              submittedAt,
              reviewNote: '',
            },
          },
        }
        if (req.user.identityVerification?.status === 'rejected') {
          update.$push = {
            identityVerificationHistory: req.user.identityVerification,
          }
        }
        const updated = await users.findOneAndUpdate(
          {
            _id: req.user._id,
            kyc: { $ne: 'verified' },
            'identityVerification.status': { $ne: 'pending' },
          },
          update,
          { session, returnDocument: 'after' },
        )
        if (!updated)
          throw bad(
            'Your verification status changed. Reload and retry.',
            409,
          )
        return updated
      }),
    )
    res.status(201).json(me(row))
  })
  router.post('/account/kyc/start', async (req, res) => {
    if (req.user.identityVerification)
      throw bad('Use the manual identity review flow for this account.', 409)
    if (!kycReady())
      throw bad(
        'Identity verification is awaiting provider configuration.',
        503,
      )
    if (req.user.kyc === 'verified')
      throw bad('Your account is already verified.', 409)
    const body = JSON.stringify({
      levelName: process.env.SUMSUB_LEVEL,
      userId: String(req.user._id),
      ttlInSecs: 1800,
    })
    const result = await sumsub(
      'POST',
      '/resources/sdkIntegrations/levels/-/websdkLink?lang=en',
      body,
    )
    const url = new URL(result?.url)
    if (url.protocol !== 'https:') throw bad('Invalid verification URL.', 502)
    await users.updateOne(
      { _id: req.user._id, kyc: { $ne: 'verified' } },
      { $set: { kyc: 'pending' } },
    )
    res.json({ url: url.toString() })
  })
  router.post('/account/kyc/refresh', async (req, res) => {
    if (req.user.identityVerification)
      throw bad('Use the manual identity review flow for this account.', 409)
    if (!kycReady())
      throw bad(
        'Identity verification is awaiting provider configuration.',
        503,
      )
    const result = await sumsub(
      'GET',
      '/resources/applicants/-;externalUserId=' + req.user._id + '/one',
    )
    const review = result?.review
    const verified =
      review?.reviewStatus === 'completed' &&
      review?.reviewResult?.reviewAnswer === 'GREEN' &&
      review?.levelName === process.env.SUMSUB_LEVEL
    const kyc = verified
      ? 'verified'
      : review?.reviewStatus === 'completed'
        ? 'retry'
        : result
          ? 'pending'
          : 'unverified'
    const user = await client.withSession((session) =>
      session.withTransaction(async () => {
        const row = await users.findOneAndUpdate(
          { _id: req.user._id },
          { $set: { kyc } },
          { session, returnDocument: 'after' },
        )
        await db
          .collection('listings')
          .updateMany(
            { owner: req.user._id },
            { $set: { verifiedSeller: verified } },
            { session },
          )
        return row
      }),
    )
    res.json(me(user))
  })
  router.get('/account/support', async (req, res) => {
    res.json(
      await db
        .collection('tickets')
        .find({ user: req.user._id })
        .sort({ createdAt: -1 })
        .limit(100)
        .toArray(),
    )
  })
  router.post('/account/support', async (req, res) => {
    const input = json(
      z.object({ subject: text(120, 5), message: text(3000, 10) }),
      req.body,
    )
    const { insertedId } = await db.collection('tickets').insertOne({
      ...input,
      user: req.user._id,
      status: 'open',
      createdAt: date(),
    })
    res.status(201).json({ _id: insertedId })
  })
  return router
}
