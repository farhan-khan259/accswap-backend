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

Set these in `backend/.env` for local development or in the backend service's
environment settings for deployment. Do not put credentials in frontend
variables or commit them:

- `YOUTUBE_API_KEY`: a server-side Google API key with YouTube Data API v3
  enabled. Restrict it to that API and, where possible, to the backend's
  outbound IP addresses.
- `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`: credentials for a Google
  OAuth Web application. Configure the authorized redirect URI as
  `<API_ORIGIN>/api/auth/google/callback`.
- `SMTP_URL` and `MAIL_FROM`: SMTP connection URL and a sender address verified
  with the mail provider. For Brevo, use its SMTP relay host and port 587 with
  `smtp://`; provide the Brevo SMTP login and SMTP key as the URL credentials,
  URL-encoding each credential if it contains reserved characters. The backend
  requires STARTTLS for this connection. The sender address must also be
  authorized by the provider.

OAuth sign-in requires both Google credentials. Email verification requires
working SMTP settings and a sender address; if email is intentionally not being
used, set `EMAIL_VERIFICATION_REQUIRED=false`.
