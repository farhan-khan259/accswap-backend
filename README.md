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
