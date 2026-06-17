# WA Monitor — Session Handoff

> **Goal for this build:** Get a working Railway deployment, test with 2-3 CSMs, fix all edge cases, then push clean to GitHub.
> **Repo:** `https://github.com/bhavyagupta4516/Client-Monitoring-v1---demo` (keep private until validated)
> **Owner:** Bhavya Gupta · bhavya.gupta@limechat.ai
> **Supabase project:** `https://iduhmcxonwjcajnjrnkh.supabase.co`

---

## What this app does

WhatsApp group monitoring for Limechat's internal CSM team.

- Each CSM connects their WhatsApp via QR code on the onboarding page
- App watches their selected WhatsApp groups
- Classifies every incoming message: intent + urgency + sentiment
- Sends Slack DMs for: urgent messages, SLA breaches, WhatsApp disconnects
- Daily morning brief + EOD brief per CSM via Slack
- Manager gets morning team rollup with a link to the manager dashboard
- Manager dashboard: full team view, per-CSM drill-in, live message feed

---

## Deployment plan (Phase 1 — Railway)

Each CSM deploys their own Railway project. Two services per project:

```
CSM's Railway project
├── wa-monitor   ← Node.js app (built from this GitHub repo)
└── waha         ← WAHA Core (Docker image: devlikeapro/waha)
```

- WAHA Core = 1 WhatsApp session per instance → perfect for one CSM per project
- `WAHA_BASE_URL` uses Railway private networking: `http://waha.railway.internal:3000`
- `APP_URL` = the Railway public domain of the Node.js service
- All CSM projects share the **same Supabase DB** and **same Slack bot token**
- Registration via GitHub Pages → saves to shared Supabase → links CSM to their Railway app

**Phase 2 (after validation):** Tech team deploys on company infra with Docker Compose. Not in scope for this build.

---

## Current codebase — what is already done

All changes below are already written to local files. Do NOT redo them.

### Bugs fixed

| File | Bug | Fix |
|---|---|---|
| `src/index.js` | `APP_URL` not in required env vars — webhook becomes `undefined/webhooks/waha` | Added `APP_URL` to `REQUIRED` array |
| `src/routes/webhook.js` | `const groupJid = msg.to \|\| msg.from` — uses session's own JID, silently drops all group messages | Changed to `const groupJid = msg.from` |
| `src/sla/tracker.js` | EOD brief "breaches" counted all pending high-urgency messages, not actual SLA deadline breaches | Now checks `(Date.now() - received_at) > sla_minutes * 60 * 1000` |

### Features added

| Feature | Files changed |
|---|---|
| Per-CSM SLA window (15–480 min, default 60) | `db/supabase.js`, `routes/onboard.js`, `routes/webhook.js`, `sla/tracker.js`, `views/onboard.html` |
| Manager also gets WhatsApp disconnect alert | `slack/notifier.js` |
| Manager morning rollup with Slack button → dashboard link | `slack/notifier.js`, `sla/tracker.js`, `db/supabase.js` |
| Manager dashboard API: `GET /api/dashboard/manager/:managerId` | `routes/dashboard.js` |
| `/manager` page route | `index.js` |
| SLA picker UI (30min / 1hr / 2hr / 4hr) in onboarding Step 4 | `views/onboard.html` |
| `getManagersWithCSMs()` DB helper | `db/supabase.js` |

---

## File structure

```
wa-monitor/
├── src/
│   ├── index.js                  ← Express app (done)
│   ├── logger.js                 ← Pino logger (done)
│   ├── classifier/
│   │   └── keyword.js            ← Message classifier (done — do not change)
│   ├── db/
│   │   └── supabase.js           ← All DB functions (done)
│   ├── routes/
│   │   ├── dashboard.js          ← CSM + manager API (done)
│   │   ├── onboard.js            ← Register, QR, groups, complete (done)
│   │   └── webhook.js            ← WAHA webhook handler (done)
│   ├── sla/
│   │   └── tracker.js            ← SLA checker + cron jobs (done)
│   ├── slack/
│   │   └── notifier.js           ← All Slack alerts (done — welcome DM still needed)
│   ├── waha/
│   │   └── client.js             ← WAHA HTTP client (done — keep as-is for Railway)
│   └── views/
│       ├── onboard.html          ← 5-step onboarding UI (done — minor tweak needed)
│       ├── dashboard.html        ← CSM dashboard (done)
│       └── manager.html          ← Manager dashboard (NOT BUILT YET)
├── docs/
│   └── index.html                ← GitHub Pages registration page (NOT BUILT YET)
├── .env.example                  ← Needs update
├── Dockerfile                    ← Exists — review for Railway compatibility
└── package.json                  ← No new dependencies needed
```

---

## Supabase schema

Run in Supabase SQL Editor. Use `IF NOT EXISTS` / `IF NOT EXISTS` so it's safe to re-run.

```sql
-- Core tables
CREATE TABLE IF NOT EXISTS csms (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name             text NOT NULL,
  email            text UNIQUE NOT NULL,
  phone            text,
  waha_session     text UNIQUE,
  wa_status        text DEFAULT 'disconnected',
  slack_user_id    text,
  manager_slack_id text,
  manager_name     text,
  role             text DEFAULT 'csm',
  reportees        jsonb DEFAULT '[]',
  sla_minutes      integer NOT NULL DEFAULT 60,
  created_at       timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS monitored_groups (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  csm_id      uuid REFERENCES csms(id) ON DELETE CASCADE,
  group_jid   text NOT NULL,
  group_name  text,
  active      boolean DEFAULT true,
  created_at  timestamptz DEFAULT now(),
  UNIQUE(csm_id, group_jid)
);

CREATE TABLE IF NOT EXISTS messages (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  csm_id          uuid REFERENCES csms(id) ON DELETE CASCADE,
  group_jid       text,
  group_name      text,
  wa_message_id   text UNIQUE,
  sender_phone    text,
  sender_name     text,
  body            text,
  intent          text DEFAULT 'general',
  sentiment       text DEFAULT 'neutral',
  urgency         text DEFAULT 'low',
  status          text DEFAULT 'pending',
  answered_at     timestamptz,
  response_time_s integer,
  received_at     timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sla_timers (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id         uuid REFERENCES messages(id) ON DELETE CASCADE,
  sla_deadline       timestamptz NOT NULL,
  breach_alerted     boolean DEFAULT false,
  escalation_alerted boolean DEFAULT false,
  created_at         timestamptz DEFAULT now(),
  UNIQUE(message_id)
);

-- Migration: add sla_minutes if table already existed without it
ALTER TABLE csms ADD COLUMN IF NOT EXISTS sla_minutes integer NOT NULL DEFAULT 60;

-- RLS: allow GitHub Pages registration form to insert CSMs using anon key
ALTER TABLE csms ENABLE ROW LEVEL SECURITY;
CREATE POLICY IF NOT EXISTS "allow_public_insert" ON csms FOR INSERT WITH CHECK (true);
```

---

## Environment variables

### Railway — Node.js service
Set these in Railway → wa-monitor service → Variables:

```env
SUPABASE_URL=https://iduhmcxonwjcajnjrnkh.supabase.co
SUPABASE_SERVICE_KEY=sb_secret_8-B3u_UKspXNYB0lrhYgD_Q_7B6YAudt
SLACK_BOT_TOKEN=xoxb-...
WAHA_BASE_URL=http://waha.railway.internal:3000
WAHA_API_KEY=<same value as WHATSAPP_API_KEY set on the WAHA service>
APP_URL=https://<the Railway public domain of the Node.js service>
PORT=3000
NODE_ENV=production
```

### Railway — WAHA service
Set these in Railway → waha service → Variables:

```env
WHATSAPP_API_KEY=<any secret string — make it up>
```

### Important: APP_URL
`APP_URL` must be the public Railway URL of the Node.js service (e.g. `https://zoological-surprise-production.up.railway.app`). Get it from Railway → wa-monitor service → Settings → Domains. Set it AFTER the first deploy — the URL is only known then.

---

## What still needs to be built

Build in order. Each step is small and self-contained.

---

### 1. `sendWelcomeDM` in `src/slack/notifier.js`

After onboarding completes, send the CSM a Slack DM with their dashboard link.

Add this function before `module.exports`:

```js
async function sendWelcomeDM(csm, groupCount) {
  if (!csm.slack_user_id) return;
  const firstName = csm.name.split(' ')[0];
  const dashboardUrl = `${process.env.APP_URL}/dashboard?csm=${csm.id}`;
  await sendDM(
    csm.slack_user_id,
    `✅ *WA Monitor is live, ${firstName}!*\n` +
    `Monitoring *${groupCount} group${groupCount !== 1 ? 's' : ''}*. ` +
    `You'll get Slack alerts here for urgent messages and SLA breaches.\n\n` +
    `📊 *Your dashboard:* ${dashboardUrl}\n` +
    `➕ Add or remove groups anytime from your dashboard.`
  );
}
```

Add `sendWelcomeDM` to `module.exports`.

Then in `src/routes/onboard.js`, at the end of `POST /api/onboard/complete`:

```js
// Send welcome DM after setup
try {
  const csm = await db.getCSMById(csmId);
  const groups = await db.getMonitoredGroups(csmId);
  await slack.sendWelcomeDM(csm, groups.length);
} catch (e) {
  logger.warn({ err: e.message }, 'Welcome DM failed — non-fatal');
}
```

---

### 2. `GET /api/onboard/session/:csmId` in `src/routes/onboard.js`

Needed so the onboard page can resume a session when a CSM arrives via `?csm=UUID` from GitHub Pages.

```js
router.get('/session/:csmId', async (req, res) => {
  try {
    const csm = await db.getCSMById(req.params.csmId);
    if (!csm) return res.status(404).json({ error: 'CSM not found' });
    return res.json({ sessionName: csm.waha_session || null, name: csm.name });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});
```

---

### 3. Update `src/views/onboard.html` — handle `?csm=UUID`

When a CSM arrives from the GitHub Pages registration page, they already have a record in the DB. Skip Step 1 and go straight to QR.

Add this at the very top of the `<script>` block (before `let csmId = null`):

```js
// Check if CSM already registered via GitHub Pages
const _urlParams = new URLSearchParams(window.location.search);
const _urlCsmId = _urlParams.get('csm');
```

Then after the variable declarations (`let csmId = null; let sessionName = null; ...`), add:

```js
// Auto-start if arriving from registration page
if (_urlCsmId) {
  csmId = _urlCsmId;
  fetch('/api/onboard/session/' + _urlCsmId)
    .then(r => r.json())
    .then(data => {
      if (data.sessionName) {
        sessionName = data.sessionName;
        // Session exists — go straight to QR polling
        goTo(2);
        startQRPolling();
      } else {
        // CSM registered but no session yet — trigger registration then QR
        fetch('/api/onboard/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ csmId: _urlCsmId }) // server reads from DB
        }).then(() => { goTo(2); startQRPolling(); });
      }
    })
    .catch(() => goTo(2));
}
```

Also update `POST /api/onboard/register` in `onboard.js` to handle the case where `csmId` is passed (CSM already exists in DB — just create the WAHA session, don't insert again). Check if `req.body.csmId` exists and if so, load from DB instead of creating a new record.

---

### 4. Build `src/views/manager.html`

Full-page manager team dashboard. API already built at `GET /api/dashboard/manager/:managerId`.

**URL format:** `/manager?id=UUID`

**API response shape:**
```json
{
  "manager": { "id": "uuid", "name": "Sanjay Mehta" },
  "team": [{
    "id": "uuid",
    "name": "Riya Sharma",
    "wa_status": "connected",
    "sla_minutes": 60,
    "groups": 3,
    "stats": {
      "total": 24, "pending": 4, "answered": 20,
      "breaches": 1, "escalations": 2, "avgResponseMin": 18
    },
    "recentMessages": [
      {
        "id": "uuid", "body": "...", "group_name": "...",
        "intent": "escalation", "urgency": "high",
        "status": "pending", "received_at": "...", "sender_name": "..."
      }
    ]
  }]
}
```

**Page requirements:**
- On load: read `?id=UUID` from URL → `fetch('/api/dashboard/manager/UUID')`
- If no `?id` param: show "Enter your manager ID" input and a Go button
- Auto-refresh every 30 seconds (re-fetch, re-render)
- Team overview: one card per CSM
  - Green/red dot for WhatsApp connection status
  - Name, email
  - Stats row: X open · X breaches · X escalations · avg Xmin
  - Monitored groups count
- Click card → expands to show last 10 messages
  - Each message: group name, sender, body (truncated), intent badge, urgency badge, time ago, status (pending/answered)
  - Intent badge colours: escalation=red, bug=orange, request=blue, general=grey
  - Urgency badge colours: critical=red, high=orange, medium=yellow, low=grey
- Header: "Team Dashboard — [Manager Name]" + last refreshed time
- Visual style: match `onboard.html` (same font, same WhatsApp green #25d366 palette, white cards, border-radius: 16px)
- Mobile responsive

---

### 5. Build `docs/index.html` — GitHub Pages registration page

Hosts at: `bhavyagupta4516.github.io/Client-Monitoring-v1---demo`

Enable in GitHub: Settings → Pages → Source: Deploy from `/docs` folder → `main` branch.

**Flow:**
1. Form collects: Full Name, Work Email, WhatsApp Phone (digits + country code), Slack Member ID, Manager's Slack ID (optional), SLA window (pill picker)
2. On submit: POST to Supabase REST using anon key — inserts row into `csms` table
3. Gets back the new `id`
4. Shows success screen:
   - Big button: "Open Your Monitor App →" → links to `https://APP_URL/?csm=UUID`
   - Secondary: "Bookmark your dashboard: `https://APP_URL/dashboard?csm=UUID`"
   - Instruction: "You'll need to scan a QR code in WhatsApp — takes 2 minutes"

**Important:** `APP_URL` is hardcoded in this file — update it after Railway deployment is confirmed working.

```html
<script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.min.js"></script>
<script>
  const { createClient } = supabase;
  const db = createClient(
    'https://iduhmcxonwjcajnjrnkh.supabase.co',
    'sb_publishable_iKhI5luvBwUxrslWn7CoUQ_t6kcT2H9'  // anon key — safe for browser
  );
  const APP_URL = 'https://REPLACE-WITH-RAILWAY-URL';   // set after Railway deploy
</script>
```

**Supabase RLS note:** The anon key can only INSERT (policy already set in schema above). It cannot read, update, or delete — safe to expose in browser.

---

### 6. Update `.env.example`

```env
# ─── Required on Railway (Node.js service) ────────────────────────────────────
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_SERVICE_KEY=sb_secret_...
SLACK_BOT_TOKEN=xoxb-...
WAHA_BASE_URL=http://waha.railway.internal:3000
WAHA_API_KEY=your-waha-secret-key
APP_URL=https://your-railway-app.up.railway.app
PORT=3000
NODE_ENV=production

# ─── Required on Railway (WAHA service) ───────────────────────────────────────
# WHATSAPP_API_KEY=your-waha-secret-key   (same value as WAHA_API_KEY above)
```

---

## Railway deployment steps (for testing with 2-3 CSMs)

After the code is built and working locally, do this for the initial test deployment:

1. Go to Railway → New Project → Deploy from GitHub repo → select this repo
2. Railway will detect the Dockerfile and deploy the Node.js app
3. Add a second service: New Service → Docker Image → `devlikeapro/waha`
4. On the WAHA service → Variables → add `WHATSAPP_API_KEY=any-secret-you-choose`
5. On the Node.js service → Variables → add all 6 env vars listed above
6. Get the public domain from Node.js service → Settings → Networking → Generate Domain
7. Set that domain as `APP_URL` in the Node.js service variables
8. Redeploy the Node.js service after setting `APP_URL`
9. Hit `/health` — should return `{"status":"ok",...}`
10. Open the app URL — onboarding page should load

---

## Build order for the new chat

```
1. Add sendWelcomeDM to src/slack/notifier.js
   + call it from POST /api/onboard/complete in onboard.js

2. Add GET /api/onboard/session/:csmId to onboard.js
   + update POST /api/onboard/register to handle existing csmId

3. Update src/views/onboard.html
   → handle ?csm=UUID param at page load (skip Step 1 if present)

4. Build src/views/manager.html
   → full team dashboard page (most work in this step)

5. Build docs/index.html
   → GitHub Pages registration form

6. Update .env.example

7. Review Dockerfile — confirm it works for Railway
   (should be: FROM node:20-alpine, COPY, npm ci --production, CMD ["node","src/index.js"])

8. Deploy to Railway following the steps above

9. Test the full flow end-to-end:
   - Hit /health ✅
   - Register a test CSM ✅
   - Scan QR ✅
   - Select groups ✅
   - Send a test message from another phone ✅
   - Confirm message appears in Supabase ✅
   - Confirm Slack alert fires ✅
   - Wait 5 min — confirm SLA checker runs ✅
   - Check manager dashboard ✅

10. Fix any issues found during testing

11. Once working: push clean to GitHub, make repo public
```

---

## What must NOT change (already correct)

- `src/classifier/keyword.js` — complete, do not touch
- `src/logger.js` — complete, do not touch
- `src/waha/client.js` — keep as-is for Railway (global WAHA client is correct here)
- `src/routes/dashboard.js` — complete, do not touch
- `src/routes/webhook.js` — bugs already fixed, do not touch
- `src/sla/tracker.js` — complete, do not touch
- `src/db/supabase.js` — complete, do not touch
- All Slack alert logic — complete, do not touch

---

## Classifier reference

Intent (first match wins): `escalation → bug → feature_request → request → acknowledgement → general`

Urgency (first match wins): `critical → high → medium → low`

- Escalation always → minimum `high` urgency + `negative` sentiment
- Acknowledgements (thanks / ok / noted / 👍) → silently skipped, no DB write, no alert
- Immediate Slack alert when: `urgency === 'critical' || urgency === 'high' || intent === 'escalation'`

---

## Slack alerts reference

| Alert | Trigger | Who gets it |
|---|---|---|
| Urgent message | high/critical urgency or escalation intent | CSM + manager (escalation only) |
| SLA breach | unanswered past `sla_minutes` | CSM + manager |
| WhatsApp disconnected | WAHA session drops | CSM + manager |
| Morning brief | 9:00 AM IST | Each connected CSM |
| Manager team rollup | 9:00 AM IST | Each manager (with dashboard link button) |
| EOD brief | 6:00 PM IST | Each connected CSM |
| Welcome DM | Onboarding complete | CSM only |

---

## Credentials

- **Supabase URL:** `https://iduhmcxonwjcajnjrnkh.supabase.co`
- **Supabase anon key** (GitHub Pages): `sb_publishable_iKhI5luvBwUxrslWn7CoUQ_t6kcT2H9`
- **Supabase service key** (server): `sb_secret_8-B3u_UKspXNYB0lrhYgD_Q_7B6YAudt`
- **Slack token:** retrieve from api.slack.com → your app → OAuth & Permissions → Bot User OAuth Token
