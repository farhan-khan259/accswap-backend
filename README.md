# Accswap Backend

Express API for Accswap, backed by MongoDB.

## Deploy on Render

Create a Render Blueprint from this repository and use the included `render.yaml`.
Set the prompted secret values in Render; never commit `.env`.

After Render creates the service, set `API_ORIGIN` to its HTTPS URL, then add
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
- `SMTP_URL` and `MAIL_FROM`: SMTP connection URL and a sender address verified
  with the mail provider. For Brevo, use its SMTP relay host and port 587 with
  `smtp://`; provide the Brevo SMTP login and SMTP key as the URL credentials,
  URL-encoding each credential if it contains reserved characters. The backend
  requires STARTTLS for this connection. The sender address must also be
  authorized by the provider. Account verification, password recovery, and
  opted-in email notifications share a branded HTML and plain-text template.
  The logo is embedded in each email, so recipients do not need access to the
  frontend to load it.
- `HELEKET_MERCHANT_ID` and `HELEKET_API_KEY`: Heleket merchant credentials.
  Keep both in the backend environment only. Heleket deposits are enabled by
  default and can be disabled in admin payment settings. The connector uses the
  current `api.heleket.hk` API host. Invoice callbacks are
  received at `<API_ORIGIN>/api/integrations/heleket`; register this exact HTTPS
  URL in Heleket. The callback signature, order ID, invoice ID, USD amount, and
  currency are checked before a deposit is credited. Only the exact `paid`
  status credits the user's crypto balance; pending, failed, and other statuses
  do not.

Heleket is the only live deposit method and checkout is hosted by the provider,
denominated in USD, with a $1 minimum. A user can check out through the invoice,
but the wallet is credited only after the signed provider callback is received.
For local development, set `DEMO_MODE=false`, keep `APP_ORIGIN` on localhost,
and set `API_ORIGIN` to a public HTTPS tunnel that forwards to the local API.
Heleket needs to reach that callback URL; a plain localhost URL cannot receive
provider notifications. Restart the backend after changing environment values.

OAuth sign-in requires both Google credentials. Email verification requires
working SMTP settings and a sender address; if email is intentionally not being
used, set `EMAIL_VERIFICATION_REQUIRED=false`.
