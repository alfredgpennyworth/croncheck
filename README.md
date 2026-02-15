# CronCheck

**Know when your cron jobs fail.** Simple ping-based monitoring with instant alerts.

🌐 [croncheck.dev](https://croncheck.dev) · 📖 [API Docs](#api) · 💻 [CLI](#cli)

## Quick Start

```bash
# 1. Sign up at croncheck.dev and create an API key

# 2. Add to your crontab
0 * * * * /usr/bin/backup.sh && curl -fsS https://api.croncheck.dev/api/ping/my-backup?key=ck_xxx

# 3. Get alerted when it fails
```

## CLI

```bash
npm install -g @agentictools/croncheck

croncheck config --key ck_xxx
croncheck create db-backup --interval 3600
croncheck ping db-backup
croncheck status
croncheck logs db-backup
```

## API

### Ping a monitor
```
GET/POST https://api.croncheck.dev/api/ping/{slug}?key={api_key}
```

Optional JSON body:
```json
{
  "duration_ms": 4500,
  "exit_code": 0,
  "message": "Backed up 2.3GB"
}
```

### Check status
```
GET https://api.croncheck.dev/api/status/{slug}
```

## Features

- 🏓 Ping-based monitoring (HTTP GET/POST)
- ⏰ Heartbeat mode with configurable intervals and grace periods
- 🔔 Multi-channel alerts (email, Slack, Discord, webhooks)
- 📊 Dashboard with status, history, and duration tracking
- 🛡️ Smart escalation: missed → down → exponential backoff
- ⚡ Edge-powered on Cloudflare Workers (sub-50ms worldwide)
- 🔑 API-first with full REST API
- 💻 CLI tool for scripts and pipelines

## Pricing

| Feature | Free | Pro ($9/mo) | Team ($29/mo) |
|---------|------|-------------|---------------|
| Monitors | 5 | 50 | 200 |
| Alert channels | 1 | 10 | 50 |
| History | 7 days | 90 days | 1 year |
| Slack/Discord | ❌ | ✅ | ✅ |
| Webhooks | ❌ | ✅ | ✅ |

## Tech Stack

- **API:** Cloudflare Workers + D1
- **Site:** Static HTML/CSS/JS on Cloudflare Pages
- **CLI:** Node.js / standalone binaries
- **Email:** Resend

## License

MIT
