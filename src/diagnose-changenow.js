// Read-only diagnostics: exchange creation and transaction status require a real order.
const key = process.env.CHANGENOW_API_KEY
if (!key) {
  console.error('CHANGENOW_API_KEY is not configured.')
  process.exitCode = 1
} else {
  const pair = { fromCurrency: 'usdt', fromNetwork: 'trx', toCurrency: 'usdt', toNetwork: 'bsc', flow: 'fixed-rate' }
  const checks = [
    ['exchange/available-pairs', pair],
    ['exchange/range', pair],
    ['exchange/estimated-amount', { ...pair, fromAmount: '', toAmount: '10.20', type: 'reverse', useRateId: 'true' }],
  ]
  for (const [path, params] of checks) {
    try {
      const response = await fetch(`https://api.changenow.io/v2/${path}?${new URLSearchParams(params)}`, {
        headers: { 'x-changenow-api-key': key }, signal: AbortSignal.timeout(10000),
      })
      let detail = ''
      if (!response.ok) {
        const body = await response.json().catch(() => null)
        const message = typeof body?.message === 'string' ? body.message : typeof body?.error === 'string' ? body.error : ''
        detail = message.replaceAll(key, '[redacted]').replace(/[\r\n\t]/g, ' ').slice(0, 200)
      }
      const category = response.ok ? 'accessible' : response.status === 401 ? 'authentication' : response.status === 403 ? 'permission' : response.status === 400 ? 'invalid request or unsupported pair' : 'provider error'
      console.log(`${path}: HTTP ${response.status} (${category})${detail ? `: ${detail}` : ''}`)
      if (!response.ok) process.exitCode = 1
    } catch (error) {
      console.log(`${path}: connection failed (${error.name})`)
      process.exitCode = 1
    }
  }
  console.log('exchange POST and exchange/by-id: not tested; require a real exchange and transaction ID.')
}
