const API = location.hostname === 'localhost' ? 'http://localhost:8787' : 'https://api.croncheck.dev';
const token = localStorage.getItem('croncheck_token');
if (!token) location.href = '/login.html';

const headers = { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' };

async function api(path, opts = {}) {
  const res = await fetch(`${API}${path}`, { headers, ...opts });
  if (res.status === 401) { localStorage.removeItem('croncheck_token'); location.href = '/login.html'; }
  return res.json();
}

// Load user
api('/api/auth/me').then(u => {
  document.getElementById('user-email').textContent = u.email || '';
});

// Load dashboard
async function loadDashboard() {
  const data = await api('/api/dashboard');
  const { monitors, stats } = data;

  document.getElementById('stat-total').textContent = stats?.total || 0;
  document.getElementById('stat-healthy').textContent = stats?.healthy || 0;
  document.getElementById('stat-missed').textContent = stats?.missed || 0;
  document.getElementById('stat-down').textContent = stats?.down || 0;

  const list = document.getElementById('monitors-list');
  if (!monitors || monitors.length === 0) {
    list.innerHTML = '<div class="empty-state">No monitors yet. Create one to get started.</div>';
    return;
  }

  list.innerHTML = monitors.map(m => `
    <div class="monitor-card">
      <div class="monitor-status ${m.status}"></div>
      <div class="monitor-info">
        <div class="monitor-name">${esc(m.name)}</div>
        <div class="monitor-meta">${m.status} · ${m.last_ping_at ? timeAgo(m.last_ping_at) : 'never pinged'} · every ${formatInterval(m.expected_interval_seconds)}</div>
      </div>
      <div class="monitor-ping-url">${API}/api/ping/${esc(m.slug)}</div>
      <div class="monitor-actions">
        <button onclick="event.stopPropagation();copyPingUrl('${m.slug}')">Copy URL</button>
        <button class="danger" onclick="event.stopPropagation();deleteMonitor('${m.id}','${esc(m.name)}')">Delete</button>
      </div>
    </div>
  `).join('');
}

function showSection(name) {
  ['monitors','channels','keys'].forEach(s => document.getElementById('section-'+s).style.display = s===name?'block':'none');
  if (name === 'channels') loadChannels();
  if (name === 'keys') loadKeys();
}

// Create monitor
function showCreateModal() { document.getElementById('create-modal').style.display = 'flex'; }
function hideModal() { document.getElementById('create-modal').style.display = 'none'; }

document.getElementById('create-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  await api('/api/monitors', {
    method: 'POST',
    body: JSON.stringify({
      name: document.getElementById('m-name').value,
      expected_interval_seconds: parseInt(document.getElementById('m-interval').value),
      grace_seconds: parseInt(document.getElementById('m-grace').value),
    }),
  });
  hideModal();
  document.getElementById('create-form').reset();
  loadDashboard();
});

async function deleteMonitor(id, name) {
  if (!confirm(`Delete monitor "${name}"?`)) return;
  await api(`/api/monitors/${id}`, { method: 'DELETE' });
  loadDashboard();
}

function copyPingUrl(slug) {
  navigator.clipboard.writeText(`${API}/api/ping/${slug}`);
}

// Channels
async function loadChannels() {
  const data = await api('/api/channels');
  const list = document.getElementById('channels-list');
  if (!data.channels?.length) { list.innerHTML = '<div class="empty-state">No alert channels. Add one to receive notifications.</div>'; return; }
  list.innerHTML = data.channels.map(c => `
    <div class="channel-card">
      <span class="channel-type">${c.type}</span>
      <div style="flex:1"><strong>${esc(c.name)}</strong><br><span style="color:var(--text-dim);font-size:12px">${c.enabled ? 'Active' : 'Disabled'}</span></div>
      <button class="btn btn-ghost" style="font-size:12px" onclick="deleteChannel('${c.id}')">Remove</button>
    </div>
  `).join('');
}

function showChannelModal() { document.getElementById('channel-modal').style.display = 'flex'; }

document.getElementById('ch-type').addEventListener('change', (e) => {
  const isEmail = e.target.value === 'email';
  document.getElementById('ch-email-group').style.display = isEmail ? 'block' : 'none';
  document.getElementById('ch-url-group').style.display = isEmail ? 'none' : 'block';
});

document.getElementById('channel-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const type = document.getElementById('ch-type').value;
  const body = { type, name: document.getElementById('ch-name').value || type };
  if (type === 'email') body.email = document.getElementById('ch-email').value;
  else body[type === 'webhook' ? 'url' : 'webhook_url'] = document.getElementById('ch-url').value;
  await api('/api/channels', { method: 'POST', body: JSON.stringify(body) });
  document.getElementById('channel-modal').style.display = 'none';
  loadChannels();
});

async function deleteChannel(id) { await api(`/api/channels/${id}`, { method: 'DELETE' }); loadChannels(); }

// Keys
async function loadKeys() {
  const data = await api('/api/keys');
  const list = document.getElementById('keys-list');
  if (!data.keys?.length) { list.innerHTML = '<div class="empty-state">No API keys. Generate one to start pinging.</div>'; return; }
  list.innerHTML = data.keys.map(k => `
    <div class="channel-card">
      <span class="channel-type">KEY</span>
      <div style="flex:1"><strong>${esc(k.name)}</strong><br><span style="color:var(--text-dim);font-size:12px;font-family:var(--mono)">${k.key_prefix}...</span></div>
      <button class="btn btn-ghost danger" style="font-size:12px" onclick="deleteKey('${k.id}')">Revoke</button>
    </div>
  `).join('');
}

async function createKey() {
  const name = prompt('Key name (optional):') || 'Default';
  const data = await api('/api/keys', { method: 'POST', body: JSON.stringify({ name }) });
  if (data.key) {
    alert('Your API key (save it now — won\'t be shown again):\n\n' + data.key);
    loadKeys();
  }
}

async function deleteKey(id) { if(confirm('Revoke this key?')){await api(`/api/keys/${id}`,{method:'DELETE'});loadKeys();} }

// Helpers
function esc(s) { const d = document.createElement('div'); d.textContent = s; return d.innerHTML; }
function timeAgo(iso) {
  const s = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return s + 's ago';
  if (s < 3600) return Math.floor(s/60) + 'm ago';
  if (s < 86400) return Math.floor(s/3600) + 'h ago';
  return Math.floor(s/86400) + 'd ago';
}
function formatInterval(s) {
  if (!s) return '?';
  if (s < 60) return s + 's';
  if (s < 3600) return Math.floor(s/60) + 'm';
  if (s < 86400) return Math.floor(s/3600) + 'h';
  return Math.floor(s/86400) + 'd';
}

function logout() { localStorage.removeItem('croncheck_token'); location.href = '/'; }

loadDashboard();
