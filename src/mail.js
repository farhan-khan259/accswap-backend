import nodemailer from 'nodemailer'
import { fileURLToPath } from 'node:url'
import { bad, env, origin } from './core.js'

const logoPath = fileURLToPath(
  new URL('../../frontend/public/images/accswapnewlogo.jpeg', import.meta.url),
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
          filename: 'accswapnewlogo.jpeg',
          path: logoPath,
          cid: 'accswap-logo',
          contentType: 'image/jpeg',
        },
      ],
    })
  } catch (error) {
    console.error('Email delivery failed', {
      code: typeof error?.code === 'string' ? error.code : 'SMTP_ERROR',
      responseCode: Number.isInteger(error?.responseCode)
        ? error.responseCode
        : undefined,
      command: typeof error?.command === 'string' ? error.command : undefined,
    })
    throw bad('Email delivery failed. Check SMTP configuration and try again.', 503)
  }
}
