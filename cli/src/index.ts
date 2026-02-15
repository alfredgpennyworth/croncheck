#!/usr/bin/env node

import https from 'node:https';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const VERSION = '0.1.0';
const DEFAULT_API = 'https://api.croncheck.dev';

interface Config {
  api_key?: string;
  api_url?: string;
  token?: string;
}

function getConfigPath(): string {
  return path.join(os.homedir(), '.croncheck.json');
}

function loadConfig(): Config {
  try {
    return JSON.parse(fs.readFileSync(getConfigPath(), 'utf-8'));
  } catch {
    return {};
  }
}

function saveConfig(config: Config) {
  fs.writeFileSync(getConfigPath(), JSON.stringify(config, null, 2), { mode: 0o600 });
}

function getApiKey(): string {
  const envKey = process.env.CRONCHECK_API_KEY || process.env.CRONCHECK_KEY;
  if (envKey) return envKey;
  const config = loadConfig();
  if (config.api_key) return config.api_key;
  console.error('Error: No API key. Set CRONCHECK_API_KEY env var or run: croncheck config --key <key>');
  process.exit(1);
}

function getApiUrl(): string {
  return process.env.CRONCHECK_API_URL || loadConfig().api_url || DEFAULT_API;
}

async function request(method: string, urlPath: string, body?: any, useToken = false): Promise<any> {
  const baseUrl = getApiUrl();
  const url = new URL(urlPath, baseUrl);

  return new Promise((resolve, reject) => {
    const mod = url.protocol === 'https:' ? https : http;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };

    if (useToken) {
      const config = loadConfig();
      if (config.token) headers['Authorization'] = `Bearer ${config.token}`;
    } else {
      headers['X-Api-Key'] = getApiKey();
    }

    const data = body ? JSON.stringify(body) : undefined;
    if (data) headers['Content-Length'] = Buffer.byteLength(data).toString();

    const req = mod.request(url, { method, headers }, (res) => {
      let buf = '';
      res.on('data', (chunk) => buf += chunk);
      res.on('end', () => {
        try { resolve(JSON.parse(buf)); }
        catch { resolve(buf); }
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

// Time formatting
function timeAgo(iso: string): string {
  const s = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

function formatInterval(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86400)}d`;
}

// Status icons
function statusIcon(status: string): string {
  switch (status) {
    case 'up': return '✓';
    case 'new': return '○';
    case 'missed': return '⚠';
    case 'down': return '✗';
    case 'degraded': return '~';
    default: return '?';
  }
}

// --- Commands ---

async function cmdPing(slug: string, opts: Record<string, string>) {
  const body: any = {};
  if (opts['--duration'] || opts['-d']) body.duration_ms = parseInt(opts['--duration'] || opts['-d']);
  if (opts['--exit-code'] || opts['-e']) body.exit_code = parseInt(opts['--exit-code'] || opts['-e']);
  if (opts['--message'] || opts['-m']) body.message = opts['--message'] || opts['-m'];

  const res = await request('POST', `/api/ping/${slug}`, Object.keys(body).length ? body : undefined);
  if (res.ok) {
    console.log(`✓ Pinged ${slug} (status: ${res.status})`);
  } else {
    console.error(`✗ ${res.error || 'Failed'}`);
    process.exit(1);
  }
}

async function cmdStatus() {
  const res = await request('GET', '/api/monitors', undefined, true);
  if (!res.monitors?.length) {
    console.log('No monitors. Create one with: croncheck create <name> --interval 3600');
    return;
  }

  const nameW = Math.max(14, ...res.monitors.map((m: any) => m.name.length));
  console.log(`${'NAME'.padEnd(nameW)}  STATUS     LAST PING      INTERVAL`);
  console.log('-'.repeat(nameW + 48));

  for (const m of res.monitors) {
    const icon = statusIcon(m.status);
    const lastPing = m.last_ping_at ? timeAgo(m.last_ping_at) : 'never';
    const interval = m.expected_interval_seconds ? formatInterval(m.expected_interval_seconds) : m.schedule_cron || '?';
    console.log(`${m.name.padEnd(nameW)}  ${icon} ${m.status.padEnd(8)}  ${lastPing.padEnd(14)} ${interval}`);
  }
}

async function cmdCreate(name: string, opts: Record<string, string>) {
  const interval = parseInt(opts['--interval'] || opts['-i'] || '0');
  const grace = parseInt(opts['--grace'] || opts['-g'] || '300');
  const schedule = opts['--schedule'] || opts['-s'];

  if (!interval && !schedule) {
    console.error('Error: --interval <seconds> or --schedule "<cron>" required');
    process.exit(1);
  }

  const body: any = { name, grace_seconds: grace };
  if (interval) body.expected_interval_seconds = interval;
  if (schedule) body.schedule_cron = schedule;

  const res = await request('POST', '/api/monitors', body, true);
  if (res.id) {
    console.log(`✓ Created monitor: ${res.name}`);
    console.log(`  Slug:     ${res.slug}`);
    console.log(`  Ping URL: ${res.ping_url}`);
    console.log(`  Interval: ${formatInterval(res.expected_interval_seconds || 0)}`);
    console.log(`  Grace:    ${formatInterval(res.grace_seconds)}`);
  } else {
    console.error(`✗ ${res.error || 'Failed'}`);
    process.exit(1);
  }
}

async function cmdLogs(slug: string) {
  // Get monitor by listing all and finding by slug
  const monitors = await request('GET', '/api/monitors', undefined, true);
  const m = monitors.monitors?.find((m: any) => m.slug === slug || m.name === slug);
  if (!m) { console.error(`Monitor "${slug}" not found.`); process.exit(1); }

  const pings = await request('GET', `/api/monitors/${m.id}/pings?limit=20`, undefined, true);
  if (!pings.pings?.length) { console.log('No pings yet.'); return; }

  console.log(`RECEIVED AT               DURATION    EXIT CODE  MESSAGE`);
  console.log('-'.repeat(70));
  for (const p of pings.pings) {
    const dur = p.duration_ms ? `${p.duration_ms}ms` : '-';
    const exit = p.exit_code !== null ? p.exit_code.toString() : '-';
    const msg = p.message || '';
    console.log(`${p.received_at.padEnd(26)}${dur.padEnd(12)}${exit.padEnd(11)}${msg.substring(0, 30)}`);
  }
}

function cmdConfig(opts: Record<string, string>) {
  const config = loadConfig();
  if (opts['--key'] || opts['-k']) {
    config.api_key = opts['--key'] || opts['-k'];
    saveConfig(config);
    console.log(`✓ API key saved to ${getConfigPath()}`);
  } else if (opts['--token'] || opts['-t']) {
    config.token = opts['--token'] || opts['-t'];
    saveConfig(config);
    console.log(`✓ Auth token saved`);
  } else if (opts['--url']) {
    config.api_url = opts['--url'];
    saveConfig(config);
    console.log(`✓ API URL set to ${config.api_url}`);
  } else {
    console.log('Config:', getConfigPath());
    console.log('  API Key:', config.api_key ? config.api_key.substring(0, 10) + '...' : '(not set)');
    console.log('  API URL:', config.api_url || DEFAULT_API);
    console.log('  Token:', config.token ? '(set)' : '(not set)');
  }
}

function showHelp() {
  console.log(`
croncheck v${VERSION} — Cron job monitoring CLI

USAGE
  croncheck ping <slug>            Ping a monitor
  croncheck status                 Show all monitors
  croncheck create <name>          Create a monitor
  croncheck logs <slug>            View ping history
  croncheck config                 Show/set configuration

PING OPTIONS
  -d, --duration <ms>      Execution duration in milliseconds
  -e, --exit-code <code>   Exit code (0 = success)
  -m, --message <text>     Optional message

CREATE OPTIONS
  -i, --interval <secs>    Expected interval in seconds
  -s, --schedule <cron>    Cron expression
  -g, --grace <secs>       Grace period (default: 300)

CONFIG OPTIONS
  -k, --key <api-key>      Set API key
  -t, --token <token>      Set auth token
  --url <url>              Set API URL

ENVIRONMENT
  CRONCHECK_API_KEY        API key (overrides config)
  CRONCHECK_API_URL        API URL (overrides config)

EXAMPLES
  croncheck config --key ck_abc123
  croncheck create db-backup --interval 3600 --grace 300
  croncheck ping db-backup
  croncheck ping db-backup -d 4500 -e 0
  croncheck status
  croncheck logs db-backup

  # In crontab:
  0 * * * * /usr/bin/backup.sh && croncheck ping backup
`);
}

// --- Main ---

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 0 || args[0] === '--help' || args[0] === '-h') { showHelp(); return; }
  if (args[0] === '--version' || args[0] === '-v') { console.log(VERSION); return; }

  const cmd = args[0];
  const positional: string[] = [];
  const opts: Record<string, string> = {};

  for (let i = 1; i < args.length; i++) {
    if (args[i].startsWith('-')) {
      opts[args[i]] = args[i + 1] || '';
      i++;
    } else {
      positional.push(args[i]);
    }
  }

  try {
    switch (cmd) {
      case 'ping':
        if (!positional[0]) { console.error('Usage: croncheck ping <slug>'); process.exit(1); }
        await cmdPing(positional[0], opts);
        break;
      case 'status': case 'ls': case 'list':
        await cmdStatus();
        break;
      case 'create': case 'new': case 'add':
        if (!positional[0]) { console.error('Usage: croncheck create <name> --interval <secs>'); process.exit(1); }
        await cmdCreate(positional[0], opts);
        break;
      case 'logs': case 'history':
        if (!positional[0]) { console.error('Usage: croncheck logs <slug>'); process.exit(1); }
        await cmdLogs(positional[0]);
        break;
      case 'config':
        cmdConfig(opts);
        break;
      default:
        console.error(`Unknown command: ${cmd}. Run croncheck --help`);
        process.exit(1);
    }
  } catch (err: any) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
}

main();
