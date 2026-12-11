import nodemailer from 'nodemailer'
import { fileURLToPath } from 'node:url'
import { bad, env, origin } from './core.js'

const logoPath = fileURLToPath(
  new URL('../../frontend/public/images/accswap-icon.png', import.meta.url),
)

export function smtpTransportOptions(config) {
  const host =
    typeof config.SMTP_HOST === 'string' ? config.SMTP_HOST.trim() : ''
  const port = Number(config.SMTP_PORT || 587)
  const user =
    typeof config.SMTP_USER === 'string' ? config.SMTP_USER.trim() : ''
  const pass = typeof config.SMTP_PASS === 'string' ? config.SMTP_PASS : ''
  if (
    !host ||
    !user ||
    !pass ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  )
    return null
  const secure = config.SMTP_SECURE === 'true'
  return {
    host,
    port,
    secure,
    auth: { user, pass },
    connectionTimeout: 8000,
    greetingTimeout: 8000,
    socketTimeout: 10000,
    requireTLS: !secure,
  }
}

const transportOptions = smtpTransportOptions(env)
let smtpUrl = ''
if (env.SMTP_URL) {
  try {
    const parsed = new URL(env.SMTP_URL)
    if (['smtp:', 'smtps:'].includes(parsed.protocol) && parsed.hostname)
      smtpUrl = env.SMTP_URL
  } catch {
    // Report an invalid URL without exposing credentials.
  }
}
export const mail =
  env.MAIL_FROM && (smtpUrl || transportOptions)
    ? smtpUrl
      ? nodemailer.createTransport(smtpUrl, {
          connectionTimeout: 8000,
          greetingTimeout: 8000,
          socketTimeout: 10000,
          requireTLS: true,
        })
      : nodemailer.createTransport(transportOptions)
    : null
const smtpSettingsPresent = Boolean(
  env.SMTP_URL ||
    env.SMTP_HOST ||
    env.SMTP_USER ||
    env.SMTP_PASS ||
    env.MAIL_FROM,
)
if (env.SMTP_URL && !smtpUrl)
  console.error(
    'Invalid SMTP_URL. Use a complete smtp:// or smtps:// URL.',
  )
if (smtpSettingsPresent && !mail)
  console.error(
    'SMTP configuration is incomplete. Email delivery is disabled until SMTP_HOST, SMTP_USER, SMTP_PASS, and MAIL_FROM are set.',
  )

const escapeHtml = (value) =>
  String(value).replace(/[&<>"']/g, (character) => {
    const entities = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }
    return entities[character]
  })

const notificationMessages = {
  'New purchase deal': ['A buyer has started a purchase deal for your listing.', 'Review deal'],
  'Deal funded': ['Your deal has been funded. Follow the next steps in your deal room.', 'View deal'],
  'Deal accepted': ['The seller has accepted the deal. Open your deal room for the next steps.', 'View deal'],
  'Deal declined and refunded': ['The seller declined the deal and the eligible wallet payment has been refunded.', 'View deal'],
  'Deal account_secured': ['The escrow agent has secured the account. Open the deal to see the next payment step.', 'View deal'],
  'Deal payment_sent': ['The buyer has marked the direct payment as sent. The seller should verify receipt in the deal room.', 'View deal'],
  'Deal payment_received': ['The seller has confirmed receipt of the direct payment. The escrow agent can now arrange the account handover.', 'View deal'],
  'Deal seven_day_hold': ['The seven-day YouTube ownership transfer hold has started. Open the deal to see the countdown.', 'View deal'],
  'Deal complete': ['Your deal has been completed. Sign in to review the final details.', 'View deal'],
  'Deal refunded': ['Your deal has been refunded. Sign in to review the details and wallet activity.', 'View deal'],
  'Deal disputed': ['A dispute has been opened for your deal. Review the details and updates in your account.', 'Review dispute'],
  'Escrow Receipt': ['Your YouTube escrow deal is complete. Your deal record and wallet activity are available in your account.', 'View escrow receipt'],
  'Deposit confirmed': ['Your deposit has been confirmed and credited to your wallet.', 'View wallet'],
  'Deposit approved': ['Your deposit has been approved. Review your wallet for the latest balance.', 'View wallet'],
  'Deposit rejected': ['Your deposit could not be approved. Sign in to review the decision and next steps.', 'View wallet'],
  'Deposit needs review': ['Your deposit needs additional review. Sign in to check its status.', 'View wallet'],
  'Deposit not completed': ['Your deposit was not completed. Sign in to review its status or contact support.', 'View wallet'],
  'Withdrawal paid': ['Your withdrawal has been marked as paid. Review the details in your wallet.', 'View wallet'],
  'Withdrawal requested': ['Your withdrawal request has been received and is awaiting review.', 'View wallet'],
  'Withdrawal rejected': ['Your withdrawal request was not approved. Review your wallet for the updated status.', 'View wallet'],
  'Support replied': ['Our support team has replied to your request. Sign in to read the response.', 'View support request'],
  'Identity verification approved': ['Your identity verification has been approved.', 'View verification'],
  'Identity verification needs another submission': ['Your identity verification needs another submission. Sign in to review the instructions.', 'Review verification'],
  'New listing matches your alerts': ['A new listing matches your saved alert. Sign in to review the listing.', 'View listing'],
  'Listing updated': ['Your listing has been updated. Sign in to review the latest details.', 'View listings'],
}

export function notificationEmail(row, user, siteOrigin = origin) {
  const base = new URL(siteOrigin)
  let destination
  try {
    destination = new URL(row.href, base)
    if (destination.origin !== base.origin || !['http:', 'https:'].includes(destination.protocol)) throw new Error('Invalid destination')
  } catch {
    destination = new URL('/app/notifications', base)
  }
  const isMessage = row.href?.startsWith('/app/chat/')
  const fallback = row.title?.startsWith('Listing ')
    ? ['Your listing status has changed. Sign in to review the latest update.', 'View listings']
    : row.title?.startsWith('Deal ')
      ? ['Your deal has an update. Sign in to review its status and next steps.', 'View deal']
      : ['There is an update in your Accswap account. Sign in to review it.', 'View update']
  const [message, actionLabel] = isMessage
    ? ['You have a new message. Sign in to read and reply in your private conversation.', 'Open messages']
    : notificationMessages[row.title] || fallback
  const title = isMessage ? 'You have a new message' : String(row.title || 'Account update').replaceAll('_', ' ').replace(/\b\w/g, (letter) => letter.toUpperCase())
  const name = typeof user.name === 'string' ? user.name.trim().slice(0, 80) : ''
  return {
    to: user.email,
    subject: `Accswap: ${title}`,
    intro: `${name ? `Hello ${name}, ` : ''}${message}`,
    actionUrl: destination.href,
    actionLabel,
    note: isMessage ? 'For your privacy, message contents are only available inside your account.' : 'For your security, sign in to Accswap to view the full details.',
    secondaryUrl: new URL('/app/notifications/settings', base).href,
    secondaryLabel: 'Manage notification preferences',
  }
}

export function renderEmail({
  subject,
  intro,
  code,
  actionUrl,
  actionLabel,
  note,
  secondaryUrl,
  secondaryLabel,
}) {
  const safeActionUrl = new URL(actionUrl)
  if (!['http:', 'https:'].includes(safeActionUrl.protocol))
    throw new Error('Email action URL must use HTTP or HTTPS.')
  const safeSecondaryUrl = secondaryUrl ? new URL(secondaryUrl) : null
  if (
    safeSecondaryUrl &&
    !['http:', 'https:'].includes(safeSecondaryUrl.protocol)
  )
    throw new Error('Email secondary URL must use HTTP or HTTPS.')

  const supportUrl = 'mailto:support@accswap.com'
  const text = [
    'Accswap',
    subject,
    '',
    intro,
    code ? `Your code: ${code}` : '',
    `${actionLabel}: ${safeActionUrl.href}`,
    note || '',
    secondaryUrl ? `${secondaryLabel}: ${safeSecondaryUrl.href}` : '',
    '',
    `Need help? Contact support@accswap.com or visit ${origin}.`,
  ]
    .filter(Boolean)
    .join('\n')
  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="color-scheme" content="light">
    <title>${escapeHtml(subject)}</title>
  </head>
  <body style="margin:0;padding:32px 12px;background:#f4f3f6;color:#28232c;font-family:Arial,Helvetica,sans-serif;">
    <div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(intro)}</div>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;margin:0 auto;">
      <tr>
        <td style="padding:0 0 20px;">
          <table role="presentation" cellspacing="0" cellpadding="0">
            <tr>
              <td style="vertical-align:middle;padding-right:12px;">
                <img src="cid:accswap-logo" width="44" height="44" alt="Accswap" style="display:block;width:44px;height:44px;border:0;border-radius:12px;">
              </td>
              <td style="vertical-align:middle;color:#201526;font-size:22px;font-weight:700;letter-spacing:-.4px;">Accswap</td>
            </tr>
          </table>
        </td>
      </tr>
      <tr>
        <td style="padding:36px 36px 32px;background:#ffffff;border:1px solid #e8e5eb;border-radius:16px;">
          <h1 style="margin:0 0 18px;color:#201526;font-size:24px;line-height:1.3;">${escapeHtml(subject)}</h1>
          <p style="margin:0 0 22px;color:#514b55;font-size:16px;line-height:1.65;">${escapeHtml(intro)}</p>
          ${code ? `<div style="margin:0 0 24px;padding:18px;text-align:center;background:#f7f5f8;border:1px solid #e8e5eb;border-radius:10px;"><span style="display:block;margin-bottom:8px;color:#706977;font-size:12px;font-weight:700;letter-spacing:1px;text-transform:uppercase;">Your code</span><strong style="color:#201526;font-family:Arial,Helvetica,sans-serif;font-size:30px;letter-spacing:6px;">${escapeHtml(code)}</strong></div>` : ''}
          <table role="presentation" cellspacing="0" cellpadding="0" style="margin:0 0 24px;">
            <tr>
              <td style="border-radius:8px;background:#201526;">
                <a href="${escapeHtml(safeActionUrl.href)}" style="display:inline-block;padding:14px 22px;border:1px solid #201526;border-radius:8px;color:#ffffff;font-size:15px;font-weight:700;text-decoration:none;">${escapeHtml(actionLabel)}</a>
              </td>
            </tr>
          </table>
          ${note ? `<p style="margin:0 0 18px;color:#706977;font-size:14px;line-height:1.6;">${escapeHtml(note)}</p>` : ''}
          <p style="margin:0;color:#706977;font-size:13px;line-height:1.6;">If the button doesn’t work, copy and paste this link into your browser:<br><a href="${escapeHtml(safeActionUrl.href)}" style="color:#4b6b3c;word-break:break-all;">${escapeHtml(safeActionUrl.href)}</a></p>
          ${safeSecondaryUrl ? `<p style="margin:22px 0 0;color:#706977;font-size:13px;line-height:1.6;"><a href="${escapeHtml(safeSecondaryUrl.href)}" style="color:#4b6b3c;">${escapeHtml(secondaryLabel)}</a></p>` : ''}
        </td>
      </tr>
      <tr>
        <td style="padding:22px 12px 0;color:#77717c;text-align:center;font-size:12px;line-height:1.7;">
          <p style="margin:0 0 6px;">Need help? <a href="${supportUrl}" style="color:#4b6b3c;">Contact Accswap Support</a></p>
          <p style="margin:0;">© ${new Date().getFullYear()} Accswap · <a href="${escapeHtml(origin)}" style="color:#77717c;text-decoration:underline;">Visit Accswap</a></p>
        </td>
      </tr>
    </table>
  </body>
</html>`
  return { html, text }
}

export async function sendEmail(options) {
  if (!mail || !env.MAIL_FROM)
    throw bad('Email delivery is unavailable.', 503)
  const { html, text } = renderEmail(options)
  try {
    return await mail.sendMail({
      from: env.MAIL_FROM,
      to: options.to,
      subject: options.subject,
      text,
      html,
      attachments: [
        {
          filename: 'accswap-icon.png',
          path: logoPath,
          cid: 'accswap-logo',
          contentType: 'image/png',
        },
      ],
    })
  } catch (error) {
    const code =
      typeof error?.code === 'string' ? error.code.slice(0, 64) : 'SMTP_ERROR'
    const responseCode = Number.isInteger(error?.responseCode)
      ? error.responseCode
      : undefined
    console.error('Email delivery failed', {
      code,
      responseCode,
      command: typeof error?.command === 'string' ? error.command : undefined,
    })
    const deliveryError = bad(
      'Email delivery failed. Check SMTP configuration and try again.',
      503,
    )
    deliveryError.code = code
    if (responseCode) deliveryError.responseCode = responseCode
    throw deliveryError
  }
}
