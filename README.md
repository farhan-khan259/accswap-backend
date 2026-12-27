# Accswap Backend

Express API for Accswap, backed by MongoDB.

## Deploy on Render

Create a Render Blueprint from this repository and use the included `render.yaml`.
Set the prompted values in Render; never commit `.env`. Use your real public
admin email (not a `localhost` address) and a unique password. Generate
`DEAL_CREDENTIALS_KEY` with `openssl rand -hex 32`; keep it stable and back it
up securely because changing it makes existing encrypted deal submissions
unreadable.

After Render creates the service, set `API_ORIGIN` to the backend's public HTTPS
URL and update `APP_ORIGIN` to the frontend's public HTTPS URL, then add
`<API_ORIGIN>/api/auth/google/callback` as an authorized redirect URI for the
Google OAuth Web client. Set the frontend's `VITE_API_URL` to the same backend
URL and redeploy the frontend.

The backend expects `APP_ORIGIN` to exactly match the frontend origin. The
MongoDB URI, Google client secret, and SMTP credentials belong only in the
backend's environment settings.

## External service configuration

Private deal account submissions require `DEAL_CREDENTIALS_KEY`, a stable, secret
32-byte key encoded as 64 hexadecimal characters. Generate it with
`openssl rand -hex 32` and configure it separately from MongoDB. Back up the key
securely; changing or losing it prevents existing submissions from being read.
Full admins can view submissions, and views are audited. Submissions are removed
when a deal is completed or refunded. Configure HTTPS before using this feature.

Set these in `backend/.env` for local development or in the backend service's
environment settings for deployment. Do not put credentials in frontend
variables or commit them:

- `YOUTUBE_API_KEY`: a server-side Google API key with YouTube Data API v3
  enabled. Restrict it to that API and, where possible, to the backend's
  outbound IP addresses.
- `APIFY_API_TOKEN`: a server-side Apify API token for public Instagram,
  TikTok, and Facebook profile lookups. The listing platform selects the
  corresponding Apify Actor. Profile lookups can incur charges on the Apify
  account; review the Actors' current pricing and set usage limits in Apify.
- `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`: credentials for a Google
  OAuth Web application. Configure the authorized redirect URI as
  `<API_ORIGIN>/api/auth/google/callback`.
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_SECURE`, and
  `MAIL_FROM`: Brevo SMTP settings. Use `smtp-relay.brevo.com`, port `587`,
  your Brevo SMTP login, and a newly generated Brevo SMTP key (not an API key
  or account password). Keep `SMTP_SECURE=false` for STARTTLS on port 587.
  `MAIL_FROM` must be a sender address verified with the provider. The backend
  uses the same Nodemailer transport for account verification, password
  recovery, and opted-in email notifications; all retain the branded HTML and
  plain-text template with the embedded logo. Run
  `npm run verify:email -w backend` to check SMTP connectivity and
  authentication without sending an email.
- `HELEKET_MERCHANT_ID` and `HELEKET_API_KEY`: Heleket merchant credentials.
  Keep both in the backend environment only. Heleket deposits are enabled by
  default and can be disabled in admin payment settings. The connector uses the
  current `api.heleket.hk` API host. Invoice callbacks are
  received at `<API_ORIGIN>/api/integrations/heleket`; register this exact HTTPS
  URL in Heleket. The callback signature, order ID, invoice ID, USD amount, and
  currency are checked before a deposit is credited. Only the exact `paid`
  status credits the user's crypto balance; pending, failed, and other statuses
  do not.
- `CHANGENOW_API_KEY`: ChangeNOW partner API key (use a private key with
  transaction-status access). Keep it in the backend environment only.
- `CHANGENOW_PAYOUT_ADDRESS`: the platform's USDT-on-BSC receiving address.
  ChangeNOW Crypto Pay is an independent payment option, enabled by default and
  controllable in admin payment settings. It accepts BTC, USDT TRC20, and USDT ERC20 input,
  uses a fixed-rate quote to convert to USDT on BSC, and requires the provider's
  fixed-rate endpoints to be enabled for the partner account. It has a $1
  minimum wallet credit and adds a 2% platform fee to the amount payable.
  The published exchange API documents status polling, not a payment webhook;
  the payment page polls every 15 seconds while open. The wallet is credited
  only for a finished transaction whose order, network, and exact amounts match
  the quote. Any mismatch is held for admin review.

Heleket remains unchanged: its checkout is hosted by the provider, denominated
in USD, with a $1 minimum; the wallet is credited only after the signed provider
callback is received. ChangeNOW status polling is separate from Heleket's
callback flow and credentials.
For local development, set `DEMO_MODE=false`, keep `APP_ORIGIN` on localhost,
and set `API_ORIGIN` to a public HTTPS tunnel that forwards to the local API.
Heleket needs to reach that callback URL; a plain localhost URL cannot receive
provider notifications. Restart the backend after changing environment values.

OAuth sign-in requires both Google credentials. Email verification requires
working SMTP settings and a sender address; if email is intentionally not being
used, set `EMAIL_VERIFICATION_REQUIRED=false`.

For Google sign-in, use the client ID and secret from the same Google OAuth
**Web application** client. Add the frontend HTTPS origin as an authorized
JavaScript origin, and add exactly
`<API_ORIGIN>/api/auth/google/callback` as an authorized redirect URI. Google’s
`Error 401: invalid_client` / “The OAuth client was not found” means the
configured client ID is missing, invalid, or belongs to a deleted client;
correct the backend environment values and redeploy the API.

For local development with the provided env examples, keep `APP_ORIGIN` and
backend `API_ORIGIN` at `http://localhost:5173`, and leave frontend
`VITE_API_URL` empty to use Vite's `/api` proxy. Authorize
`http://localhost:5173` as a JavaScript origin and
`http://localhost:5173/api/auth/google/callback` as the redirect URI. Routing
API requests and the callback through the frontend origin keeps the OAuth
state cookie on the callback host.

If signup reports an email delivery error, verify the Brevo SMTP login, SMTP
key, and verified `MAIL_FROM` sender in the backend environment, then retry
with **Resend verification**. A failed delivery no longer blocks that retry.
