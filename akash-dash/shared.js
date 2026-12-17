'use strict';
// Shared page helpers.

const $ = (id) => document.getElementById(id);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

async function getJSON(url) {
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}

function shortDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const s = MONTHS[m - 1] + ' ' + d;
  return y === new Date().getFullYear() ? s : s + ', ' + y;
}

function newTabLink(cls, url, text) {
  const a = el('a', cls, text);
  a.href = url;
  a.target = '_blank';
  a.rel = 'noopener';
  return a;
}

// The returned trigger also serializes manual refreshes (e.g. changing rooms).
function pollVisible(load, intervalMs) {
  let timer, running = false, pending = false, paused = false;
  async function refresh() {
    clearTimeout(timer);
    if (paused || document.hidden) return;
    if (running) {
      pending = true;
      return;
    }
    running = true;
    try {
      await load();
    } finally {
      running = false;
      if (!paused && !document.hidden) timer = setTimeout(refresh, pending ? 0 : intervalMs);
      pending = false;
    }
  }
  document.addEventListener('visibilitychange', refresh);
  window.addEventListener('pagehide', () => {
    paused = true;
    clearTimeout(timer);
  });
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) {
      paused = false;
      refresh();
    }
  });
  refresh();
  return refresh;
}

// Allow two of the slowest status polling periods before expiring a probe.
const STATUS_MAX_AGE = 120000;
let statusTimer, statusDeadline, onExpired;
function ageStatus() {
  clearTimeout(statusTimer);
  if (statusDeadline == null) return;
  const remaining = statusDeadline - Date.now();
  if (remaining > 0) {
    statusTimer = setTimeout(ageStatus, remaining);
    return;
  }
  statusDeadline = null;
  const node = $('sys');
  node.children[0].className = 'dot6';
  node.children[1].textContent = node.title = 'status stale';
  if (onExpired) onExpired();
}
document.addEventListener('visibilitychange', ageStatus);

// Header NOMINAL / DEGRADED badge from an /api/status payload (null = the poll failed).
function setSystem(s, expire) {
  clearTimeout(statusTimer);
  statusDeadline = null;
  onExpired = expire;
  const node = $('sys');
  const [dot, label] = node.children;
  if (!s) {
    dot.className = 'dot6';
    label.textContent = node.title = 'status unknown';
    return;
  }
  const down = Object.values(s.results).filter((r) => r.state === 'down').length;
  dot.className = 'dot6 ' + (down ? 'bad' : 'ok');
  label.textContent = down ? 'degraded · ' + down + ' down' : 'nominal';
  node.title = Object.keys(s.results).length + ' probes · ' + down + ' down';
  statusDeadline = s.probed_at * 1000 + STATUS_MAX_AGE;
  ageStatus();
}

// One tab stop per result list. Native anchor focus drives both styling and Enter.
function resultNavigation(search, visible, clear, flush = () => {}) {
  function sync() {
    const rows = visible();
    const current = rows.includes(document.activeElement) ? document.activeElement : rows[0];
    for (const row of rows) row.tabIndex = row === current ? 0 : -1;
  }
  document.addEventListener('focusin', e => {
    if (visible().includes(e.target)) sync();
  });
  document.addEventListener('keydown', e => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
    const active = document.activeElement;
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName);
    if (e.key === '/' && !typing) {
      e.preventDefault();
      search.focus();
      search.select();
    } else if (e.key === 'Escape') {
      if (search.value) {
        search.value = '';
        clear();
      }
      search.blur();
    } else if (e.key === 'Enter' && active === search) {
      e.preventDefault();
      flush();
      const first = visible()[0];
      first?.focus();
      first?.click();
    } else if (!typing || active === search) {
      const step = e.key === 'ArrowDown' || (!typing && e.key === 'j') ? 1
        : e.key === 'ArrowUp' || (!typing && e.key === 'k') ? -1 : 0;
      if (!step) return;
      e.preventDefault();
      flush();
      const rows = visible();
      rows[Math.max(0, Math.min(rows.length - 1, rows.indexOf(active) + step))]?.focus();
    }
  });
  return sync;
}
