import nodemailer from 'nodemailer'
import { env } from './core.js'

export const mail =
  env.SMTP_URL && env.MAIL_FROM
    ? nodemailer.createTransport(env.SMTP_URL, {
        connectionTimeout: 8000,
        greetingTimeout: 8000,
        socketTimeout: 10000,
        requireTLS: true,
      })
    : null
