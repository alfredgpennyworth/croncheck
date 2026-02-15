import { handleAuth } from './auth';
import { handlePing } from './pings';
import { handleMonitors } from './monitors';
import { handleAlertChannels } from './channels';
import { checkMissedPings } from './checker';
import { cors, authenticate, authenticateApiKey, hashSHA256 } from './middleware';

export interface Env {
  DB: D1Database;
  RESEND_API_KEY: string;
  APP_URL: string;
  API_URL: string;
  JWT_SECRET: string;
}

export interface User {
  id: string;
  email: string;
  plan: string;
}

function json(data: any, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return cors(new Response(null, { status: 204 }));
    }

    const url = new URL(request.url);
    const path = url.pathname;

    try {
      // Health
      if (path === '/api/health') {
        return cors(json({ status: 'ok', ts: new Date().toISOString() }));
      }

      // Ping endpoints — API key auth
      if (path.startsWith('/api/ping/')) {
        return cors(await handlePing(request, env, path));
      }

      // Public status
      if (path.startsWith('/api/status/') && request.method === 'GET') {
        const slug = path.replace('/api/status/', '');
        const monitor = await env.DB.prepare(
          'SELECT id, name, slug, status, last_ping_at FROM monitors WHERE slug = ?'
        ).bind(slug).first();
        if (!monitor) return cors(json({ error: 'Not found' }, 404));

        const pings = await env.DB.prepare(
          'SELECT received_at, duration_ms, exit_code FROM pings WHERE monitor_id = ? ORDER BY received_at DESC LIMIT 20'
        ).bind(monitor.id).all();
        return cors(json({ ...monitor, recent_pings: pings.results }));
      }

      // Auth (public)
      if (path.startsWith('/api/auth/')) {
        return cors(await handleAuth(request, env, path));
      }

      // --- Authenticated routes ---
      const user = await authenticate(request, env);
      if (!user) return cors(json({ error: 'Unauthorized' }, 401));

      // Dashboard
      if (path === '/api/dashboard' && request.method === 'GET') {
        const monitors = await env.DB.prepare(
          'SELECT id, name, slug, status, schedule_cron, expected_interval_seconds, grace_seconds, last_ping_at, created_at FROM monitors WHERE user_id = ? ORDER BY created_at DESC'
        ).bind(user.id).all();

        const stats = await env.DB.prepare(
          `SELECT COUNT(*) as total,
            SUM(CASE WHEN status='up' THEN 1 ELSE 0 END) as healthy,
            SUM(CASE WHEN status='down' THEN 1 ELSE 0 END) as down,
            SUM(CASE WHEN status='missed' THEN 1 ELSE 0 END) as missed
          FROM monitors WHERE user_id = ?`
        ).bind(user.id).first();

        return cors(json({ monitors: monitors.results, stats }));
      }

      // Monitors CRUD
      if (path.startsWith('/api/monitors')) {
        return cors(await handleMonitors(request, env, user, path));
      }

      // Alert channels
      if (path.startsWith('/api/channels')) {
        return cors(await handleAlertChannels(request, env, user, path));
      }

      // API keys
      if (path.startsWith('/api/keys')) {
        return cors(await handleKeys(request, env, user, path));
      }

      return cors(json({ error: 'Not found' }, 404));
    } catch (err: any) {
      console.error('Error:', err.message, err.stack);
      return cors(json({ error: 'Internal server error' }, 500));
    }
  },

  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(checkMissedPings(env));
  },
};

async function handleKeys(request: Request, env: Env, user: User, path: string): Promise<Response> {
  if (request.method === 'GET') {
    const keys = await env.DB.prepare(
      'SELECT id, name, key_prefix, created_at FROM api_keys WHERE user_id = ? ORDER BY created_at DESC'
    ).bind(user.id).all();
    return json({ keys: keys.results });
  }

  if (request.method === 'POST') {
    const body = await request.json() as any;
    const name = body.name || 'Default';
    const key = 'ck_' + crypto.randomUUID().replace(/-/g, '');
    const keyHash = await hashSHA256(key);
    const id = crypto.randomUUID();

    await env.DB.prepare(
      'INSERT INTO api_keys (id, user_id, key_hash, key_prefix, name, created_at) VALUES (?, ?, ?, ?, ?, datetime("now"))'
    ).bind(id, user.id, keyHash, key.substring(0, 10), name).run();

    return json({ id, name, key, prefix: key.substring(0, 10), note: 'Save this key — it won\'t be shown again.' }, 201);
  }

  if (request.method === 'DELETE') {
    const keyId = path.split('/').pop();
    await env.DB.prepare('DELETE FROM api_keys WHERE id = ? AND user_id = ?').bind(keyId, user.id).run();
    return json({ deleted: true });
  }

  return json({ error: 'Method not allowed' }, 405);
}

export { json };
