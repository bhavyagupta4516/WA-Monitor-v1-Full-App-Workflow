'use strict';
const cron = require('node-cron');
const db = require('../db/supabase');
const slack = require('../slack/notifier');
const logger = require('../logger');

// Helper: build per-CSM stats for manager rollup
async function buildCsmStats(csm) {
  const slaMins = csm.sla_minutes || 60;
  const messages = await db.getRecentMessagesForCSM(csm.id, 16);
  const pending = messages.filter(m => m.status === 'pending');
  const breaches = pending.filter(m =>
    (Date.now() - new Date(m.received_at).getTime()) > slaMins * 60 * 1000
  ).length;
  return { name: csm.name, waStatus: csm.wa_status, pending: pending.length, breaches, total: messages.length };
}

// Every 5 minutes: check for SLA breaches across all pending messages
function startSLAChecker() {
  cron.schedule('*/5 * * * *', async () => {
    try {
      const pending = await db.getPendingMessages();
      if (pending.length === 0) return;

      const now = Date.now();
      for (const msg of pending) {
        const timer = msg.sla_timers?.[0];
        if (!timer) continue;

        const isBreached = now > new Date(timer.sla_deadline).getTime();
        if (!isBreached || timer.breach_alerted) continue;

        const csm = await db.getCSMById(msg.csm_id);
        if (!csm) continue;

        await slack.alertSLABreach(csm, msg);
        await db.markSLAAlerted(msg.id, 'breach');
        logger.info({ message_id: msg.id, group: msg.group_name, csm: csm.name }, 'SLA breach alerted');
      }
    } catch (err) {
      logger.error({ err: err.message }, 'SLA checker error');
    }
  }, { timezone: 'Asia/Kolkata' });

  logger.info('SLA checker running (every 5 min, IST)');
}

// 9:00 AM IST — morning brief for CSMs + team rollup for managers
function startMorningBrief() {
  cron.schedule('0 9 * * *', async () => {
    logger.info('Sending morning briefs');
    try {
      const csms = await db.getAllCSMs();

      // CSM briefs
      for (const csm of csms) {
        if (csm.wa_status !== 'connected') continue;
        const messages = await db.getRecentMessagesForCSM(csm.id, 16);
        const pending = messages.filter(m => m.status === 'pending');
        await slack.sendMorningBrief(csm, pending);
      }

      // Manager team rollup
      const managerGroups = await db.getManagersWithCSMs();
      for (const { managerId, managerSlackId, managerName, csms: reportees } of managerGroups) {
        const csmStats = await Promise.all(reportees.map(buildCsmStats));
        await slack.sendManagerTeamRollup(managerSlackId, managerName, managerId, csmStats);
        logger.info({ managerSlackId, csmCount: reportees.length }, 'Manager rollup sent');
      }
    } catch (err) {
      logger.error({ err: err.message }, 'Morning brief error');
    }
  }, { timezone: 'Asia/Kolkata' });

  logger.info('Morning brief scheduled (9:00 AM IST)');
}

// 6:00 PM IST — EOD brief for all connected CSMs
function startEODBrief() {
  cron.schedule('0 18 * * *', async () => {
    logger.info('Sending EOD briefs');
    try {
      const csms = await db.getAllCSMs();
      for (const csm of csms) {
        if (csm.wa_status !== 'connected') continue;
        const messages = await db.getRecentMessagesForCSM(csm.id, 9); // last 9 hours
        const answered = messages.filter(m => m.response_time_s != null);
        const avgResponseMin = answered.length
          ? Math.floor(answered.reduce((s, m) => s + m.response_time_s, 0) / answered.length / 60)
          : 0;

        await slack.sendEODBrief(csm, {
          total: messages.length,
          answered: answered.length,
          breaches: messages.filter(m => m.status === 'pending' && (Date.now() - new Date(m.received_at).getTime()) > (csm.sla_minutes || 60) * 60 * 1000).length,
          open: messages.filter(m => m.status === 'pending').length,
          avgResponseMin
        });
      }
    } catch (err) {
      logger.error({ err: err.message }, 'EOD brief error');
    }
  }, { timezone: 'Asia/Kolkata' });

  logger.info('EOD brief scheduled (6:00 PM IST)');
}

module.exports = { startSLAChecker, startMorningBrief, startEODBrief };
