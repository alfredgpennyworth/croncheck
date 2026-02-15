import type { Env } from './index';
import { json } from './index';
import { authenticateApiKey } from './middleware';

export async function handlePing(request: Request, env: Env, path: string): Promise<Response> {
  // Authenticate via API key
  const user = await authenticateApiKey(request, env);
  if (!user) return json({ error: 'Invalid API key. Pass via X-Api-Key header or ?key= param.' }, 401);

  const slug = path.replace('/api/ping/', '').split('/')[0];
  if (!slug) return json({ error: 'Monitor slug required' }, 400);

  // Find monitor
  const monitor = await env.DB.prepare(
    'SELECT id, user_id, status FROM monitors WHERE slug = ? AND user_id = ?'
  ).bind(slug, user.id).first<{ id: string; user_id: string; status: string }>();

  if (!monitor) return json({ error: 'Monitor not found' }, 404);

  // Parse optional body
  let durationMs: number | null = null;
  let exitCode: number | null = null;
  let message: string | null = null;

  if (request.method === 'POST') {
    try {
      const body = await request.json() as any;
      durationMs = body.duration_ms ?? body.duration ?? null;
      exitCode = body.exit_code ?? body.exitCode ?? null;
      message = body.message ?? null;
    } catch {
      // GET pings or empty body are fine
    }
  }

  // Also check query params
  const url = new URL(request.url);
  if (!durationMs) durationMs = parseInt(url.searchParams.get('duration_ms') || '') || null;
  if (exitCode === null) exitCode = parseInt(url.searchParams.get('exit_code') || '') ?? null;
  if (!message) message = url.searchParams.get('msg') || null;

  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const pingId = crypto.randomUUID();
  const now = new Date().toISOString();

  // Insert ping
  await env.DB.prepare(
    'INSERT INTO pings (id, monitor_id, received_at, duration_ms, exit_code, message, ip) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).bind(pingId, monitor.id, now, durationMs, exitCode, message, ip).run();

  // Determine new status
  let newStatus = 'up';
  if (exitCode !== null && exitCode !== 0) {
    newStatus = 'degraded';
  }

  // If recovering from down/missed, mark as recovered and trigger recovery alert
  const wasDown = monitor.status === 'down' || monitor.status === 'missed';

  // Update monitor
  await env.DB.prepare(
    'UPDATE monitors SET status = ?, last_ping_at = ?, alert_count = 0 WHERE id = ?'
  ).bind(newStatus, now, monitor.id).run();

  // Trigger recovery alert if was down
  if (wasDown) {
    await triggerRecoveryAlert(env, monitor.id, user.id);
  }

  return json({ ok: true, status: newStatus, ping_id: pingId });
}

async function triggerRecoveryAlert(env: Env, monitorId: string, userId: string) {
  const { sendAlerts } = await import('./alerter');
  const monitor = await env.DB.prepare('SELECT name, slug FROM monitors WHERE id = ?').bind(monitorId).first();
  if (monitor) {
    await sendAlerts(env, userId, monitorId, 'recovered', `✅ ${monitor.name} is back up and reporting.`);
  }
}
