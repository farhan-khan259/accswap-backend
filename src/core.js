import { ObjectId } from 'mongodb'
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { z } from 'zod'

const derive = promisify(scrypt)
export const env = process.env
export const demo = env.DEMO_MODE === 'true' && env.NODE_ENV !== 'production'
export const origin = (env.APP_ORIGIN || 'http://localhost:5173').replace(
  /\/$/,
  '',
)
export const apiOrigin = (
  env.API_ORIGIN ||
  env.RENDER_EXTERNAL_URL ||
  origin
).replace(/\/$/, '')
export const money = z.number().int().min(100).max(100000000)
export const platform = z.enum(['youtube', 'facebook', 'tiktok', 'instagram'])
export const code = (bytes = 18) => randomBytes(bytes).toString('hex')
export const digest = (value) =>
  createHash('sha256').update(value).digest('hex')
export const date = () => new Date()
export const days = (n) => n * 86400000
export function hasPremium(user, now = date()) {
  const until = user.premiumUntil ?? user.resellerUntil
  return (
    ['premium', 'reseller'].includes(user.tier) &&
    until != null &&
    new Date(until) > now
  )
}
export function premiumPrice(monthlyPrice, months) {
  const discount = { 2: 0, 12: 10, 24: 20 }[months]
  if (discount === undefined)
    throw bad('Choose a valid Premium membership term.')
  return Math.round((monthlyPrice * months * (100 - discount)) / 100)
}
export function addCalendarMonths(value, months) {
  const result = new Date(value)
  const day = result.getUTCDate()
  result.setUTCDate(1)
  result.setUTCMonth(result.getUTCMonth() + months)
  const lastDay = new Date(
    Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0),
  ).getUTCDate()
  result.setUTCDate(Math.min(day, lastDay))
  return result
}
export const bad = (message, status = 400) =>
  Object.assign(new Error(message), { status })
export function id(value) {
  if (typeof value !== 'string' || !/^[a-f\d]{24}$/i.test(value))
    throw bad('Invalid record identifier.')
  return new ObjectId(value)
}
export const same = (a, b) => String(a) === String(b)
export const json = (schema, value) => schema.parse(value)
export const text = (max = 1000, min = 1) => z.string().trim().min(min).max(max)
export const email = z
  .string()
  .trim()
  .email()
  .max(254)
  .transform((v) => v.toLowerCase())
export const password = z.string().min(10).max(128)
export function cents(value, fallback = 0) {
  if (value === undefined || value === '') return fallback
  const n = Number(value)
  if (!Number.isSafeInteger(n) || n < 0 || n > 1000000000)
    throw bad('Enter a valid number.')
  return n
}
export function channelUrl(value, network) {
  let url
  try {
    url = new URL(value)
  } catch {
    throw bad('Enter a valid profile URL.')
  }
  const host = url.hostname.replace(/^(www\.|m\.)/, '')
  const path = url.pathname.replace(/\/+$/, '')
  const facebookId = url.searchParams.get('id') || ''
  const facebookPage =
    (path !== '/profile.php' &&
      /^\/[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(path) &&
      !/^\/(?:groups|events|watch|marketplace)$/i.test(path)) ||
    /^\/pages\/[a-zA-Z0-9._-]+\/\d+$/.test(path) ||
    (path === '/profile.php' && /^\d+$/.test(facebookId))
  const instagramProfile =
    /^\/(?!\.)(?!.*\.\.)[a-zA-Z0-9._]{1,30}(?<!\.)$/.test(path) &&
    !/^\/(?:accounts|about|direct|explore|legal|p|press|reel|reels|stories|web)$/i.test(
      path,
    )
  const allowed =
    network === 'youtube'
      ? host === 'youtube.com' &&
        /^(\/@[^/]+|\/channel\/UC[A-Za-z0-9_-]{22})$/.test(path)
      : network === 'tiktok'
        ? host === 'tiktok.com' && /^\/@[a-zA-Z0-9_.]+$/.test(path)
        : network === 'instagram'
          ? host === 'instagram.com' && instagramProfile
          : network === 'facebook' &&
            host === 'facebook.com' &&
            facebookPage
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    !allowed
  )
    throw bad('Use the public channel or profile URL for this platform.')
  const normalizedPath =
    network === 'facebook' && path === '/profile.php'
      ? path + '?id=' + encodeURIComponent(facebookId)
      : path
  return 'https://www.' + host + normalizedPath
}
export async function hashPassword(value) {
  const salt = code()
  const hashed = await derive(value, salt, 64)
  return salt + ':' + hashed.toString('hex')
}
export async function checkPassword(value, stored = '') {
  const [salt, hash] = stored.split(':')
  const expected = hash ? Buffer.from(hash, 'hex') : Buffer.alloc(64)
  const actual = await derive(value, salt || 'accswap-unknown-user', 64)
  return hash && timingSafeEqual(expected, actual)
}
export const publicUser = (u) => {
  const premiumUntil = u.premiumUntil ?? u.resellerUntil
  const lastSeenAt = u.lastSeenAt
  const online = Boolean(
    lastSeenAt &&
      new Date(lastSeenAt).getTime() > Date.now() - 2 * 60 * 1000,
  )
  return {
    _id: u._id,
    name: u.name,
    username: u.username,
    bio: u.bio,
    avatar: u.avatar,
    kyc: u.kyc,
    tier: hasPremium(u) ? 'premium' : 'standard',
    premiumUntil,
    resellerUntil: premiumUntil,
    online,
    lastSeenAt: lastSeenAt || null,
  }
}
export const validDealModes = ['fastest']
export function sellerModes(user) {
  return validDealModes
}
export const me = (u) => ({
  ...publicUser(u),
  email: u.email,
  role: u.role,
  billing: u.billing,
  preferences: u.preferences,
  googleLinked: Boolean(u.googleSub),
  selling: u.selling,
  country: u.country,
  phone: u.phone,
  verified: u.verified,
  identityVerificationStatus: u.identityVerification?.status || 'unverified',
  identityReviewNote:
    u.identityVerification?.status === 'rejected'
      ? u.identityVerification.reviewNote
      : '',
  referralCode: u.referralCode,
})
export const cookie = {
  httpOnly: true,
  secure: env.NODE_ENV === 'production',
  sameSite: env.NODE_ENV === 'production' ? 'none' : 'lax',
  path: '/',
  maxAge: days(14),
}
export const settingsSchema = z.object({
  siteName: text(32),
  headline: text(90),
  tagline: text(240),
  announcement: text(240, 0),
  supportEmail: email,
  supportWhatsapp: z
    .string()
    .regex(/^\+?[\d ]*$/)
    .max(25),
  supportTelegram: z
    .string()
    .regex(/^(?:[A-Za-z0-9_]{5,32})?$/)
    .optional(),
  primaryColor: z.string().regex(/^#[a-f\d]{6}$/i),
  accentColor: z.string().regex(/^#[a-f\d]{6}$/i),
  logo: z
    .string()
    .regex(/^[a-f\d]{24}$/i)
    .nullable(),
  heroImage: z
    .string()
    .regex(/^[a-f\d]{24}$/i)
    .nullable(),
  categories: z.array(text(30)).min(1).max(100),
  fees: z.object({
    standard: z.number().min(0).max(30),
    verified: z.number().min(0).max(30),
    premium: z.number().min(0).max(30),
    minimum: money,
  }),
  holdDays: z.number().int().min(7).max(30),
  enabledPlatforms: z.array(platform).min(1).max(4),
  enableBinance: z.boolean(),
  enableCard: z.boolean(),
  enableHeleket: z.boolean(),
  enableChangeNow: z.boolean(),
  pinPrice: money,
  resellerPrice: money,
  refundPolicy: text(4000),
  terms: text(4000),
  privacy: text(4000),
  faqs: z.array(z.object({ question: text(140), answer: text(650) })).max(15),
})
export const additionalTopics = [
  'Animation & Anime', 'Luxury', 'Fitness', 'Fashion & Style', 'Car',
  'Pets', 'News', 'Art & Design', 'DIY Crafts', 'Fishing', 'Kids Entertainment',
]

export const defaults = {
  siteName: 'Accswap',
  headline: 'Find a creator account worth building on.',
  tagline:
    'Explore YouTube, Facebook, Instagram, and TikTok creator listings. See the numbers, talk to the seller, and follow your deal in one place.',
  announcement: '',
  supportEmail: 'support@accswap.com',
  supportWhatsapp: '',
  supportTelegram: '',
  primaryColor: '#2563eb',
  accentColor: '#dbeafe',
  logo: null,
  heroImage: null,
  categories: [
    'Education',
    'Entertainment',
    'Food',
    'Finance',
    'Gaming',
    'Lifestyle',
    'Music',
    'Outdoors',
    'Technology',
    ...additionalTopics,
  ],
  fees: { standard: 6, verified: 5, premium: 3, minimum: 100 },
  holdDays: 7,
  enabledPlatforms: ['youtube', 'facebook', 'tiktok', 'instagram'],
  enableBinance: true,
  enableCard: false,
  enableHeleket: true,
  enableChangeNow: true,
  pinPrice: 200,
  resellerPrice: 600,
  refundPolicy:
    'If a seller cannot complete the transfer or the listing materially differs from what was agreed, open a dispute from your deal room. Support reviews the evidence before issuing a refund. Buyer cancellations are reviewed against the deal status.',
  terms:
    'List only creator accounts or pages you have authority to manage and can transfer through an authorized process. Keep passwords, recovery codes and payment details out of chat. Use the deal room to document each step.',
  privacy:
    'Accswap uses your profile and transaction information to provide the marketplace. Manual identity checks collect the details and document images you submit, plus a silent 12-second camera video. An Accswap admin reviews submissions manually; no automated face recognition is used. Unsubmitted uploads expire after 24 hours. After a decision, document images and entered identity details are deleted, while the video is kept as admin-only proof until the account and verification records are deleted. Crypto deposit screenshots are stored privately with the payment review record and can be accessed only by the submitting account and full admins. Account deletion requests are handled by support and do not automatically erase account data or media. Contact support to request access to or deletion of your information.',
  faqs: [
    {
      question: 'Is it safe to buy or sell social media accounts on AccSwap?',
      answer:
        'AccSwap provides a deal room, wallet tracking, and review steps. In Fastest deals, the buyer funds the listing price and fee through the wallet; payout follows buyer confirmation and admin approval. No marketplace can guarantee against platform-level account recovery.',
    },
    {
      question: 'Which platforms can I buy and sell on AccSwap?',
      answer:
        'AccSwap supports listings for YouTube channels, Instagram accounts, Facebook Pages, and TikTok accounts. Admins review ownership evidence and listing details before publication; review methods vary by platform. Facebook Groups and creator growth services are not currently supported.',
    },
    {
      question: 'How does the account transfer and inspection process work?',
      answer:
        'Use platform-authorized transfer steps and document them in the deal room. YouTube deals use the configured review period (7 days by default). AccSwap does not impose a fixed 24–72-hour inspection window for Instagram, TikTok, or Facebook deals; agree the handoff steps with the seller and check the deal timeline.',
    },
    {
      question: 'What are the escrow fees and Premium discounts on AccSwap?',
      answer:
        'Browsing and listing are free. Deal fees are funded when a deal starts: 6% Standard, 5% for identity-verified users, or 3% for active Premium, with a $1 minimum. Premium includes a gold badge and costs $6/month with a 2-month minimum. Prepaid 12- and 24-month plans save 10% and 20%; Premium purchases require identity verification outside demo mode.',
    },
    {
      question: 'What payment methods does AccSwap accept?',
      answer:
        'Wallet deposits use Heleket hosted crypto invoices and ChangeNOW Crypto Pay when each provider is configured and enabled. Heleket credits after a signed paid callback; ChangeNOW supports BTC, USDT TRC20, and USDT ERC20 with a 2% fee and credits after the completed payment is verified.',
    },
    {
      question: 'How do I verify an account before buying?',
      answer:
        'Compare listing details with the platform’s own dashboard during seller-authorized access, and raise discrepancies in the deal room before confirming. Metrics are supplied with the listing; AccSwap does not provide direct access to private platform analytics. Keep passwords and recovery codes out of chat and use authorized platform transfer steps.',
    },
    {
      question: 'Can a seller reclaim an account after the sale?',
      answer:
        'AccSwap cannot guarantee that a platform or former owner will never attempt to recover an account. Follow the platform’s authorized handoff process, keep deal evidence, and report any recovery attempt through the deal room. Admins can review reports and take moderation action under site rules.',
    },
    {
      question: 'What happens if a deal is cancelled or disputed?',
      answer:
        'Open a dispute in the deal room so admins can review the evidence. Approved refunds return wallet-funded amounts to the original wallet balances.',
    },
  ],
}
export function fee(amount, fees, tier) {
  return Math.max(fees.minimum, Math.round((amount * fees[tier]) / 100))
}
export async function required(
  collection,
  query,
  message = 'Record not found.',
  options,
) {
  const row = await collection.findOne(query, options)
  if (!row) throw bad(message, 404)
  return row
}
export const blockedContact = (value) =>
  /[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:\+?\d[ ().-]*){8,}|(?:wa\.me|t\.me|whatsapp\.com)\//i.test(
    value,
  )
export function requireClean(value) {
  if (blockedContact(value))
    throw bad('Keep personal contact details inside your private profile.')
  return value
}
