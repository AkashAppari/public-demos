'use strict';
// Projects page: fetch the catalog once, filter in memory, poll status every 20 s. Uses shared.js.

const fold = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const POLL_MS = 20000;

let cards = [];      // {p, node, hay, dot, reason}
let sections = [];   // {node, cards}
let visible = [];
let selected = -1;
let activeTag = null;
let activeGroup = null;
let brokenOnly = false;
let broken = new Map(); // url -> result, from the last cron link check
let liveText = '', brokenText = ''; // pieces of the right-aligned count line
let probedAt = null; // server epoch seconds of the last good status, null if none or the last poll failed

// One 64px row on fixed grid tracks: dot | name + one-line | actions: first link, more links, repo, last commit.
function buildCard(p) {
  const node = el('article', 'card');
  const links = p.links || [];
  let dot = null, reason = null;
  if (p.probe) {
    dot = el('span', 'dot');
    dot.setAttribute('role', 'img');
    dot.setAttribute('aria-label', 'status not checked yet');
    dot.title = 'not checked yet';
  }
  const main = el('div', 'card-main');
  const head = el('h3', 'card-name');
  head.append(links.length ? newTabLink('card-link', links[0].url, p.name) : el('span', null, p.name));
  if (p.auto) head.append(el('span', 'auto-badge', 'auto'));
  const line = el('p', 'one-line', p.one_line);
  line.title = p.one_line;
  main.append(head, line);
  reason = el('p', 'reason'); // always present so the down reason causes no layout shift
  const fail = el('div', 'linkfails');
  const sub = el('div', 'card-sub');
  sub.append(reason, fail);
  // Four fixed slots, always present so every row's first link, repo icon and date share one x.
  const foot = el('div', 'card-foot');
  const pill = (l) => Object.assign(newTabLink('btn', l.url, l.label), { title: l.label });
  const more = el('span', 'more');
  for (const l of links.slice(1, 3)) more.append(pill(l));
  let repo = el('span');
  if (p.repo) {
    repo = newTabLink('icon-btn', p.repo, null);
    repo.title = 'Repository';
    repo.setAttribute('aria-label', p.name + ' repository');
    repo.append($('icon-repo').content.cloneNode(true));
  }
  const t = el('time', 'last');
  if (p.git_unavailable) {
    t.textContent = 'unavailable';
    t.title = 'Git history unavailable';
  } else if (p.last) {
    t.textContent = shortDate(p.last);
    t.dateTime = p.last;
    t.title = 'last commit ' + p.last;
  }
  foot.append(links.length ? pill(links[0]) : el('span', 'nolive', p.repo ? 'repo only' : 'no URL yet'), more, repo, t);
  node.append(dot || el('span', 'dot none'), main, foot, sub);
  return { p, node, dot, reason: p.probe ? reason : null, fail, hay: fold([
    p.name, p.one_line, ...p.tags, p.id, p.repo, p.probe, (p.path || '').split('/').filter(Boolean).pop(),
    ...links.flatMap(l => [l.label, l.url]),
  ].join('\n')) };
}

function render(data) {
  const root = $('sections');
  const groupList = $('groups');
  for (const g of data.groups) {
    const members = data.projects.filter((p) => p.group === g.id);
    const sec = el('section', 'section');
    sec.id = 'g-' + g.id;
    const h = el('h2', 'section-head');
    h.append(el('span', null, g.label), el('span', 'n', String(members.length)));
    const grid = el('div', 'rows');
    const sc = { node: sec, cards: members.map(buildCard) };
    sc.cards.forEach((c) => grid.append(c.node));
    sec.append(h);
    if (g.id === 'new') sec.append(el('p', 'hint', 'found in ~/projects — describe it in data/projects.json to file it properly'));
    sec.append(grid);
    root.append(sec);
    sections.push(sc);
    cards.push(...sc.cards);

    const li = el('li');
    const b = el('button', null);
    b.type = 'button';
    b.dataset.group = g.id;
    b.setAttribute('aria-pressed', 'false');
    b.append(el('span', null, g.label), el('span', 'n', String(members.length)));
    b.addEventListener('click', () => setGroup(activeGroup === g.id ? null : g.id));
    li.append(b);
    groupList.append(li);
  }

  const counts = new Map();
  for (const p of data.projects) for (const t of p.tags) counts.set(t, (counts.get(t) || 0) + 1);
  // A tag used by one project filters to that card alone; search already does that.
  const tags = [...counts].filter((e) => e[1] > 1).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  for (const [t, n] of tags) {
    const b = el('button', 'chip', t);
    b.type = 'button';
    b.dataset.tag = t;
    b.setAttribute('aria-pressed', 'false');
    b.append(el('span', 'n', String(n)));
    b.addEventListener('click', () => {
      activeTag = activeTag === t ? null : t;
      for (const c of $('tags').children) c.setAttribute('aria-pressed', String(c.dataset.tag === activeTag));
      applyFilter();
    });
    $('tags').append(b);
  }
  $('tags-label').textContent = 'Tags (' + tags.length + ')';
  $('f-indexed').textContent = data.projects.length + ' indexed';
  const auto = data.projects.filter((p) => p.auto).length;
  const fm = $('f-missing');
  fm.className = data.discovery_error ? 'warn' : '';
  fm.textContent = data.discovery_error ? 'new projects: unavailable' : auto + ' new in ~/projects';
  fm.title = data.discovery_error || 'python3 tools/scan_missing.py';
  const params = new URLSearchParams(location.search);
  const g = params.get('group');
  brokenOnly = params.get('view') === 'broken';
  setGroup(data.groups.some((x) => x.id === g) ? g : null);
}

function setGroup(id) {
  activeGroup = id;
  for (const b of $('groups').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.group === id));
  const u = new URL(location.href);
  if (id) u.searchParams.set('group', id); else u.searchParams.delete('group');
  history.replaceState(null, '', u);
  applyFilter();
}

function applyFilter() {
  const raw = $('q').value.trim();
  const q = fold(raw);
  visible = [];
  for (const s of sections) {
    let n = 0;
    for (const c of s.cards) {
      const show = (!q || c.hay.includes(q)) && (!activeTag || c.p.tags.includes(activeTag))
                   && (!activeGroup || c.p.group === activeGroup) && (!brokenOnly || c.fail.childElementCount > 0);
      c.node.hidden = !show;
      if (show) { n++; visible.push(c); }
    }
    s.node.hidden = n === 0;
  }
  const empty = $('empty');
  empty.hidden = visible.length > 0;
  if (!visible.length) {
    empty.textContent = brokenOnly && !raw ? 'no broken links' : raw ? 'no project matches "' + raw + '"' + (activeTag ? ' in #' + activeTag : '')
                            : 'no project tagged ' + activeTag + (activeGroup ? ' in this group' : '');
  }
  select(-1);
}

function select(i) {
  cards.forEach((c) => c.node.classList.remove('selected'));
  selected = i;
  if (i < 0 || !visible[i]) { selected = -1; return; }
  visible[i].node.classList.add('selected');
  visible[i].node.scrollIntoView({ block: 'nearest', behavior: 'auto' });
}

function move(delta) {
  if (!visible.length) return;
  select(selected < 0 ? (delta > 0 ? 0 : visible.length - 1)
                      : Math.min(visible.length - 1, Math.max(0, selected + delta)));
}

function openSelected() {
  const c = visible[selected];
  if (!c) return false;
  const url = (c.p.links && c.p.links[0] && c.p.links[0].url) || c.p.repo;
  if (url) window.open(url, '_blank', 'noopener');
  return true;
}

document.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const inSearch = document.activeElement === $('q');
  const typing = inSearch || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);
  if (e.key === '/' && !typing) {
    e.preventDefault();
    $('q').focus();
    $('q').select();
  } else if (e.key === 'Escape') {
    if (inSearch || $('q').value) {
      $('q').value = '';
      $('q').blur();
      applyFilter();
    } else {
      select(-1);
    }
  } else if (e.key === 'ArrowDown' || (e.key === 'j' && !typing)) {
    e.preventDefault();
    move(1);
  } else if (e.key === 'ArrowUp' || (e.key === 'k' && !typing)) {
    e.preventDefault();
    move(-1);
  } else if (e.key === 'Enter' && (inSearch || document.activeElement === document.body)) {
    if (inSearch && selected < 0) select(0);
    if (openSelected()) e.preventDefault();
  }
});

$('q').addEventListener('input', applyFilter);

// ---- status ---------------------------------------------------------------

function setDot(c, state, label) {
  c.dot.className = 'dot' + (state ? ' ' + state : '');
  c.dot.title = label;
  c.dot.setAttribute('aria-label', label);
}

function applyStatus(s) {
  let up = 0;
  for (const c of cards) {
    if (!c.dot) continue;
    const r = s.results[c.p.id];
    if (!r) {
      setDot(c, null, 'not probed');
      c.reason.textContent = '';
      continue;
    }
    if (r.state !== 'down') up++;
    setDot(c, r.state, r.state + ' · ' + r.reason + ' · ' + r.ms + ' ms');
    c.reason.textContent = r.state === 'down' ? r.reason : '';
  }
  probedAt = s.probed_at;
  const count = $('count');
  count.classList.remove('warn');
  liveText = up + ' live';
  count.textContent = [cards.length + ' projects', liveText, brokenText].filter(Boolean).join(' · ');
  tick();
}

function statusUnavailable(message = 'status unavailable') {
  probedAt = null;
  liveText = '';
  for (const c of cards) {
    if (!c.dot) continue;
    setDot(c, null, message);
    c.reason.textContent = '';
  }
  const count = $('count');
  count.classList.add('warn');
  count.textContent = cards.length + ' projects · ' + message;
  const f = $('f-probed');
  f.className = 'warn';
  f.textContent = message;
}

function tick() {
  if (probedAt == null) return;
  const f = $('f-probed');
  f.className = '';
  f.textContent = 'probed ' + Math.max(0, Math.round(Date.now() / 1000 - probedAt)) + 's ago';
}

async function poll() {
  let s;
  try {
    s = await getJSON('/api/status');
  } catch (_) {
    setSystem(null);
    return statusUnavailable();
  }
  applyStatus(s);
  setSystem(s, () => statusUnavailable('status stale'));
}

// ---- link health (written by tools/linkcheck.py from cron) -----------------

function cardUrls(p) {
  return (p.links || []).map((l) => l.url).concat(p.probe ? [p.probe] : []);
}

function ago(s) {
  return s < 3600 ? Math.round(s / 60) + 'm' : s < 172800 ? Math.round(s / 3600) + 'h' : Math.round(s / 86400) + 'd';
}

async function loadLinks() {
  const btn = $('f-links');
  const [dot, label] = btn.children;
  let lc;
  try {
    lc = await getJSON('/api/linkcheck');
  } catch (e) {
    dot.className = 'dot6 bad';
    label.textContent = 'link check unavailable — ' + e.message;
    return;
  }
  broken = new Map(lc.broken.map((u) => [u, lc.results[u]]));
  for (const c of cards) {
    c.fail.replaceChildren(...cardUrls(c.p).filter((u) => broken.has(u)).map((u) => {
      const r = broken.get(u);
      return el('p', 'linkfail', u + ' — ' + (r.code ? 'HTTP ' + r.code : r.error));
    }));
  }
  dot.className = 'dot6' + (broken.size ? ' bad' : '');
  brokenText = lc.checked_at == null ? '' : broken.size + ' broken';
  if (liveText) $('count').textContent = [cards.length + ' projects', liveText, brokenText].join(' · ');
  if (lc.checked_at == null) {
    label.textContent = lc.error === 'not checked yet' ? 'links not checked yet — run tools/linkcheck.py' : 'link check ' + lc.error;
  } else {
    label.textContent = 'links checked ' + ago(lc.age_s) + ' ago · ' + broken.size + ' broken' + (lc.stale ? ' · stale' : '');
  }
  btn.setAttribute('aria-pressed', String(brokenOnly));
  applyFilter();
}

$('f-links').addEventListener('click', () => {
  brokenOnly = !brokenOnly;
  $('f-links').setAttribute('aria-pressed', String(brokenOnly));
  const u = new URL(location.href);
  if (brokenOnly) u.searchParams.set('view', 'broken'); else u.searchParams.delete('view');
  history.replaceState(null, '', u);
  applyFilter();
});

async function start() {
  try {
    render(await getJSON('/api/projects'));
  } catch (e) {
    $('count').textContent = 'catalog unavailable';
    $('count').classList.add('warn');
    const empty = $('empty');
    empty.hidden = false;
    empty.textContent = 'catalog unavailable: ' + e.message;
    return;
  }
  $('count').textContent = cards.length + ' projects · checking…';
  loadLinks();
  pollVisible(poll, POLL_MS);
  pollVisible(tick, 1000);
}

start();
