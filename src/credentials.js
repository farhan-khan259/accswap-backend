import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { bad, env } from './core.js'

function key() {
  const value = env.DEAL_CREDENTIALS_KEY || ''
  if (!/^[a-f\d]{64}$/i.test(value))
    throw bad('Private account submissions are not configured. Contact support.', 503)
  return Buffer.from(value, 'hex')
}

export function encryptCredentials(value, dealId) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key(), iv)
  cipher.setAAD(Buffer.from(String(dealId)))
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()])
  return { iv: iv.toString('base64'), ciphertext: ciphertext.toString('base64'), tag: cipher.getAuthTag().toString('base64') }
}

export function decryptCredentials(value, dealId) {
  const decipher = createDecipheriv('aes-256-gcm', key(), Buffer.from(value.iv, 'base64'))
  decipher.setAAD(Buffer.from(String(dealId)))
  decipher.setAuthTag(Buffer.from(value.tag, 'base64'))
  return JSON.parse(Buffer.concat([decipher.update(Buffer.from(value.ciphertext, 'base64')), decipher.final()]).toString('utf8'))
}
