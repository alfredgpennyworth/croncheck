import type { Env, User } from './index';
import { json } from './index';
import { getPlanLimits } from './middleware';

export async function handleMonitors(request: Request, env: Env, user: User, path: string): Promise<Response> {
  const parts = path.replace('/api/monitors', '').split('/').filter(Boolean);
  const monitorId = parts[0];
  const sub = parts[1]; // e.g., 'pings', 'alerts'

  // LIST
  if (!monitorId && request.method === 'GET') {
    const monitors = await env.DB.prepare(
      'SELECT id, name, slug, status, schedule_cron, expected_interval_seconds, grace_seconds, last_ping_at, created_at FROM monitors WHERE user_id = ? ORDER BY created_at DESC'
    ).bind(user.id).all();
    return json({ monitors: monitors.results });
  }

  // CREATE
  if (!monitorId && request.method === 'POST') {
    const limits = getPlanLimits(user.plan);
    const count = await env.DB.prepare('SELECT COUNT(*) as c FROM monitors WHERE user_id = ?').bind(user.id).first<{ c: number }>();
    if ((count?.c || 0) >= limits.monitors) {
      return json({ error: `Plan limit reached (${limits.monitors} monitors). Upgrade to add more.` }, 403);
    }

    const body = await request.json() as any;
    const name = body.name?.trim();
    if (!name) return json({ error: 'name is required' }, 400);

    let slug = body.slug?.trim()?.toLowerCase()?.replace(/[^a-z0-9-]/g, '-') || name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

    // Check slug uniqueness
    const existing = await env.DB.prepare('SELECT id FROM monitors WHERE slug = ?').bind(slug).first();
    if (existing) slug = slug + '-' + Math.random().toString(36).substring(2, 6);

    const id = crypto.randomUUID();
    const expectedInterval = body.expected_interval_seconds || body.interval || null;
    const graceSec = body.grace_seconds || body.grace || 300;
    const scheduleCron = body.schedule_cron || body.schedule || null;

    if (!expectedInterval && !scheduleCron) {
      return json({ error: 'Either expected_interval_seconds or schedule_cron is required' }, 400);
    }

    await env.DB.prepare(
      `INSERT INTO monitors (id, user_id, name, slug, schedule_cron, expected_interval_seconds, grace_seconds, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'new', datetime('now'))`
    ).bind(id, user.id, name, slug, scheduleCron, expectedInterval, graceSec).run();

    return json({
      id, name, slug, schedule_cron: scheduleCron, expected_interval_seconds: expectedInterval,
      grace_seconds: graceSec, status: 'new',
      ping_url: `${env.API_URL}/api/ping/${slug}`,
    }, 201);
  }

  // GET single
  if (monitorId && !sub && request.method === 'GET') {
    const monitor = await env.DB.prepare(
      'SELECT * FROM monitors WHERE id = ? AND user_id = ?'
    ).bind(monitorId, user.id).first();
    if (!monitor) return json({ error: 'Not found' }, 404);
    return json(monitor);
  }

  // GET pings for monitor
  if (monitorId && sub === 'pings' && request.method === 'GET') {
    const url = new URL(request.url);
    const limit = Math.min(parseInt(url.searchParams.get('limit') || '50'), 200);
    const pings = await env.DB.prepare(
      'SELECT id, received_at, duration_ms, exit_code, message FROM pings WHERE monitor_id = ? ORDER BY received_at DESC LIMIT ?'
    ).bind(monitorId, limit).all();
    return json({ pings: pings.results });
  }

  // GET alerts for monitor
  if (monitorId && sub === 'alerts' && request.method === 'GET') {
    const alerts = await env.DB.prepare(
      'SELECT id, type, message, sent_at FROM alerts WHERE monitor_id = ? ORDER BY sent_at DESC LIMIT 50'
    ).bind(monitorId).all();
    return json({ alerts: alerts.results });
  }

  // UPDATE
  if (monitorId && !sub && request.method === 'PUT') {
    const body = await request.json() as any;
    const fields: string[] = [];
    const values: any[] = [];

    if (body.name !== undefined) { fields.push('name = ?'); values.push(body.name); }
    if (body.schedule_cron !== undefined) { fields.push('schedule_cron = ?'); values.push(body.schedule_cron); }
    if (body.expected_interval_seconds !== undefined) { fields.push('expected_interval_seconds = ?'); values.push(body.expected_interval_seconds); }
    if (body.grace_seconds !== undefined) { fields.push('grace_seconds = ?'); values.push(body.grace_seconds); }

    if (fields.length === 0) return json({ error: 'Nothing to update' }, 400);

    values.push(monitorId, user.id);
    await env.DB.prepare(
      `UPDATE monitors SET ${fields.join(', ')} WHERE id = ? AND user_id = ?`
    ).bind(...values).run();

    return json({ updated: true });
  }

  // DELETE
  if (monitorId && !sub && request.method === 'DELETE') {
    await env.DB.prepare('DELETE FROM pings WHERE monitor_id = ?').bind(monitorId).run();
    await env.DB.prepare('DELETE FROM alerts WHERE monitor_id = ?').bind(monitorId).run();
    await env.DB.prepare('DELETE FROM monitors WHERE id = ? AND user_id = ?').bind(monitorId, user.id).run();
    return json({ deleted: true });
  }

  return json({ error: 'Method not allowed' }, 405);
}
