# HUNT THE HIDDEN LOCATION — CANYOUFINDME

OSINT image-investigation CTF built with Node.js and PostgreSQL.

## Deploy on Render + Neon

This project uses Neon PostgreSQL for persistent participant, session, attempt, and score data. It does not use SQLite or a Render Persistent Disk.

### 1. Create the Neon database
1. Create a project at https://neon.tech.
2. Copy the PostgreSQL connection string from the Neon dashboard.
3. Keep the connection string private.

### 2. Configure the Render Web Service
Set these environment variables in **Render → your service → Environment**:

| Variable | Required | Purpose |
|---|---|---|
| `DATABASE_URL` | Yes | Neon PostgreSQL connection string |
| `ADMIN_PASSWORD` | Recommended | Password for `/admin` |
| `SESSION_SECRET` | Recommended | Long random secret (at least 32 characters) |
| `FLAG` | Optional | Completion flag |
| `TRUST_PROXY` | Recommended on Render | Set to `true` so secure cookies work behind Render's proxy |

Use the following commands:
- Build Command: `npm install`
- Start Command: `npm start`

On first startup, the app creates the required PostgreSQL tables and indexes automatically.

### 3. Verify
Open `/healthz` to confirm the web process responds. Then test registration, resume-code login, answers, leaderboard, and admin export.

## Notes
- PostgreSQL data persists across Render deploys and restarts through Neon.
- The previous SQLite `hunt.db` file is not automatically imported. A newly created Neon database starts with empty participant data.
- Do not commit `.env` files or share `DATABASE_URL`.
- The CAPTCHA and rate-limit buckets are held in process memory. On a multi-instance deployment, use a shared store if you scale beyond one instance.
