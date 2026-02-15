import type { Env } from './index';
import { sendAlerts } from './alerter';

// Runs every minute via cron trigger
export async function checkMissedPings(env: Env) {
  const now = new Date();
  const nowISO = now.toISOString();

  // Find monitors that are overdue (interval-based)
  // A monitor is overdue if: now - last_ping_at > expected_interval_seconds + grace_seconds
  const monitors = await env.DB.prepare(`
    SELECT m.id, m.user_id, m.name, m.slug, m.status, m.expected_interval_seconds,
           m.grace_seconds, m.last_ping_at, m.last_alert_at, m.alert_count
    FROM monitors m
    WHERE m.expected_interval_seconds IS NOT NULL
      AND m.status != 'new'
      AND m.last_ping_at IS NOT NULL
  `).all();

  for (const m of monitors.results as any[]) {
    const lastPing = new Date(m.last_ping_at).getTime();
    const deadline = lastPing + (m.expected_interval_seconds + m.grace_seconds) * 1000;

    if (now.getTime() > deadline) {
      // Monitor is overdue
      if (m.status === 'up' || m.status === 'degraded') {
        // First miss — mark as missed
        await env.DB.prepare(
          'UPDATE monitors SET status = ?, last_alert_at = ?, alert_count = 1 WHERE id = ?'
        ).bind('missed', nowISO, m.id).run();

        await sendAlerts(env, m.user_id, m.id, 'missed',
          `⚠️ ${m.name} missed its expected check-in. Last ping: ${m.last_ping_at}`);
      } else if (m.status === 'missed') {
        // Continued miss — escalate to down after 3x the interval
        const downThreshold = lastPing + (m.expected_interval_seconds * 3 + m.grace_seconds) * 1000;
        if (now.getTime() > downThreshold) {
          await env.DB.prepare(
            'UPDATE monitors SET status = ?, alert_count = alert_count + 1 WHERE id = ?'
          ).bind('down', m.id).run();

          // Only alert if cooldown passed (don't spam)
          const lastAlert = m.last_alert_at ? new Date(m.last_alert_at).getTime() : 0;
          const cooldown = Math.min(m.expected_interval_seconds * 1000, 3600000); // max 1hr cooldown
          if (now.getTime() - lastAlert > cooldown) {
            await env.DB.prepare('UPDATE monitors SET last_alert_at = ? WHERE id = ?').bind(nowISO, m.id).run();
            await sendAlerts(env, m.user_id, m.id, 'down',
              `🚨 ${m.name} is DOWN. No pings received since ${m.last_ping_at}`);
          }
        }
      } else if (m.status === 'down') {
        // Already down — periodic reminders with exponential backoff
        const lastAlert = m.last_alert_at ? new Date(m.last_alert_at).getTime() : 0;
        const backoff = Math.min(3600000 * Math.pow(2, m.alert_count - 2), 86400000); // max 24hr
        if (now.getTime() - lastAlert > backoff) {
          await env.DB.prepare(
            'UPDATE monitors SET last_alert_at = ?, alert_count = alert_count + 1 WHERE id = ?'
          ).bind(nowISO, m.id).run();
          await sendAlerts(env, m.user_id, m.id, 'down',
            `🚨 ${m.name} is still DOWN (${m.alert_count + 1} alerts). Last ping: ${m.last_ping_at}`);
        }
      }
    }
  }

  // Clean up old pings based on plan limits
  await env.DB.prepare(`
    DELETE FROM pings WHERE received_at < datetime('now', '-365 days')
  `).run();

  // Clean up expired sessions and magic links
  await env.DB.prepare(`DELETE FROM sessions WHERE expires_at < datetime('now')`).run();
  await env.DB.prepare(`DELETE FROM magic_links WHERE expires_at < datetime('now')`).run();
}
