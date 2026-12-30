# Geo Rescue

**Geo Rescue** is a low-signal-resilient emergency & disaster response web application with **separate Victim and Responder portals**, built with **React + TypeScript (Vite)**, **Express.js**, **Leaflet / OpenStreetMap**, **IndexedDB**, and **PostgreSQL (`cube` + `earthdistance` GiST spatial indexing)**.

## Two Separate Sites (Sharing One Spatial Backend)

1. **Victim / Citizen SOS Site (`/`)** — `http://127.0.0.1:3005/`
   - Fast one-tap **SOS emergency form** with live GPS detection or manual map pin.
   - **Low-Signal & Offline Resilience (0–1 Bar):** Saves SOS alerts locally in **IndexedDB** (`src/lib/offlineQueue.ts`) whenever offline or when a weak connection times out, and automatically syncs when signal returns. Includes a **"Simulate 1-Bar / Offline"** toggle for testing.
   - **Nearest Shelters & Hospitals Map:** Uses spatial radius queries (`/api/resources/nearby`) and caches results in IndexedDB for offline access.
   - **Offline Guides & Helplines:** Cached emergency checklists and helpline numbers.

2. **Responder / Control Room Site (`/responder/login` → `/responder`)** — `http://127.0.0.1:3005/responder`
   - Protected behind a dedicated **Responder Login & Registration** page (`/responder/login`) backed by PostgreSQL (`responders` table with `scrypt` hashed passwords and `HttpOnly` HMAC sessions).
   - Default seeded responder accounts (password: `rescue123`): `RES-ALPHA`, `RES-MED1`, `RES-BOAT1`, `RES-FIRE1`.
   - Dedicated operational dashboard with live stats (`Pending`, `Critical Active`, `Dispatched`, `Rescued`), blinking red victim SOS map pins, and 5-second auto-refresh.
   - **Operational Map & Incident Feed:** Shows all incoming SOS alerts (including alerts synced from offline victim devices), severity/status filters, registered unit selection, and `Dispatch` / `Mark Rescued` controls.
   - **PostgreSQL Spatial Setup Tab:** Instructions for connecting PostgreSQL (`cube` + `earthdistance`).

---

## Running Locally

```bash
npm install
npm run dev
```

- Open Victim Site: <http://127.0.0.1:3005/>
- Open Responder Site: <http://127.0.0.1:3005/responder>

---

## Connecting PostgreSQL (`cube` + `earthdistance` GiST Spatial Index)

Geo Rescue uses PostgreSQL's built-in `cube` + `earthdistance` **GiST spatial index** (`db/schema.sql`) and automatically initializes the tables, spatial indexes, and seed shelters on startup — no separate PostGIS installation is required.

1. Open `.env.local` and replace `YOUR_PASSWORD` with your PostgreSQL `postgres` user password:
   ```env
   DATABASE_URL=postgresql://postgres:YOUR_PASSWORD@127.0.0.1:5432/postgres
   ```
2. Restart `npm run dev`.

*(Or use a free cloud Postgres instance on **Neon** at <https://neon.tech> or **Supabase** at <https://supabase.com> by pasting its `DATABASE_URL` into `.env.local`.)*

---

## Deploying Live on Render

This repository includes a [`render.yaml`](./render.yaml) Blueprint that sets up both the Node web service (`geo-rescue`) and a managed PostgreSQL database (`geo-rescue-db`).

1. Push `C:\Rahul\geo-rescue` to a GitHub/GitLab repository.
2. Open the [Render Dashboard](https://dashboard.render.com/), click **New + → Blueprint**, and select your repository.
3. Render reads `render.yaml` and automatically configures:
   - **Build Command:** `npm install --include=dev && npm run build`
   - **Start Command:** `npm start`
   - **Health Check Path:** `/api/health`
   - **Environment Variables:** `NODE_ENV=production`, `RESPONDER_SESSION_SECRET` (auto-generated), and `DATABASE_URL` (linked to `geo-rescue-db`).
4. Once deployed, open your Render URL:
   - Victim SOS Site: `https://<your-service>.onrender.com/`
   - Responder Site: `https://<your-service>.onrender.com/responder`
