import type { Env } from './index';
import { json } from './index';
import { hashSHA256 } from './middleware';

export async function handleAuth(request: Request, env: Env, path: string): Promise<Response> {
  // POST /api/auth/login — send magic link
  if (path === '/api/auth/login' && request.method === 'POST') {
    const body = await request.json() as any;
    const email = body.email?.toLowerCase()?.trim();
    if (!email || !email.includes('@')) {
      return json({ error: 'Valid email required' }, 400);
    }

    const token = crypto.randomUUID() + '-' + crypto.randomUUID();
    const tokenHash = await hashSHA256(token);
    const id = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString(); // 15 min

    await env.DB.prepare(
      'INSERT INTO magic_links (id, email, token_hash, expires_at) VALUES (?, ?, ?, ?)'
    ).bind(id, email, tokenHash, expiresAt).run();

    const magicUrl = `${env.APP_URL}/auth/verify?token=${token}`;

    // Send email via Resend
    try {
      await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${env.RESEND_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: 'CronCheck <login@croncheck.dev>',
          to: email,
          subject: 'Sign in to CronCheck',
          html: `
            <div style="font-family: -apple-system, sans-serif; max-width: 480px; margin: 0 auto; padding: 40px 20px;">
              <h2 style="color: #000; margin-bottom: 24px;">Sign in to CronCheck</h2>
              <p style="color: #666; line-height: 1.6;">Click the button below to sign in. This link expires in 15 minutes.</p>
              <a href="${magicUrl}" style="display: inline-block; background: #000; color: #fff; padding: 12px 32px; border-radius: 6px; text-decoration: none; margin: 24px 0; font-weight: 500;">Sign in to CronCheck</a>
              <p style="color: #999; font-size: 13px;">If you didn't request this, you can safely ignore this email.</p>
            </div>
          `,
        }),
      });
    } catch (err) {
      console.error('Failed to send email:', err);
      return json({ error: 'Failed to send email' }, 500);
    }

    return json({ ok: true, message: 'Check your email for a sign-in link.' });
  }

  // GET /api/auth/verify?token=xxx — verify magic link
  if (path === '/api/auth/verify') {
    const url = new URL(request.url);
    const token = url.searchParams.get('token');
    if (!token) return json({ error: 'Token required' }, 400);

    const tokenHash = await hashSHA256(token);
    const link = await env.DB.prepare(
      `SELECT id, email FROM magic_links WHERE token_hash = ? AND used = 0 AND expires_at > datetime('now')`
    ).bind(tokenHash).first<{ id: string; email: string }>();

    if (!link) return json({ error: 'Invalid or expired link' }, 401);

    // Mark as used
    await env.DB.prepare('UPDATE magic_links SET used = 1 WHERE id = ?').bind(link.id).run();

    // Create or get user
    let user = await env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(link.email).first<{ id: string }>();
    if (!user) {
      const userId = crypto.randomUUID();
      await env.DB.prepare('INSERT INTO users (id, email) VALUES (?, ?)').bind(userId, link.email).run();
      user = { id: userId };
    }

    // Create session
    const sessionToken = crypto.randomUUID() + '-' + crypto.randomUUID();
    const sessionHash = await hashSHA256(sessionToken);
    const sessionId = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(); // 30 days

    await env.DB.prepare(
      'INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)'
    ).bind(sessionId, user.id, sessionHash, expiresAt).run();

    return json({ token: sessionToken, expires_at: expiresAt });
  }

  // POST /api/auth/logout
  if (path === '/api/auth/logout' && request.method === 'POST') {
    const auth = request.headers.get('Authorization');
    if (auth?.startsWith('Bearer ')) {
      const tokenHash = await hashSHA256(auth.slice(7));
      await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
    }
    return json({ ok: true });
  }

  // GET /api/auth/me
  if (path === '/api/auth/me') {
    const auth = request.headers.get('Authorization');
    if (!auth?.startsWith('Bearer ')) return json({ error: 'Unauthorized' }, 401);
    const tokenHash = await hashSHA256(auth.slice(7));
    const session = await env.DB.prepare(
      `SELECT u.id, u.email, u.plan, u.created_at FROM sessions s
       JOIN users u ON s.user_id = u.id
       WHERE s.token_hash = ? AND s.expires_at > datetime('now')`
    ).bind(tokenHash).first();
    if (!session) return json({ error: 'Unauthorized' }, 401);
    return json(session);
  }

  return json({ error: 'Not found' }, 404);
}
