import { Router } from 'express'
import { ObjectId } from 'mongodb'
import multer from 'multer'
import { z } from 'zod'
import {
  bad,
  cents,
  channelUrl,
  code,
  date,
  days,
  id,
  json,
  money,
  platform,
  publicUser,
  sellerModes,
  requireClean,
  required,
  same,
  text,
} from './core.js'
import { signedIn } from './auth.js'
import {
  apifyProfile,
  socialThumbnail,
  youtubeProfile,
  youtubeThumbnail,
} from './services.js'

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024, files: 1 },
})
const imageId = z.string().regex(/^[a-f\d]{24}$/i)
const assetFields = z.object({
  platform,
  url: z.string().max(500),
  title: text(90, 3),
  category: text(30),
  description: text(3500, 0),
  audience: z.number().int().min(0).max(1000000000),
  views: z.number().int().min(0).max(10000000000),
  videos: z.number().int().min(0).max(10000000),
  price: money,
  negotiable: z.boolean(),
  monetization: z.enum(['monetized', 'eligible', 'not_monetized', 'rejected']),
  revenue: z.number().int().min(0).max(100000000),
  screenshots: z.array(imageId).max(5),
  cover: imageId.nullable().optional(),
  attest: z.literal(true),
  warning: z.boolean(),
  copyright: z.boolean(),
  strike: z.boolean(),
  language: text(30, 0).optional(),
  audienceCountry: z
    .string()
    .regex(/^(?:[A-Z]{2})?$/)
    .optional(),
  channelAge: z.number().int().min(0).max(600).optional(),
  createdYear: z
    .number()
    .int()
    .min(1900)
    .max(new Date().getFullYear())
    .optional(),
  notifyListingUpdates: z.boolean().optional(),
})
export const listingCreatedYear = assetFields.shape.createdYear
const listProjection = {
  owner: 1,
  platform: 1,
  title: 1,
  category: 1,
  audience: 1,
  price: 1,
  cover: 1,
  featureImage: 1,
  demoOnly: 1,
  monetization: 1,
  revenue: 1,
  pinnedUntil: 1,
  featured: 1,
  bumpedAt: 1,
  bumpedUntil: 1,
  status: 1,
  createdAt: 1,
  channelAge: 1,
  createdYear: 1,
  verifiedAt: 1,
}
const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
export const mediaPath = (value) => (value ? '/api/media/' + value : null)

export async function listingNotice(db, listing, session) {
  const filter = {
    _id: { $ne: listing.owner },
    'preferences.alerts': true,
    'preferences.platforms': listing.platform,
    blocked: { $ne: true },
  }
  for await (const user of db
    .collection('users')
    .find(filter, { projection: { preferences: 1 }, session })) {
    const p = user.preferences
    if (
      p.monetization &&
      p.monetization !== 'all' &&
      p.monetization !== listing.monetization
    )
      continue
    if (p.verifiedOnly && !listing.verifiedSeller) continue
    if (
      (p.minPrice && listing.price < p.minPrice) ||
      (p.maxPrice && listing.price > p.maxPrice)
    )
      continue
    if (
      (p.minAudience && listing.audience < p.minAudience) ||
      (p.maxAudience && listing.audience > p.maxAudience)
    )
      continue
    if (
      (p.minRevenue && listing.revenue < p.minRevenue) ||
      (p.maxRevenue && listing.revenue > p.maxRevenue)
    )
      continue
    await notify(
      db,
      user._id,
      'New listing matches your alerts',
      listing.title,
      '/listing/' + listing._id,
      session,
    )
  }
}
export function notify(db, user, title, body, href, session) {
  return db
    .collection('notifications')
    .insertOne(
      { user, title, body, href, createdAt: date(), read: false, emailPending: true },
      { session },
    )
}

export function marketRoutes(db, settings) {
  const router = Router()
  const listings = db.collection('listings')
  const users = db.collection('users')
  const media = db.collection('media')
  const saveProfileThumbnail = async (profile, network, owner) => {
    if (!profile.thumbnail)
      return {
        imageWarning:
          'Profile details loaded, but no profile image was available. Upload a cover image manually.',
      }
    try {
      const image =
        network === 'youtube'
          ? await youtubeThumbnail(profile.thumbnail)
          : await socialThumbnail(profile.thumbnail)
      const result = await media.insertOne({
        owner,
        mime: image.mime,
        bytes: image.bytes,
        purpose: 'listing-cover',
        createdAt: date(),
      })
      return { cover: result.insertedId }
    } catch (error) {
      if (!error.status) throw error
      return {
        imageWarning:
          'Profile details loaded, but the profile image could not be fetched. Upload a cover image manually.',
      }
    }
  }
  router.get('/listings', async (req, res) => {
    const config = await settings()
    const where = {
      platform: { $in: config.enabledPlatforms },
      status: req.query.status === 'sold' ? 'sold' : 'live',
    }
    if (req.query.platform)
      where.platform = {
        $in: config.enabledPlatforms.filter(
          (value) => value === platform.parse(req.query.platform),
        ),
      }
    const query =
      typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 80) : ''
    if (query) where.title = { $regex: escapeRegex(query), $options: 'i' }
    if (typeof req.query.category === 'string')
      where.category = req.query.category
    if (
      ['monetized', 'eligible', 'not_monetized', 'rejected'].includes(
        req.query.monetization,
      )
    )
      where.monetization = req.query.monetization
    if (req.query.verifiedOnly === '1') where.verifiedSeller = true
    if (req.query.minAge) where.channelAge = { $gte: cents(req.query.minAge) }
    if (
      typeof req.query.country === 'string' &&
      /^[A-Z]{2}$/.test(req.query.country)
    )
      where.audienceCountry = req.query.country
    if (typeof req.query.language === 'string' && req.query.language.trim())
      where.language = {
        $regex: '^' + escapeRegex(req.query.language.trim().slice(0, 30)) + '$',
        $options: 'i',
      }
    const constraints = {
      price: ['min', 'max'],
      audience: ['minAudience', 'maxAudience'],
      revenue: ['minRevenue', 'maxRevenue'],
    }
    for (const [field, [min, max]] of Object.entries(constraints)) {
      if (req.query[min] !== undefined || req.query[max] !== undefined)
        where[field] = {
          $gte: cents(req.query[min]),
          $lte: cents(req.query[max], 1000000000),
        }
    }
    const page = Math.min(100000, Math.max(1, cents(req.query.page, 1)))
    const sort = {
      latest: { createdAt: -1 },
      price_asc: { price: 1 },
      price_desc: { price: -1 },
      audience: { audience: -1 },
    }[req.query.sort] || { createdAt: -1 }
    const now = date()
    const activeBump = {
      $and: [
        { $eq: ['$status', 'live'] },
        { $eq: ['$promoted', false] },
        { $gt: ['$bumpedUntil', now] },
      ],
    }
    const [result] = await listings
      .aggregate([
        { $match: where },
        {
          $facet: {
            rows: [
              { $project: listProjection },
              {
                $addFields: {
                  promoted: {
                    $or: ['$featured', { $gt: ['$pinnedUntil', now] }],
                  },
                },
              },
              {
                $addFields: {
                  bumped: activeBump,
                  bumpOrder: { $cond: [activeBump, '$bumpedAt', null] },
                },
              },
              {
                $sort: {
                  promoted: -1,
                  bumped: -1,
                  bumpOrder: -1,
                  ...sort,
                  _id: 1,
                },
              },
              { $skip: (page - 1) * 12 },
              { $limit: 12 },
            ],
            total: [{ $count: 'count' }],
          },
        },
      ])
      .toArray()
    res.json({
      items: result.rows,
      total: result.total[0]?.count || 0,
      page,
      pageSize: 12,
    })
  })
  router.get('/listings/:id', async (req, res) => {
    const listing = await required(listings, { _id: id(req.params.id) })
    const publicStatus =
      ['live', 'reserved', 'sold'].includes(listing.status) &&
      (await settings()).enabledPlatforms.includes(listing.platform)
    if (
      !publicStatus &&
      !same(listing.owner, req.user?._id) &&
      !['admin', 'moderator'].includes(req.user?.role)
    )
      throw bad('Listing not found.', 404)
    if (publicStatus && !same(listing.owner, req.user?._id))
      await listings.updateOne(
        { _id: listing._id },
        { $inc: { listingViews: 1 } },
      )
    const seller = await required(users, { _id: listing.owner })
    const { proof, reviewNote, demoOnly, notifyListingUpdates, ...safe } =
      listing
    const canReview =
      same(listing.owner, req.user?._id) ||
      ['admin', 'moderator'].includes(req.user?.role)
    res.json({
      ...safe,
      demoOnly: Boolean(demoOnly),
      listingViews:
        (safe.listingViews || 0) +
        (publicStatus && !same(listing.owner, req.user?._id) ? 1 : 0),
      ...(canReview ? { proof, reviewNote, notifyListingUpdates } : {}),
      seller: publicUser(seller),
      dealModes: sellerModes(seller),
    })
  })
  router.get('/market-overview', async (_req, res) => {
    const [available, sold, summary, reviews] = await Promise.all([
      listings.countDocuments({ status: 'live', demoOnly: { $ne: true } }),
      db.collection('deals').countDocuments({ status: 'complete' }),
      db
        .collection('reviews')
        .aggregate([
          {
            $group: {
              _id: null,
              count: { $sum: 1 },
              rating: { $avg: '$rating' },
            },
          },
        ])
        .next(),
      db
        .collection('reviews')
        .find({}, { projection: { listing: 1, rating: 1, comment: 1 } })
        .sort({ createdAt: -1 })
        .limit(6)
        .toArray(),
    ])
    res.json({
      available,
      sold,
      rating: summary?.rating || 0,
      reviewsCount: summary?.count || 0,
      reviews,
    })
  })
  router.get('/top-sellers', async (req, res) => {
    const sort =
      req.query.sort === 'volume'
        ? { volume: -1, completed: -1 }
        : { completed: -1, volume: -1 }
    const rows = await db
      .collection('deals')
      .aggregate([
        { $match: { status: 'complete' } },
        {
          $group: {
            _id: '$seller',
            completed: { $sum: 1 },
            volume: { $sum: '$price' },
          },
        },
        { $sort: { ...sort, _id: 1 } },
        {
          $lookup: {
            from: 'users',
            localField: '_id',
            foreignField: '_id',
            as: 'seller',
          },
        },
        { $unwind: '$seller' },
        {
          $match: {
            'seller.blocked': { $ne: true },
            ...(req.query.verified === '1' ? { 'seller.kyc': 'verified' } : {}),
          },
        },
        { $limit: 100 },
        {
          $lookup: {
            from: 'reviews', let: { sellerId: '$_id' },
            pipeline: [
              { $match: { $expr: { $eq: ['$seller', '$$sellerId'] } } },
              { $group: { _id: null, count: { $sum: 1 }, average: { $avg: '$rating' } } },
            ], as: 'reviewStats',
          },
        },
        {
          $lookup: {
            from: 'listings', let: { sellerId: '$_id' },
            pipeline: [
              { $match: { status: 'live', $expr: { $eq: ['$owner', '$$sellerId'] } } },
              { $sort: { createdAt: -1 } },
              { $facet: { count: [{ $count: 'value' }], items: [{ $limit: 2 }, { $project: { title: 1, price: 1 } }] } },
            ], as: 'listingStats',
          },
        },
        {
          $project: {
            completed: 1,
            volume: 1,
            reviewStats: 1,
            listingStats: 1,
            'seller._id': 1,
            'seller.name': 1,
            'seller.username': 1,
            'seller.avatar': 1,
            'seller.kyc': 1,
            'seller.tier': 1,
            'seller.premiumUntil': 1,
            'seller.resellerUntil': 1,
            'seller.lastSeenAt': 1,
          },
        },
      ])
      .toArray()
    res.json(rows.map((row) => ({ ...row, seller: publicUser(row.seller) })))
  })
  router.get('/seller/:id', async (req, res) => {
    const seller = await required(users, {
      ...(/^[a-f\d]{24}$/i.test(req.params.id)
        ? { _id: id(req.params.id) }
        : { username: req.params.id.toLowerCase() }),
      ...(!['admin', 'moderator'].includes(req.user?.role)
        ? { blocked: { $ne: true }, role: { $nin: ['admin', 'moderator'] } }
        : {}),
    })
    const config = await settings()
    const pageSize = 12
    const page = Math.min(100000, Math.max(1, cents(req.query.page, 1)))
    const listingFilter = {
      owner: seller._id,
      status: 'live',
      platform: { $in: config.enabledPlatforms },
    }
    const selectedPlatform =
      req.query.platform === undefined ? null : platform.parse(req.query.platform)
    const rowsFilter = selectedPlatform
      ? {
          ...listingFilter,
          platform: {
            $in: config.enabledPlatforms.filter(
              (value) => value === selectedPlatform,
            ),
          },
        }
      : listingFilter
    const [rows, platformRows, stats, ratingSummary, reviews] =
      await Promise.all([
        listings
          .find(rowsFilter, { projection: listProjection })
          .sort({ createdAt: -1 })
          .skip((page - 1) * pageSize)
          .limit(pageSize)
          .toArray(),
        listings
          .aggregate([
            { $match: listingFilter },
            { $group: { _id: '$platform', count: { $sum: 1 } } },
          ])
          .toArray(),
        db
          .collection('deals')
          .aggregate([
            { $match: { seller: seller._id, status: 'complete' } },
            {
              $group: {
                _id: null,
                completed: { $sum: 1 },
                volume: { $sum: '$price' },
              },
            },
          ])
          .next(),
        db
          .collection('reviews')
          .aggregate([
            { $match: { seller: seller._id } },
            {
              $group: {
                _id: null,
                count: { $sum: 1 },
                average: { $avg: '$rating' },
              },
            },
          ])
          .next(),
        db
          .collection('reviews')
          .aggregate([
            { $match: { seller: seller._id } },
            { $sort: { createdAt: -1 } },
            { $limit: 20 },
            { $lookup: { from: 'deals', localField: 'deal', foreignField: '_id', as: 'matchedDeal' } },
            { $set: { amount: { $arrayElemAt: ['$matchedDeal.price', 0] } } },
            { $project: { buyer: 0, deal: 0, matchedDeal: 0 } },
          ])
          .toArray(),
      ])
    const platformCounts = Object.fromEntries(
      platformRows.map(({ _id: network, count }) => [network, count]),
    )
    const totalListings = Object.values(platformCounts).reduce(
      (total, count) => total + count,
      0,
    )
    const total = selectedPlatform
      ? platformCounts[selectedPlatform] || 0
      : totalListings
    res.json({
      seller: {
        ...publicUser(seller),
        joinedAt: seller.createdAt || null,
      },
      items: rows,
      stats: {
        completed: stats?.completed || 0,
        volume: stats?.volume || 0,
        listings: totalListings,
      },
      reviewSummary: {
        average: ratingSummary?.average || 0,
        count: ratingSummary?.count || 0,
      },
      reviews,
      platformCounts,
      total,
      page,
      pageSize,
    })
  })
  router.get('/media/:id', async (req, res) => {
    const file = await required(media, { _id: id(req.params.id) })
    const site = await settings()
    const siteAsset = [site.logo, site.heroImage].includes(req.params.id)
    const owner = same(req.user?._id, file.owner)
    if (file.purpose?.startsWith('identity')) {
      if (
        file.purpose === 'identity'
          ? req.user?.role !== 'admin'
          : !owner && req.user?.role !== 'admin'
      )
        throw bad('Image not found.', 404)
      return res
        .type(file.mime)
        .set('Cache-Control', 'private, no-store')
        .send(file.bytes.buffer)
    }
    if (file.purpose?.startsWith('deposit')) {
      if (!owner && req.user?.role !== 'admin')
        throw bad('Image not found.', 404)
      return res
        .type(file.mime)
        .set('Cache-Control', 'private, no-store')
        .send(file.bytes.buffer)
    }
    const reviewer = ['admin', 'moderator'].includes(req.user?.role)
    const publicListing =
      !owner &&
      !reviewer &&
      (await listings.findOne(
        {
          status: { $in: ['live', 'reserved', 'sold'] },
          platform: { $in: site.enabledPlatforms },
          $or: [{ cover: req.params.id }, { screenshots: req.params.id }],
        },
        { projection: { _id: 1 } },
      ))
    const avatar =
      !owner &&
      !reviewer &&
      !publicListing &&
      (await users.findOne(
        { avatar: req.params.id, blocked: { $ne: true } },
        { projection: { _id: 1 } },
      ))
    const dealListing = !owner && !reviewer && !publicListing && !avatar && req.user &&
      await listings.findOne(
        { cover: req.params.id },
        { projection: { _id: 1 } },
      )
    const dealParticipant = dealListing && await db.collection('deals').findOne(
      { listing: dealListing._id, $or: [{ buyer: req.user._id }, { seller: req.user._id }] },
      { projection: { _id: 1 } },
    )
    const message =
      !owner &&
      !reviewer &&
      !publicListing &&
      !avatar &&
      req.user &&
      (await db
        .collection('messages')
        .findOne({ image: req.params.id }, { projection: { thread: 1 } }))
    const participant =
      message &&
      (await db
        .collection('threads')
        .findOne(
          { _id: message.thread, members: req.user._id },
          { projection: { _id: 1 } },
        ))
    if (
      !siteAsset &&
      !owner &&
      !reviewer &&
      !publicListing &&
      !avatar &&
      !dealParticipant &&
      !participant
    )
      throw bad('Image not found.', 404)
    res
      .type(file.mime)
      .set('Cache-Control', 'private, no-store')
      .send(file.bytes.buffer)
  })
  router.post('/media', signedIn, upload.single('file'), async (req, res) => {
    const purpose = req.body?.purpose || 'general'
    if (!['general', 'identity', 'deposit'].includes(purpose))
      throw bad('Invalid upload purpose.')
    const buffer = req.file?.buffer
    const mime =
      buffer &&
      (buffer.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
        ? 'image/png'
        : buffer.subarray(0, 3).toString('hex') === 'ffd8ff'
          ? 'image/jpeg'
          : buffer.subarray(0, 4).toString() === 'RIFF' &&
              buffer.subarray(8, 12).toString() === 'WEBP'
            ? 'image/webp'
            : null)
    if (!mime) throw bad('Upload a PNG, JPEG or WebP image.')
    const since = new Date(Date.now() - 3600000)
    if (
      (await media.countDocuments(
        { owner: req.user._id, createdAt: { $gte: since } },
        { limit: 30 },
      )) >= 30
    )
      throw bad('Hourly upload limit reached.', 429)
    const result = await media.insertOne({
      owner: req.user._id,
      mime,
      bytes: buffer,
      ...(purpose === 'identity'
        ? {
            purpose: 'identity-upload',
            expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
          }
        : purpose === 'deposit'
          ? {
              purpose: 'deposit-upload',
              expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
            }
        : {}),
      createdAt: date(),
    })
    res.status(201).json({ _id: result.insertedId })
  })
  router.post('/lookup', signedIn, async (req, res) => {
    const input = json(
      z.object({
        url: z.string().max(500),
        platform: platform.default('youtube'),
      }),
      req.body,
    )
    const url = channelUrl(input.url, input.platform)
    const profile =
      input.platform === 'youtube'
        ? await youtubeProfile(url)
        : await apifyProfile(input.platform, url)
    const { description, bio, thumbnail, ...publicInfo } = profile
    const liveBio = bio ?? description ?? ''
    const image = await saveProfileThumbnail(
      { thumbnail },
      input.platform,
      req.user._id,
    )
    res.json({
      ...publicInfo,
      bio: liveBio,
      ...image,
    })
  })
  router.post(
    '/my/listings/:id/verify-profile',
    signedIn,
    async (req, res) => {
      const input = json(z.object({ url: z.string().max(500) }), req.body)
      const listing = await required(listings, {
        _id: id(req.params.id),
        owner: req.user._id,
      })
      if (
        !['draft', 'rejected', 'hidden', 'live', 'pending'].includes(
          listing.status,
        )
      )
        throw bad('This listing cannot be verified in its current state.', 409)
      const url = channelUrl(input.url, listing.platform)
      const profile =
        listing.platform === 'youtube'
          ? await youtubeProfile(url)
          : await apifyProfile(listing.platform, url)
      const liveBio = profile.bio ?? profile.description ?? ''
      const image = await saveProfileThumbnail(
        profile,
        listing.platform,
        req.user._id,
      )
      res.json({
        matchesProof: liveBio.includes(listing.proof),
        bio: liveBio,
        title: profile.title,
        audience: profile.audience,
        videos: profile.videos,
        ...image,
      })
    },
  )
  router.get('/my/listings', signedIn, async (req, res) => {
    const page = Math.max(1, Math.min(100000, cents(req.query.page, 1)))
    const filter = { owner: req.user._id }
    const [items, total, user] = await Promise.all([
      listings
        .find(filter, {
          projection: { ...listProjection, reviewNote: 1, proof: 1 },
        })
        .sort({ createdAt: -1, _id: 1 })
        .skip((page - 1) * 24)
        .limit(24)
        .toArray(),
      listings.countDocuments(filter),
      users.findOne(
        { _id: req.user._id },
        { projection: { lastListingBumpAt: 1 } },
      ),
    ])
    const nextBumpAt = user?.lastListingBumpAt
      ? new Date(+user.lastListingBumpAt + days(7))
      : null
    res.json({
      items,
      total,
      page,
      pageSize: 24,
      nextBumpAt:
        nextBumpAt && nextBumpAt.getTime() > Date.now() ? nextBumpAt : null,
    })
  })
  router.post('/my/import', signedIn, async (req, res) => {
    const { rows } = json(
      z.object({
        rows: z
          .array(
            z.object({
              platform,
              url: z.string().max(500),
              title: text(90, 3),
              category: text(30),
              price: money,
            }),
          )
          .min(1)
          .max(25),
      }),
      req.body,
    )
    const config = await settings()
    const results = []
    for (const input of rows) {
      try {
        requireClean(input.title)
        if (!config.enabledPlatforms.includes(input.platform))
          throw bad('Platform unavailable.')
        if (!config.categories.includes(input.category))
          throw bad('Choose an available category.')
        const url = channelUrl(input.url, input.platform)
        const key = url.toLowerCase()
        const filter = { owner: req.user._id, importKey: key }
        let row = await listings.findOne(filter)
        const existing = Boolean(row)
        if (!row) {
          row = await listings.findOneAndUpdate(
            filter,
            {
              $setOnInsert: {
                ...input,
                url,
                proof: 'ACC-' + code(5).toUpperCase(),
                status: 'draft',
                createdAt: date(),
              },
            },
            { upsert: true, returnDocument: 'after' },
          )
        }
        results.push({ title: input.title, id: row._id, existing })
      } catch (error) {
        if (error.code === 11000) {
          results.push({
            title: input.title,
            error: 'This profile was already imported.',
          })
          continue
        }
        if (!error.status) throw error
        results.push({ title: input.title, error: error.message })
      }
    }
    res.json(results)
  })
  router.post('/my/listings', signedIn, async (req, res) => {
    const selected = platform.parse(req.body.platform)
    if (!(await settings()).enabledPlatforms.includes(selected))
      throw bad('This platform is temporarily unavailable.')
    const result = await listings.insertOne({
      owner: req.user._id,
      platform: selected,
      proof: 'ACC-' + code(5).toUpperCase(),
      status: 'draft',
      createdAt: date(),
    })
    res.status(201).json(await required(listings, { _id: result.insertedId }))
  })
  router.put(
    '/my/listings/:id',
    signedIn,
    async (req, res) => {
      const input = json(assetFields, req.body)
      const config = await settings()
      const listing = await required(listings, {
        _id: id(req.params.id),
        owner: req.user._id,
      })
      if (
        !['draft', 'rejected', 'hidden', 'live', 'pending'].includes(
          listing.status,
        )
      )
        throw bad('This listing cannot be edited in its current state.', 409)
      if (
        input.platform !== listing.platform ||
        !config.enabledPlatforms.includes(input.platform)
      )
        throw bad('This platform is unavailable.')
      if (!config.categories.includes(input.category))
        throw bad('Select an available category.')
      input.url = channelUrl(input.url, input.platform)
      const liveProfile =
        input.platform === 'youtube'
          ? await youtubeProfile(input.url)
          : await apifyProfile(input.platform, input.url)
      const liveBio = liveProfile.bio ?? liveProfile.description ?? ''
      if (!liveBio.includes(listing.proof))
        throw bad(
          'The verification code was not found in the current public profile bio.',
          409,
        )
      input.title = liveProfile.title.slice(0, 90)
      input.audience = liveProfile.audience
      input.videos = liveProfile.videos
      const verification =
        input.platform === 'youtube' ? 'youtube_api' : 'apify_api'
      const claimKey = input.url.toLowerCase()
      if (
        await listings.findOne({
          _id: { $ne: listing._id },
          claimKey,
          status: { $in: ['pending', 'live', 'reserved'] },
        })
      )
        throw bad('This profile already has an active listing.', 409)
      requireClean(input.description)
      requireClean(input.title)
      const uploads = [
        ...new Set([
          ...input.screenshots,
          ...(input.cover ? [input.cover] : []),
        ]),
      ]
      if (
        uploads.length &&
        (await media.countDocuments({
          _id: { $in: uploads.map(id) },
          owner: req.user._id,
          purpose: { $nin: ['identity', 'identity-upload'] },
        })) !== uploads.length
      )
        throw bad('One or more attachments are unavailable.')
      const next = await listings.findOneAndUpdate(
        { _id: listing._id, status: listing.status },
        {
          $set: {
            ...input,
            cover: input.cover || null,
            claimKey,
            status: 'pending',
            verification,
            verifiedAt: null,
            updatedAt: date(),
            reviewNote: '',
          },
        },
        { returnDocument: 'after' },
      )
      if (!next) throw bad('Listing changed. Reload and try again.', 409)
      res.json(next)
    },
  )
  router.post('/my/listings/:id/hide', signedIn, async (req, res) => {
    const result = await listings.updateOne(
      {
        _id: id(req.params.id),
        owner: req.user._id,
        status: { $in: ['live', 'pending'] },
      },
      { $set: { status: 'hidden', updatedAt: date() } },
    )
    if (!result.modifiedCount) throw bad('Listing cannot be hidden.', 409)
    res.json({ ok: true })
  })
  router.get('/wishlist', signedIn, async (req, res) => {
    const favorites = await db
      .collection('favorites')
      .find({ user: req.user._id })
      .sort({ createdAt: -1 })
      .limit(100)
      .toArray()
    const rows = await listings
      .find(
        {
          _id: { $in: favorites.map((row) => row.listing) },
          status: { $in: ['live', 'sold'] },
          platform: { $in: (await settings()).enabledPlatforms },
        },
        { projection: listProjection },
      )
      .toArray()
    res.json(
      favorites
        .map((item) => rows.find((row) => same(row._id, item.listing)))
        .filter(Boolean),
    )
  })
  router.put('/wishlist/:id', signedIn, async (req, res) => {
    const listing = id(req.params.id)
    const save = z.boolean().parse(req.body.saved)
    const favorites = db.collection('favorites')
    if (save) {
      await required(listings, {
        _id: listing,
        status: 'live',
        platform: { $in: (await settings()).enabledPlatforms },
      })
      await favorites.updateOne(
        { user: req.user._id, listing },
        { $setOnInsert: { createdAt: date() } },
        { upsert: true },
      )
    } else await favorites.deleteOne({ user: req.user._id, listing })
    res.json({ saved: save })
  })
  router.post('/listings/:id/report', signedIn, async (req, res) => {
    const listing = await required(listings, {
      _id: id(req.params.id),
      status: { $in: ['live', 'reserved', 'sold'] },
    })
    const reason = text(600, 5).parse(req.body.reason)
    await db
      .collection('reports')
      .updateOne(
        { listing: listing._id, user: req.user._id },
        { $setOnInsert: { status: 'open', reason, createdAt: date() } },
        { upsert: true },
      )
    res.json({ ok: true })
  })
  return router
}
