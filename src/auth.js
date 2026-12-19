import { Router } from 'express'
import { randomInt } from 'node:crypto'
import rateLimit from 'express-rate-limit'
import { ObjectId } from 'mongodb'
import { z } from 'zod'
import { mail, sendEmail } from './mail.js'
import {
  bad,
  apiOrigin,
  checkPassword,
  code,
  cookie,
  date,
  days,
  demo,
  digest,
  email,
  env,
  hashPassword,
  json,
  me,
  origin,
  password,
  required,
  same,
  text,
} from './core.js'

const attempts = rateLimit({
  windowMs: 600000,
  limit: 20,
  message: { error: 'Too many attempts. Try again in a few minutes.' },
})
function present(res, token, user) {
  res.cookie('accswap_session', token, cookie).json(me(user))
}

export const googleReady = () =>
  Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET)

export function oauthDestination(value) {
  if (
    typeof value !== 'string' ||
    !value.startsWith('/') ||
    value.startsWith('//') ||
    /[\u0000-\u001f\u007f\\]/.test(value)
  )
    return '/app'
  const url = new URL(value, origin)
  return url.origin === new URL(origin).origin && !url.pathname.startsWith('//')
    ? url.pathname + url.search + url.hash
    : '/app'
}

export function authentication(db) {
  return async (req, _res, next) => {
    const token = req.cookies.accswap_session
    if (typeof token === 'string' && /^[a-f\d]{64}$/.test(token)) {
      const session = await db
        .collection('sessions')
        .findOne({ _id: digest(token), expiresAt: { $gt: date() } })
      if (session) {
        req.user = await db
          .collection('users')
          .findOne({ _id: session.user, blocked: { $ne: true } })
        if (req.user) {
          const lastSeenAt = date()
          await db.collection('users').updateOne(
            { _id: req.user._id },
            { $set: { lastSeenAt } },
          )
          req.user.lastSeenAt = lastSeenAt
        }
      }
    }
    next()
  }
}
export function signedIn(req, _res, next) {
  if (!req.user) throw bad('Sign in to continue.', 401)
  next()
}
export function adminOnly(req, _res, next) {
  if (!['admin', 'moderator'].includes(req.user?.role))
    throw bad('Admin access required.', 403)
  next()
}
export function ownerOnly(req, _res, next) {
  if (req.user?.role !== 'admin') throw bad('Full admin access required.', 403)
  next()
}

export function authRoutes(db, client) {
  const router = Router()
  const users = db.collection('users')
  const sessions = db.collection('sessions')
  const tokens = db.collection('tokens')
  const frontendRedirect = (path) => new URL(path, origin).toString()
  const emailVerificationRequired =
    env.EMAIL_VERIFICATION_REQUIRED !== 'false'
  const send = (to, subject, content) => {
    if (!mail || !env.MAIL_FROM)
      throw bad('Email delivery is unavailable.', 503)
    return sendEmail({ to, subject, ...content })
  }
  async function signIn(res, user, redirect) {
    const token = code(32)
    await sessions.insertOne({
      _id: digest(token),
      user: user._id,
      expiresAt: new Date(Date.now() + days(14)),
    })
    const lastSeenAt = date()
    await users.updateOne(
      { _id: user._id },
      { $set: { lastSeenAt } },
    )
    user.lastSeenAt = lastSeenAt
    if (redirect)
      return res
        .cookie('accswap_session', token, cookie)
        .redirect(303, redirect)
    present(res, token, user)
  }
  async function sendLink(user, kind) {
    const otpId = 'otp:' + kind + ':' + user._id
    const recent = await tokens.findOne({
      _id: otpId,
      issuedAt: { $gt: new Date(Date.now() - 60000) },
    })
    if (recent) return
    const token = code(32)
    const otp = String(randomInt(0, 100000000)).padStart(8, '0')
    const hashedOtp = await hashPassword(otp)
    const now = date()
    await tokens.updateOne(
      { _id: otpId },
      {
        $set: {
          kind,
          user: user._id,
          attempts: 0,
          secret: hashedOtp,
          issuedAt: now,
          expiresAt: new Date(+now + 900000),
        },
      },
      { upsert: true },
    )
    await tokens.insertOne({
      _id: digest(token),
      kind,
      user: user._id,
      expiresAt: new Date(+now + 3600000),
    })
    const url = new URL('/auth', origin)
    url.searchParams.set(kind === 'verify' ? 'verify' : 'reset', token)
    const verification = kind === 'verify'
    try {
      await send(
        user.email,
        verification
          ? 'Verify your Accswap email'
          : 'Reset your Accswap password',
        {
          intro: verification
            ? 'Welcome to Accswap. Confirm your email address to finish setting up your account.'
            : 'We received a request to reset the password for your Accswap account.',
          code: otp,
          actionUrl: url.href,
          actionLabel: verification ? 'Verify email address' : 'Reset password',
          note: verification
            ? 'Your code expires in 15 minutes and this link expires in 1 hour. If you did not create an Accswap account, you can safely ignore this email.'
            : 'Your code expires in 15 minutes and this link expires in 1 hour. If you did not request a password reset, you can safely ignore this email; your password will remain unchanged.',
        },
      )
    } catch (error) {
      await Promise.all([
        tokens.deleteOne({ _id: otpId, secret: hashedOtp }),
        tokens.deleteOne({ _id: digest(token) }),
      ])
      throw error
    }
  }
  async function login(req, res, staffOnly = false) {
    const input = json(
      z.object({ email, password: z.string().min(1).max(128) }),
      req.body,
    )
    const user = await users.findOne({ email: input.email })
    if (!(await checkPassword(input.password, user?.password)) || user.blocked)
      throw bad('Invalid email or password.', 401)
    if (staffOnly && !['admin', 'moderator'].includes(user.role))
      throw bad('Invalid email or password.', 401)
    if (emailVerificationRequired && !user.verified)
      throw bad('Verify your email before signing in.', 403)
    await signIn(res, user)
  }
  async function applyRecovery(user, kind, update, session) {
    const result = await users.updateOne(
      { _id: user, blocked: { $ne: true } },
      { $set: update },
      { session },
    )
    if (!result.matchedCount) throw bad('This recovery request is unavailable.')
    await tokens.deleteMany({ user, kind }, { session })
    if (kind === 'reset') await sessions.deleteMany({ user }, { session })
  }
  router.get('/me', (req, res) => res.json(req.user ? me(req.user) : null))
  router.use(attempts)
  router.post('/google', async (req, res) => {
    if (!googleReady()) throw bad('Google sign-in is unavailable.', 503)
    const state = code(32)
    const verifier = code(40)
    const input = json(
      z.object({
        agreed: z.literal(true),
        next: z.string().max(300).optional(),
        referral: z.string().max(32).optional(),
        link: z.boolean().optional(),
      }),
      req.body,
    )
    if (input.link && !req.user)
      throw bad('Sign in to link a Google account.', 401)
    const next = input.link
      ? '/app/settings/security'
      : oauthDestination(input.next)
    await tokens.insertOne({
      _id: digest(state),
      kind: 'google',
      next,
      referral: input.referral || '',
      verifier,
      ...(input.link ? { linkedUser: req.user._id } : {}),
      expiresAt: new Date(Date.now() + 600000),
    })
    res.cookie('accswap_oauth', state, { ...cookie, maxAge: 600000 })
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth')
    url.search = new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      redirect_uri: apiOrigin + '/api/auth/google/callback',
      response_type: 'code',
      scope: 'openid email profile',
      state,
      code_challenge: Buffer.from(digest(verifier), 'hex').toString(
        'base64url',
      ),
      code_challenge_method: 'S256',
    }).toString()
    res.json({ url: url.toString() })
  })
  router.get('/google/callback', async (req, res) => {
    const state = req.cookies.accswap_oauth
    res.clearCookie('accswap_oauth', { ...cookie, maxAge: undefined })
    try {
      if (
        !googleReady() ||
        typeof state !== 'string' ||
        req.query.state !== state ||
        typeof req.query.code !== 'string'
      )
        throw bad('Google authorization was cancelled or expired.')
      const token = await tokens.findOneAndDelete({
        _id: digest(state),
        kind: 'google',
        expiresAt: { $gt: date() },
      })
      if (
        !token ||
        (token.linkedUser && !same(token.linkedUser, req.user?._id))
      )
        throw bad('Google authorization expired.')
      const response = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        signal: AbortSignal.timeout(8000),
        body: new URLSearchParams({
          code: req.query.code,
          code_verifier: token.verifier,
          client_id: env.GOOGLE_CLIENT_ID,
          client_secret: env.GOOGLE_CLIENT_SECRET,
          redirect_uri: apiOrigin + '/api/auth/google/callback',
          grant_type: 'authorization_code',
        }),
      })
      if (!response.ok) {
        const providerError = await response.json().catch(() => ({}))
        const reason = [providerError.error, providerError.error_description]
          .filter(Boolean)
          .join(': ')
        throw bad(
          'Google sign-in could not be completed' +
            (reason ? ' (' + reason + ')' : '.')
        )
      }
      const result = await response.json()
      const profile = await fetch(
        'https://openidconnect.googleapis.com/v1/userinfo',
        {
          signal: AbortSignal.timeout(8000),
          headers: { Authorization: 'Bearer ' + result.access_token },
        },
      )
      if (!profile.ok) throw bad('Google profile is temporarily unavailable.')
      const info = await profile.json()
      const address = email.parse(info.email)
      if (
        info.email_verified !== true ||
        typeof info.sub !== 'string' ||
        !info.sub
      )
        throw bad('Google did not return a verified account.')
      if (token.linkedUser) {
        if (!req.user.verified || address !== req.user.email)
          return res.redirect(
            303,
            frontendRedirect('/app/settings/security?oauth=account-mismatch'),
          )
        const result = await users
          .updateOne(
            {
              _id: token.linkedUser,
              $or: [{ googleSub: { $exists: false } }, { googleSub: info.sub }],
            },
            { $set: { googleSub: info.sub } },
          )
          .catch((error) => {
            if (error.code === 11000) return { matchedCount: 0 }
            throw error
          })
        const destination = new URL(token.next, origin)
        destination.searchParams.set(
          'oauth',
          result.matchedCount ? 'linked' : 'already-linked',
        )
        return res.redirect(303, destination.toString())
      }
      let user = await users.findOne({ googleSub: info.sub })
      if (!user) {
        if (await users.findOne({ email: address }))
          return res.redirect(
            303,
            frontendRedirect('/auth?oauth=existing'),
          )
        const referrer = token.referral
          ? await users.findOne({ referralCode: token.referral })
          : null
        user = {
          _id: new ObjectId(),
          googleSub: info.sub,
          email: address,
          name:
            typeof info.name === 'string' && info.name.trim()
              ? info.name.trim().slice(0, 70)
              : 'Accswap Member',
          username: 'creator_' + code(6),
          verified: true,
          role: 'user',
          kyc: 'unverified',
          tier: 'standard',
          createdAt: date(),
          termsAcceptedAt: date(),
          referralCode: code(5),
          referrer: referrer?._id || null,
        }
        await users.insertOne(user)
      }
      if (user.blocked) throw bad('Account access is suspended.')
      return signIn(res, user, frontendRedirect(token.next))
    } catch (error) {
      // Keep provider details out of the browser, but retain a diagnostic in
      // the server log for misconfigured OAuth credentials/callbacks.
      console.error('Google OAuth callback failed:', error.message)
      res.redirect(303, frontendRedirect('/auth?oauth=failed'))
    }
  })
  router.post('/register', async (req, res) => {
    if (
      !demo &&
      emailVerificationRequired &&
      (!mail || !env.MAIL_FROM)
    )
      throw bad(
        'Sign-up is unavailable while email verification is being configured.',
        503,
      )
    const input = json(
      z.object({
        email,
        password,
        agreed: z.literal(true),
        name: text(70, 2),
        username: z
          .string()
          .trim()
          .toLowerCase()
          .regex(/^[a-z0-9_]{3,25}$/),
        referral: z.string().max(32).optional(),
      }),
      req.body,
    )
    const existing = await users.findOne({
      $or: [{ email: input.email }, { username: input.username }],
    })
    if (existing)
      throw bad('That email or username is already registered.', 409)
    const referrer = input.referral
      ? await users.findOne({ referralCode: input.referral })
      : null
    const user = {
      _id: new ObjectId(),
      email: input.email,
      name: input.name,
      username: input.username,
      password: await hashPassword(input.password),
      termsAcceptedAt: date(),
      role: 'user',
      tier: 'standard',
      kyc: 'unverified',
      verified: demo,
      referralCode: code(5),
      referrer: referrer?._id || null,
      createdAt: date(),
    }
    await users.insertOne(user)
    if (demo || !emailVerificationRequired) return signIn(res, user)
    await sendLink(user, 'verify')
    res.status(201).json({ pending: true })
  })
  router.post('/login', (req, res) => login(req, res))
  router.post('/admin/login', (req, res) => login(req, res, true))
  router.post('/logout', async (req, res) => {
    if (typeof req.cookies.accswap_session === 'string') {
      await sessions.deleteOne({ _id: digest(req.cookies.accswap_session) })
    }
    res
      .clearCookie('accswap_session', { ...cookie, maxAge: undefined })
      .json({ ok: true })
  })
  router.post('/link', async (req, res) => {
    const input = json(
      z.object({ email, kind: z.enum(['verify', 'reset']) }),
      req.body,
    )
    const user = await users.findOne({
      email: input.email,
      blocked: { $ne: true },
    })
    if (
      user &&
      (input.kind === 'reset'
        ? user.verified || !emailVerificationRequired
        : !user.verified) &&
      !demo
    )
      await sendLink(user, input.kind)
    res.json({ ok: true })
  })
  router.post('/code', async (req, res) => {
    const input = json(
      z.object({
        email,
        kind: z.enum(['verify', 'reset']),
        code: z.string().regex(/^\d{8}$/),
        password: password.optional(),
      }),
      req.body,
    )
    if (input.kind === 'reset' && !input.password)
      throw bad('Choose a new password.')
    const user = await users.findOne({
      email: input.email,
      blocked: { $ne: true },
    })
    const otpId = 'otp:' + input.kind + ':' + user?._id
    const token = user
      ? await tokens.findOneAndUpdate(
          { _id: otpId, expiresAt: { $gt: date() }, attempts: { $lt: 5 } },
          { $inc: { attempts: 1 } },
          { returnDocument: 'after' },
        )
      : null
    if (!(await checkPassword(input.code, token?.secret)))
      throw bad('This code is invalid or expired. Request a new code.')
    const update =
      input.kind === 'verify'
        ? { verified: true }
        : { password: await hashPassword(input.password) }
    await client.withSession((session) =>
      session.withTransaction(async () => {
        const consumed = await tokens.findOneAndDelete(
          { _id: otpId, secret: token.secret, expiresAt: { $gt: date() } },
          { session },
        )
        if (!consumed) throw bad('This code has already been used.')
        await applyRecovery(user._id, input.kind, update, session)
      }),
    )
    res.json({ ok: true })
  })
  router.post('/redeem', async (req, res) => {
    const input = json(
      z.object({
        token: z.string().regex(/^[a-f\d]{64}$/),
        kind: z.enum(['verify', 'reset']),
        password: password.optional(),
      }),
      req.body,
    )
    if (input.kind === 'reset' && !input.password)
      throw bad('Choose a new password.')
    const update =
      input.kind === 'verify'
        ? { verified: true }
        : { password: await hashPassword(input.password) }
    await client.withSession((session) =>
      session.withTransaction(async () => {
        const token = await tokens.findOneAndDelete(
          {
            _id: digest(input.token),
            kind: input.kind,
            expiresAt: { $gt: date() },
          },
          { session },
        )
        if (!token) throw bad('This link is invalid or expired.')
        await applyRecovery(token.user, input.kind, update, session)
      }),
    )
    res.json({ ok: true })
  })
  router.post('/password', signedIn, async (req, res) => {
    const input = json(
      z.object({ current: z.string().max(128), password }),
      req.body,
    )
    if (!(await checkPassword(input.current, req.user.password)))
      throw bad('Current password is incorrect.', 403)
    const hashed = await hashPassword(input.password)
    await client.withSession((session) =>
      session.withTransaction(async () => {
        await required(
          users,
          { _id: req.user._id, password: req.user.password },
          'Password changed. Sign in again.',
          { session },
        )
        await users.updateOne(
          { _id: req.user._id },
          { $set: { password: hashed } },
          { session },
        )
        await sessions.deleteMany({ user: req.user._id }, { session })
        await tokens.deleteMany(
          { user: req.user._id, kind: 'reset' },
          { session },
        )
      }),
    )
    res
      .clearCookie('accswap_session', { ...cookie, maxAge: undefined })
      .json({ ok: true })
  })
  return router
}

export async function ensureAdmin(db) {
  if (!env.ADMIN_EMAIL && !env.ADMIN_PASSWORD) return
  const address = email.parse(env.ADMIN_EMAIL)
  const secret = password.parse(env.ADMIN_PASSWORD)
  const users = db.collection('users')
  const byEmail = await users.findOne({ email: address })
  if (byEmail) {
    await users.updateOne(
      { _id: byEmail._id },
      { $set: { role: 'admin', tier: 'standard', verified: true } },
    )
    return
  }
  const byUsername = await users.findOne({ username: 'accswap_admin' })
  if (byUsername) {
    await users.updateOne(
      { _id: byUsername._id },
      {
        $set: {
          email: address,
          password: await hashPassword(secret),
          role: 'admin',
          tier: 'standard',
          verified: true,
        },
      },
    )
    return
  }
  await users.insertOne({
    name: 'Accswap Admin',
    username: 'accswap_admin',
    email: address,
    password: await hashPassword(secret),
    role: 'admin',
    tier: 'standard',
    verified: true,
    kyc: 'unverified',
    referralCode: code(5),
    createdAt: date(),
  })
}
