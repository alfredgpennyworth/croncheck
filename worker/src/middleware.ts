import type { Env, User } from './index';

export function cors(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set('Access-Control-Allow-Origin', '*');
  headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Api-Key');
  headers.set('Access-Control-Max-Age', '86400');
  return new Response(response.body, { status: response.status, headers });
}

export async function hashSHA256(input: string): Promise<string> {
  const encoded = new TextEncoder().encode(input);
  const hash = await crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(hash)).map(b => b.toString(16).padStart(2, '0')).join('');
}

export async function authenticate(request: Request, env: Env): Promise<User | null> {
  const auth = request.headers.get('Authorization');
  if (!auth?.startsWith('Bearer ')) return null;

  const token = auth.slice(7);
  const tokenHash = await hashSHA256(token);

  const session = await env.DB.prepare(
    `SELECT s.user_id, u.email, u.plan FROM sessions s
     JOIN users u ON s.user_id = u.id
     WHERE s.token_hash = ? AND s.expires_at > datetime('now')`
  ).bind(tokenHash).first<{ user_id: string; email: string; plan: string }>();

  if (!session) return null;
  return { id: session.user_id, email: session.email, plan: session.plan };
}

export async function authenticateApiKey(request: Request, env: Env): Promise<User | null> {
  const key = request.headers.get('X-Api-Key')
    || new URL(request.url).searchParams.get('key');
  if (!key) return null;

  const keyHash = await hashSHA256(key);
  const row = await env.DB.prepare(
    `SELECT ak.user_id, u.email, u.plan FROM api_keys ak
     JOIN users u ON ak.user_id = u.id
     WHERE ak.key_hash = ?`
  ).bind(keyHash).first<{ user_id: string; email: string; plan: string }>();

  if (!row) return null;
  return { id: row.user_id, email: row.email, plan: row.plan };
}

const PLAN_LIMITS: Record<string, { monitors: number; channels: number; history_days: number }> = {
  free: { monitors: 5, channels: 1, history_days: 7 },
  pro: { monitors: 50, channels: 10, history_days: 90 },
  team: { monitors: 200, channels: 50, history_days: 365 },
};

export function getPlanLimits(plan: string) {
  return PLAN_LIMITS[plan] || PLAN_LIMITS.free;
}
