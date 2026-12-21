// Command center app: sign in, Today, Jobs, Permits & inspections. Plain JavaScript, no libraries.
// Every record on screen comes from the database through ./lib/command-center.js with the signed-in
// person's own token. Nothing here decides who may see what: the database does. All text from the
// database goes through esc() before it reaches the page.
// The page pieces (frame, stat, chip, alert row, tables) follow the sample demo's markup so the two look alike.

import { CONFIG } from './config.js';
import { OFFICES } from './lib/offices.js';
import { createAuth, AuthError } from './lib/supabase-auth.js';
import { createSession } from './lib/session.js';
import { createCommandCenter, needsAttention, daysUntil, sayDate, STATUS_WORDS, HAND_STATUSES } from './lib/command-center.js';

const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const WARN_DAYS = 45;
const CLOSED = ['finaled', 'expired', 'cancelled'];

const auth = createAuth(CONFIG);
const session = createSession({ auth, storage: sessionStorage });
const cc = createCommandCenter({ ...CONFIG, getToken: () => session.token() });

let S = null;        // everything loaded for the signed-in company; null when signed out
let editing = null;  // id of the permit whose "update by hand" form is open
let flash = '';      // one-line result of the last action, shown once

const stamp = iso => iso ? new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
const office = key => OFFICES[key] || { name: key || 'Office not set', mode: 'manual', why: '' };
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

// ---------- the demo's building blocks ----------
const chip = (text, kind = '') => `<span class="chip ${kind}">${esc(text)}</span>`;
const frame = (title, body, right = '', note = '') => `<section class="frame"><div class="fh"><h2>${esc(title)}</h2><div class="r">${right}</div></div>${body}${note ? `<div class="fnote">${esc(note)}</div>` : ''}</section>`;
const stat = (label, value, note, kind = '') => `<div class="frame stat"><div class="label">${esc(label)}</div><div class="v ${kind}">${esc(value)}</div><div class="n">${esc(note)}</div></div>`;
const head = (title, sub, right = '') => `<div class="ph"><div><h1>${esc(title)}</h1><p>${sub}</p></div>${right}</div>`;
const flashLine = () => { const f = flash; flash = ''; return f ? `<p class="msg" role="status">${esc(f)}</p>` : ''; };

// ---------- sign in / out ----------
function showSignIn(message = '') {
  S = null; editing = null; flash = '';
  $('#main').innerHTML = ''; $('#company').textContent = ''; $('#who').textContent = '';
  $('#shell').hidden = true; $('#signin').hidden = false;
  $('#signin-msg').textContent = message;
  $('#password').value = '';
  document.title = 'Sign in | Construction Command AI';
}

$('#signin-form').addEventListener('submit', async e => {
  e.preventDefault();
  const btn = $('#signin-btn');
  btn.disabled = true; $('#signin-msg').textContent = '';
  try {
    await session.signIn($('#email').value.trim(), $('#password').value);
    $('#password').value = '';
    await load();
  } catch (err) {
    showSignIn(err.message || 'Sign-in failed');
  } finally { btn.disabled = false; }
});

$('#signout').addEventListener('click', async () => {
  await session.signOut();
  sessionStorage.removeItem('cca-tenant');
  showSignIn('You are signed out.');
});

// ---------- loading ----------
async function load() {
  const user = session.user();
  if (!user) return showSignIn();
  try {
    const members = await auth.memberships(await session.token(), user.id);
    if (!Array.isArray(members) || !members.length) {
      await session.signOut();
      return showSignIn('This sign-in is not linked to a company yet. Ask Construction Command AI to finish your setup.');
    }
    const saved = sessionStorage.getItem('cca-tenant');
    const m = members.find(x => x.tenant_id === saved) || members[0];
    const t = m.tenant_id;
    const [company, jobs, permits, inspections, findings] = await Promise.all(
      [cc.company(t), cc.jobs(t), cc.permits(t), cc.inspections(t), cc.findings(t)]);
    S = { user, tenant: t, role: m.role, company, jobs, permits, inspections, findings, loadedAt: new Date() };
    sessionStorage.setItem('cca-tenant', t);
    const name = company?.name || '';
    $('#company').textContent = name.replace(/\s*\(sample[^)]*\)\s*$/i, '');
    $('#samplebar').hidden = !/\(sample/i.test(name);
    $('#who').innerHTML = `${esc(user.email || '')} · <b>${m.role === 'admin' ? 'Admin' : 'Team member'}</b>`;
    $('#railrole').textContent = m.role === 'admin' ? 'Signed in as company admin.' : 'Signed in as team member.';
    $('#signin').hidden = true; $('#shell').hidden = false;
    render();
  } catch (err) {
    if (err.status === 401 || (err instanceof AuthError && err.status === 400)) { session.clear(); return showSignIn('Your sign-in has run out. Sign in again.'); }
    if (S) { flash = err.message; render(); }
    else showSignIn(err.message || 'Could not load your data.');
  }
}

// ---------- what a record says, in plain words ----------
const isOpen = p => !CLOSED.includes(p.status);
function statusChip(p) {
  const kind = p.status === 'expired' || p.status === 'on_hold' ? 'bad' : p.status === 'issued' ? 'ok' : p.status === 'approved' ? 'accent' : p.status === 'in_review' ? 'warn' : '';
  return chip(STATUS_WORDS[p.status] || 'Not known yet', kind);
}
function expiryCell(p) {
  if (!isOpen(p) && p.status !== 'expired') return '<span class="dim">No longer open</span>';
  const left = daysUntil(p.expires_on, new Date());
  if (left === null) return '<span class="dim">No date on record</span>';
  if (left < 0) return `<span class="neg">${esc(sayDate(p.expires_on))}</span><span class="sub neg">expired ${plural(-left, 'day')} ago</span>`;
  return `<span class="${left <= WARN_DAYS ? 'wb' : ''}">${esc(sayDate(p.expires_on))}</span><span class="sub">${plural(left, 'day')} left</span>`;
}
function checkedCell(p) {
  if (p.check_mode === 'auto') return p.last_checked_at ? `${esc(stamp(p.last_checked_at))}<span class="sub">office's public data</span>` : '<span class="dim">Automatic check: not run yet</span>';
  return `Updated by hand${p.last_checked_at ? `<span class="sub">last check ${esc(stamp(p.last_checked_at))}</span>` : ''}`;
}
/** red / amber / green for a job, from its own permits and inspections only */
function jobHealth(j) {
  const ps = S.permits.filter(p => p.project_id === j.id && isOpen(p));
  const ids = new Set(ps.map(p => p.id));
  const today = new Date();
  if (ps.some(p => { const d = daysUntil(p.expires_on, today); return d !== null && d < 0; }) || S.inspections.some(i => ids.has(i.permit_id) && i.result === 'failed')) return 'red';
  if (ps.some(p => { const d = daysUntil(p.expires_on, today); return d !== null && d <= WARN_DAYS; }) || ps.some(p => p.status === 'on_hold')) return 'amber';
  return 'green';
}
const nextInspection = ids => S.inspections.filter(i => ids.has(i.permit_id) && ['scheduled', 'requested'].includes(i.result) && (daysUntil(i.scheduled_on, new Date()) ?? -1) >= 0)
  .sort((a, b) => a.scheduled_on.localeCompare(b.scheduled_on))[0];

function permitRows(list, withJob) {
  return list.map(p => {
    const job = S.jobs.find(j => j.id === p.project_id);
    const insp = S.inspections.filter(i => i.permit_id === p.id);
    const row = `<tr data-permit-row="${esc(p.id)}">
      <td><b class="num">${esc(p.permit_no)}</b><span class="sub">${esc(p.kind || 'Permit')}${p.status_raw ? ` · office wording: ${esc(p.status_raw)}` : ''}</span>
        ${insp.length ? `<span class="sub">Inspections: ${insp.map(i => `${esc(i.type)} ${esc(i.result)}${i.scheduled_on ? ' ' + esc(sayDate(i.scheduled_on)) : ''}`).join(' · ')}</span>` : ''}
        ${p.note ? `<span class="sub">Note: ${esc(p.note)}</span>` : ''}</td>
      ${withJob ? `<td>${job ? `<a class="joblink" href="#job-${esc(job.id)}">${esc(job.name)}</a>` : ''}</td>` : ''}
      <td>${statusChip(p)}</td>
      <td>${expiryCell(p)}</td>
      <td>${checkedCell(p)}</td>
      <td class="act">${p.check_mode === 'manual' && editing !== p.id ? `<button class="btn sm" type="button" data-act="edit" data-id="${esc(p.id)}">Update</button>` : ''}</td></tr>`;
    const form = editing === p.id ? `<tr class="editrow"><td colspan="${withJob ? 6 : 5}">
      <form class="edit" data-permit="${esc(p.id)}">
        <div><label for="st-${esc(p.id)}">Status</label>
          <select id="st-${esc(p.id)}" name="status">${HAND_STATUSES.map(s => `<option value="${s}"${s === p.status ? ' selected' : ''}>${esc(STATUS_WORDS[s])}</option>`).join('')}</select></div>
        <div><label for="ex-${esc(p.id)}">Expiry date</label>
          <input id="ex-${esc(p.id)}" name="expires_on" type="date" value="${esc(p.expires_on || '')}"></div>
        <div class="wide"><label for="nt-${esc(p.id)}">Note</label>
          <input id="nt-${esc(p.id)}" name="note" maxlength="500" value="${esc(p.note || '')}"></div>
        <div class="wide row"><button class="btn primary" type="submit">Save</button>
          <button class="btn" type="button" data-act="cancel">Cancel</button></div>
      </form></td></tr>` : '';
    return row + form;
  }).join('');
}
const permitTable = (list, withJob) => `<div class="tw"><table><thead><tr><th>Permit</th>${withJob ? '<th>Job</th>' : ''}<th>Status</th><th>Expires</th><th>Last check</th><th></th></tr></thead><tbody>${permitRows(list, withJob)}</tbody></table></div>`;

// ---------- pages ----------
function pageToday() {
  const today = new Date();
  const items = needsAttention(S, today, WARN_DAYS);
  const open = S.permits.filter(isOpen);
  const expiring = open.filter(p => { const d = daysUntil(p.expires_on, today); return d !== null && d >= 0 && d <= WARN_DAYS; }).length;
  const expired = open.filter(p => { const d = daysUntil(p.expires_on, today); return d !== null && d < 0; }).length;
  const failed = S.inspections.filter(i => i.result === 'failed').length;
  const week = S.inspections.filter(i => ['scheduled', 'requested'].includes(i.result) && (d => d !== null && d >= 0 && d <= 7)(daysUntil(i.scheduled_on, today))).length;
  const active = S.jobs.filter(j => j.status === 'active').length;
  const jobs = S.jobs.length ? `<div class="tw"><table><thead><tr><th>Job</th><th class="n">Permits</th></tr></thead><tbody>${S.jobs.map(j =>
    `<tr><td><span class="jobcell"><span class="rag ${jobHealth(j)}"></span><a class="joblink" href="#job-${esc(j.id)}">${esc(j.name)}</a></span></td><td class="n">${S.permits.filter(p => p.project_id === j.id).length}</td></tr>`).join('')}</tbody></table></div>`
    : '<div class="empty">No jobs have been loaded yet.</div>';
  return `${head('Today', esc(today.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })),
      `<span class="stamp">Loaded from the database ${esc(stamp(S.loadedAt.toISOString()))}</span>`)}
    ${flashLine()}
    <div class="grid g-stats">
      ${stat('Active jobs', active, `${S.jobs.length} on file`)}
      ${stat('Open permits', open.length, `${S.permits.length} tracked`)}
      ${stat('Expiring soon', expiring, `within ${WARN_DAYS} days`, expiring ? 'warn' : '')}
      ${stat('Expired', expired, 'still open on record', expired ? 'bad' : '')}
      ${stat('Failed inspections', failed, 'on record', failed ? 'bad' : '')}
      ${stat('Inspections', week, 'in the next 7 days')}
    </div>
    <div class="split">
      ${frame('Needs a person', items.length ? items.map(i => `<div class="alert ${i.level}"><div class="d">${esc(i.tag)}</div><div class="t">${esc(i.text)}</div>
        ${i.event_id ? `<button class="btn sm" type="button" data-act="seen" data-id="${esc(i.event_id)}">Mark seen</button>` : '<span></span>'}</div>`).join('')
        : '<div class="empty">Nothing needs you right now.</div>', chip(String(items.length), items.some(i => i.level === 'bad') ? 'bad' : items.length ? 'warn' : 'ok'))}
      ${frame('Jobs', jobs, `<a href="#jobs">All jobs</a>`)}
    </div>`;
}

function pageJobs() {
  const rows = S.jobs.map(j => {
    const ps = S.permits.filter(p => p.project_id === j.id);
    const next = nextInspection(new Set(ps.map(p => p.id)));
    const o = office(j.jurisdiction);
    return `<tr><td><span class="jobcell"><span class="rag ${jobHealth(j)}"></span><a class="joblink" href="#job-${esc(j.id)}">${esc(j.name)}</a></span><span class="sub">${esc(j.address || 'No address on record')}</span></td>
      <td>${esc(o.name)}<span class="sub">${o.mode === 'auto' ? 'Automatic check' : 'Updated by hand'}</span></td>
      <td class="n">${ps.filter(isOpen).length} / ${ps.length}</td>
      <td>${next ? `${esc(next.type)}<span class="sub">${esc(sayDate(next.scheduled_on))}</span>` : '<span class="dim">None booked</span>'}</td>
      <td>${chip(j.status === 'active' ? 'Active' : j.status === 'on_hold' ? 'On hold' : 'Closed', j.status === 'active' ? 'ok' : j.status === 'on_hold' ? 'warn' : '')}</td></tr>`;
  }).join('');
  return `${head('Jobs', `${plural(S.jobs.length, 'job')} on file. The dot is red for an expired permit or a failed inspection, amber for a permit expiring within ${WARN_DAYS} days.`)}
    ${frame('All jobs', S.jobs.length ? `<div class="tw"><table><thead><tr><th>Job</th><th>Permit office</th><th class="n">Open / all permits</th><th>Next inspection</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table></div>`
      : '<div class="empty">No jobs have been loaded yet.</div>', chip(plural(S.jobs.filter(j => j.status === 'active').length, 'active job'), 'accent'))}`;
}

function pageJob(id) {
  const j = S.jobs.find(x => x.id === id);
  if (!j) return `${head('Job not found', '<a href="#jobs">Back to jobs</a>')}`;
  const ps = S.permits.filter(p => p.project_id === j.id);
  const o = office(j.jurisdiction);
  const next = nextInspection(new Set(ps.map(p => p.id)));
  return `${head(j.name, `<a href="#jobs">All jobs</a> · ${esc(j.address || 'No address on record')}`,
      chip(j.status === 'active' ? 'Active' : j.status === 'on_hold' ? 'On hold' : 'Closed', j.status === 'active' ? 'ok' : j.status === 'on_hold' ? 'warn' : ''))}
    ${flashLine()}
    <div class="split">
      ${frame('Permits and inspections', ps.length ? permitTable(ps, false) : '<div class="empty">No permits are tracked for this job yet.</div>', chip(plural(ps.length, 'permit'), 'accent'))}
      ${frame('Job record', `<div class="fb"><dl class="kv">
        <dt>Address</dt><dd>${esc(j.address || 'Not on record')}</dd>
        <dt>Permit office</dt><dd>${esc(o.name)}</dd>
        <dt>How it is checked</dt><dd>${o.mode === 'auto' ? 'Automatic, from the office\'s public data' : 'By hand, with a weekly reminder'}</dd>
        <dt>Next inspection</dt><dd>${next ? `${esc(next.type)}, ${esc(sayDate(next.scheduled_on))}` : 'None booked'}</dd>
      </dl></div>`, '', o.why)}
    </div>`;
}

function pagePermits() {
  const keys = [...new Set(S.permits.map(p => p.jurisdiction))].sort((a, b) => office(a).name.localeCompare(office(b).name));
  const insp = [...S.inspections].sort((a, b) => String(b.scheduled_on || '').localeCompare(String(a.scheduled_on || '')));
  const permit = new Map(S.permits.map(p => [p.id, p]));
  return `${head('Permits & inspections', `${plural(S.permits.length, 'permit')} across ${plural(keys.length, 'office')}. Expiry warnings start ${WARN_DAYS} days out.`)}
    ${flashLine()}
    ${keys.length ? keys.map(k => { const o = office(k); return frame(o.name, permitTable(S.permits.filter(p => p.jurisdiction === k), true),
      chip(o.mode === 'auto' ? 'Automatic check' : 'Updated by hand', o.mode === 'auto' ? 'ok' : 'accent'), o.why); }).join('')
      : frame('Permits', '<div class="empty">No permits are tracked yet.</div>')}
    ${frame('Inspections', insp.length ? `<div class="tw"><table><thead><tr><th>Inspection</th><th>Permit</th><th>Job</th><th>Date</th><th>Result</th></tr></thead><tbody>${insp.map(i => {
      const p = permit.get(i.permit_id), j = p && S.jobs.find(x => x.id === p.project_id);
      return `<tr><td><b>${esc(i.type)}</b></td><td class="num">${esc(p?.permit_no || '')}</td><td>${j ? `<a class="joblink" href="#job-${esc(j.id)}">${esc(j.name)}</a>` : ''}</td>
        <td>${esc(sayDate(i.scheduled_on || '')) || '<span class="dim">No date</span>'}</td>
        <td>${chip(i.result, i.result === 'failed' ? 'bad' : i.result === 'passed' ? 'ok' : i.result === 'scheduled' ? 'accent' : '')}</td></tr>`; }).join('')}</tbody></table></div>`
      : '<div class="empty">No inspections on record yet.</div>', chip(plural(insp.length, 'inspection'), 'accent'))}`;
}

function render() {
  if (!S) return;
  const h = location.hash.slice(1) || 'today';
  const page = h.startsWith('job-') ? 'jobs' : ['today', 'jobs', 'permits'].includes(h) ? h : 'today';
  for (const a of document.querySelectorAll('#nav a')) {
    if (a.getAttribute('href') === '#' + page) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  const need = needsAttention(S, new Date(), WARN_DAYS);
  $('#n-today').textContent = need.length || ''; $('#n-today').className = need.some(i => i.level === 'bad') ? 'bad' : '';
  $('#n-jobs').textContent = S.jobs.length; $('#n-permits').textContent = S.permits.filter(isOpen).length;
  $('#main').innerHTML = h.startsWith('job-') ? pageJob(h.slice(4)) : page === 'jobs' ? pageJobs() : page === 'permits' ? pagePermits() : pageToday();
  document.title = `${$('#main h1')?.textContent || 'Command center'} | Construction Command AI`;
}

// ---------- actions ----------
$('#main').addEventListener('click', async e => {
  const b = e.target.closest('[data-act]');
  if (!b || !S) return;
  if (b.dataset.act === 'edit') { editing = b.dataset.id; render(); $(`#st-${CSS.escape(editing)}`)?.focus(); }
  if (b.dataset.act === 'cancel') { editing = null; render(); }
  if (b.dataset.act === 'seen') {
    b.disabled = true;
    try { await cc.markSeen(S.tenant, b.dataset.id); flash = 'Marked as seen.'; } catch (err) { flash = err.message; }
    await load();
  }
});

$('#main').addEventListener('submit', async e => {
  const form = e.target.closest('form.edit');
  if (!form || !S) return;
  e.preventDefault();
  const d = new FormData(form);
  try {
    await cc.updatePermitByHand(S.tenant, form.dataset.permit, { status: d.get('status'), expires_on: d.get('expires_on'), note: d.get('note') });
    editing = null; flash = 'Saved. The change is recorded in the audit log.';
  } catch (err) { flash = err.message; }
  await load();
});

addEventListener('hashchange', () => { editing = null; render(); $('#main').focus({ preventScroll: true }); scrollTo(0, 0); });

// ---------- theme and clock (the theme choice is the only thing kept after the tab closes) ----------
function setTheme(t) {
  if (t === 'light') document.documentElement.dataset.theme = 'light'; else delete document.documentElement.dataset.theme;
  $('#theme').textContent = t === 'light' ? 'Dark' : 'Light';
  try { localStorage.setItem('cca-theme', t); } catch { /* private window: fine */ }
}
$('#theme').addEventListener('click', () => setTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light'));
try { setTheme(localStorage.getItem('cca-theme') === 'light' ? 'light' : 'dark'); } catch { setTheme('dark'); }
const tick = () => { $('#clock').textContent = new Date().toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); };
tick(); setInterval(tick, 30_000);

if (CONFIG.mode === 'preview') { $('#preview').hidden = false; $('#livetext').textContent = 'Preview: stand-in server'; }
load();
