import type { Env, User } from './index';
import { json } from './index';
import { getPlanLimits } from './middleware';

export async function handleAlertChannels(request: Request, env: Env, user: User, path: string): Promise<Response> {
  const channelId = path.replace('/api/channels', '').split('/').filter(Boolean)[0];

  // LIST
  if (!channelId && request.method === 'GET') {
    const channels = await env.DB.prepare(
      'SELECT id, type, name, config, enabled, created_at FROM alert_channels WHERE user_id = ? ORDER BY created_at DESC'
    ).bind(user.id).all();
    return json({ channels: channels.results.map((c: any) => ({ ...c, config: JSON.parse(c.config) })) });
  }

  // CREATE
  if (!channelId && request.method === 'POST') {
    const limits = getPlanLimits(user.plan);
    const count = await env.DB.prepare('SELECT COUNT(*) as c FROM alert_channels WHERE user_id = ?').bind(user.id).first<{ c: number }>();
    if ((count?.c || 0) >= limits.channels) {
      return json({ error: `Plan limit reached (${limits.channels} alert channels).` }, 403);
    }

    const body = await request.json() as any;
    const type = body.type; // 'webhook', 'email', 'slack', 'discord'
    const name = body.name || type;

    if (!['webhook', 'email', 'slack', 'discord'].includes(type)) {
      return json({ error: 'type must be webhook, email, slack, or discord' }, 400);
    }

    // Validate config
    const config: any = {};
    if (type === 'webhook') {
      if (!body.url) return json({ error: 'url required for webhook' }, 400);
      config.url = body.url;
      config.headers = body.headers || {};
    } else if (type === 'email') {
      if (!body.email) return json({ error: 'email required' }, 400);
      config.email = body.email;
    } else if (type === 'slack' || type === 'discord') {
      if (!body.webhook_url) return json({ error: 'webhook_url required' }, 400);
      config.webhook_url = body.webhook_url;
    }

    const id = crypto.randomUUID();
    await env.DB.prepare(
      'INSERT INTO alert_channels (id, user_id, type, name, config) VALUES (?, ?, ?, ?, ?)'
    ).bind(id, user.id, type, name, JSON.stringify(config)).run();

    return json({ id, type, name, config }, 201);
  }

  // UPDATE
  if (channelId && request.method === 'PUT') {
    const body = await request.json() as any;
    const fields: string[] = [];
    const values: any[] = [];

    if (body.name !== undefined) { fields.push('name = ?'); values.push(body.name); }
    if (body.enabled !== undefined) { fields.push('enabled = ?'); values.push(body.enabled ? 1 : 0); }
    if (body.config !== undefined) { fields.push('config = ?'); values.push(JSON.stringify(body.config)); }

    if (fields.length === 0) return json({ error: 'Nothing to update' }, 400);

    values.push(channelId, user.id);
    await env.DB.prepare(
      `UPDATE alert_channels SET ${fields.join(', ')} WHERE id = ? AND user_id = ?`
    ).bind(...values).run();

    return json({ updated: true });
  }

  // DELETE
  if (channelId && request.method === 'DELETE') {
    await env.DB.prepare('DELETE FROM alert_channels WHERE id = ? AND user_id = ?').bind(channelId, user.id).run();
    return json({ deleted: true });
  }

  return json({ error: 'Method not allowed' }, 405);
}
