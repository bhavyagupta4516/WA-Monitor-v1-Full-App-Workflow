'use strict';
const express = require('express');
const router = express.Router();
const db = require('../db/supabase');
const waha = require('../waha/client');
const logger = require('../logger');

// Step 1 — Register CSM and create WAHA session
// POST /api/onboard/register
router.post('/register', async (req, res) => {
  try {
    const { name, email, phone, slaMins } = req.body;
    if (!name || !email || !phone) {
      return res.status(400).json({ error: 'name, email, and phone are required' });
    }

    const parsedSlaMins = Math.min(Math.max(parseInt(slaMins, 10) || 60, 15), 480); // clamp 15–480 min

    // Build a safe session name from email prefix
    const sessionName = 'csm_' + email
      .split('@')[0]
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '')
      .slice(0, 20);

    // Create CSM record in DB
    const csm = await db.createCSM({ name, email, phone, wahaSession: sessionName, slaMins: parsedSlaMins });

    // Create and start WAHA session
    await waha.createSession(sessionName);
    await waha.startSession(sessionName);

    // Wire up webhook so WAHA notifies this app
    const webhookUrl = `${process.env.APP_URL}/webhooks/waha`;
    await waha.setWebhook(sessionName, webhookUrl);

    logger.info({ email, sessionName }, 'CSM registered');
    return res.json({ csmId: csm.id, sessionName });
  } catch (err) {
    logger.error({ err: err.message }, 'register failed');
    return res.status(500).json({ error: err.message });
  }
});

// Step 2 — Poll for QR code / connection status
// GET /api/onboard/qr/:sessionName
router.get('/qr/:sessionName', async (req, res) => {
  try {
    const { sessionName } = req.params;
    const status = await waha.getSessionStatus(sessionName);
    logger.info({ sessionName, wahaStatus: status }, 'QR poll');

    if (status === 'WORKING') {
      return res.json({ status: 'connected' });
    }

    if (status === 'SCAN_QR_CODE') {
      const qr = await waha.getQRCode(sessionName);
      logger.info({ sessionName, hasQR: !!qr }, 'QR fetch result');
      if (qr) return res.json({ status: 'qr_ready', qr });
      return res.json({ status: 'loading' });
    }

    logger.info({ sessionName, wahaStatus: status }, 'QR poll — unexpected status');
    return res.json({ status: status.toLowerCase() });
  } catch (err) {
    logger.error({ err: err.message }, 'QR poll error');
    return res.status(500).json({ error: err.message });
  }
});

// Step 3 — List WhatsApp groups for CSM to choose
// GET /api/onboard/groups/:sessionName
router.get('/groups/:sessionName', async (req, res) => {
  try {
    const groups = await waha.getGroups(req.params.sessionName);
    return res.json(groups);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// Step 3b — Save selected groups
// POST /api/onboard/groups
router.post('/groups', async (req, res) => {
  try {
    const { csmId, groups } = req.body;
    if (!csmId || !groups?.length) {
      return res.status(400).json({ error: 'csmId and groups[] are required' });
    }
    await db.saveMonitoredGroups(csmId, groups);
    return res.json({ ok: true, saved: groups.length });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// Step 4 — Save Slack details and complete setup
// POST /api/onboard/complete
router.post('/complete', async (req, res) => {
  try {
    const { csmId, slackUserId, managerSlackId, managerName, role, reportees, slaMins } = req.body;
    if (!csmId || !slackUserId) {
      return res.status(400).json({ error: 'csmId and slackUserId are required' });
    }
    if (role && !['csm', 'manager'].includes(role)) {
      return res.status(400).json({ error: 'role must be "csm" or "manager"' });
    }
    await db.updateCSMSlack(csmId, {
      slackUserId,
      managerSlackId: managerSlackId || null,
      managerName: managerName || null,
      role: role || 'csm',
      reportees: Array.isArray(reportees) ? reportees : [],
      slaMins: slaMins || null
    });
    return res.json({ ok: true });
  } catch (err) {
    logger.error({ err: err.message }, 'complete failed');
    return res.status(500).json({ error: err.message });
  }
});

module.exports = router;
