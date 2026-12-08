import { mail } from './mail.js'

if (!mail) {
  console.error(
    'SMTP is not configured. Set SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_SECURE, and MAIL_FROM.',
  )
  process.exitCode = 1
} else {
  try {
    await mail.verify()
    console.log('SMTP connection and authentication verified; no email was sent.')
  } catch (error) {
    const details = [
      typeof error?.code === 'string' ? error.code : 'SMTP_VERIFY_FAILED',
      Number.isInteger(error?.responseCode) ? error.responseCode : '',
      typeof error?.command === 'string' ? error.command : '',
    ].filter(Boolean)
    console.error('SMTP verification failed:', details.join(' '))
    process.exitCode = 1
  }
}
