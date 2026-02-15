import type { Env } from './index';

export async function sendAlerts(env: Env, userId: string, monitorId: string, type: string, message: string) {
  const channels = await env.DB.prepare(
    'SELECT id, type, config FROM alert_channels WHERE user_id = ? AND enabled = 1'
  ).bind(userId).all();

  for (const ch of channels.results as any[]) {
    const config = JSON.parse(ch.config);
    let status = 0;

    try {
      if (ch.type === 'webhook') {
        const res = await fetch(config.url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...config.headers },
          body: JSON.stringify({ type, monitor_id: monitorId, message, timestamp: new Date().toISOString() }),
        });
        status = res.status;
      } else if (ch.type === 'email') {
        const res = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            from: 'CronCheck Alerts <alerts@croncheck.dev>',
            to: config.email,
            subject: `[CronCheck] ${type === 'recovered' ? '✅ Recovered' : '🚨 Alert'}: ${message.substring(0, 80)}`,
            html: `<div style="font-family:-apple-system,sans-serif;max-width:480px;padding:32px 20px;">
              <p style="font-size:15px;color:#333;line-height:1.6;">${message}</p>
              <p style="color:#999;font-size:13px;margin-top:24px;">— CronCheck</p>
            </div>`,
          }),
        });
        status = res.status;
      } else if (ch.type === 'slack') {
        const res = await fetch(config.webhook_url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: message }),
        });
        status = res.status;
      } else if (ch.type === 'discord') {
        const res = await fetch(config.webhook_url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content: message }),
        });
        status = res.status;
      }
    } catch (err: any) {
      console.error(`Alert send failed (${ch.type}):`, err.message);
      status = -1;
    }

    // Log alert
    await env.DB.prepare(
      'INSERT INTO alerts (id, monitor_id, channel_id, type, message, response_status) VALUES (?, ?, ?, ?, ?, ?)'
    ).bind(crypto.randomUUID(), monitorId, ch.id, type, message, status).run();
  }
}
