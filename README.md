# Veterinary-khata-backend-

Express + MongoDB API for Vet Livestock Manager / Veterinary Khata.

## Setup

1. Copy `.env.example` to `.env` and fill in your values.
2. `npm install`
3. `npm run dev`

Do not commit `.env` or session folders — they are gitignored.

## Vercel deploy

This API can run on Vercel as a serverless Express app (`src/server.ts` default export).

Set these **Environment Variables** in the Vercel project (Production):

| Name | Required | Notes |
|------|----------|--------|
| `MONGODB_URI` | yes | Atlas connection string |
| `JWT_SECRET` | yes | At least 32 characters |
| `CLIENT_ORIGIN` | yes | Your admin URL(s), comma-separated |
| `APP_URL` | yes | Same as admin public URL |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | recommended | First-boot admin seed |
| `NODE_ENV` | yes | `production` |

Also in **MongoDB Atlas → Network Access**, allow `0.0.0.0/0` (or Vercel IPs), or the API will 503 on DB connect.

Check: `https://your-app.vercel.app/api/healthz`

**Limits:** WhatsApp “linked” (Baileys) sessions and long-running reminder timers need a always-on host (Railway, Render, VPS). On Vercel, use Meta Cloud WhatsApp or trigger checks via HTTP.
