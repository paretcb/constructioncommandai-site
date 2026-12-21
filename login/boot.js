// The front door of the signed-in command center. Plain JavaScript, no libraries.
//
// Order of events, and why:
//   1. Signed out: only the sign-in form is on the page. No company data is in any file this page loads,
//      and no data request is made.
//   2. Sign in (email and password, checked by the database's own sign-in service).
//   3. Which company? The database lists the companies this login belongs to. None: turned away, signed out.
//   4. Fetch that company's workspace row. Only then is the demo's engine (engine.js) started and handed a
//      private copy of the records.
// Nothing here decides who may see what: the database does (row level security). This file only refuses
// to show anything that does not look right.

import { CONFIG } from './config.js';
import { KEYS } from './keys.js';
import { createAuth } from './lib/supabase-auth.js';
import { createSession } from './lib/session.js';
import { createWorkspaceApi, createSaver } from './lib/workspace.js';
import { startEngine } from './engine.js';

const $ = s => document.querySelector(s);
const auth = createAuth(CONFIG);
const session = createSession({ auth, storage: sessionStorage });
const api = createWorkspaceApi({ ...CONFIG, getToken: () => session.token() });
const LOCAL = 'cca-ws-';                      // this browser's own display choices (theme, voice on or off)
const TAB = 'cca-ws-tab-';                    // this tab only (which preview is showing, one-line "Saved" notes)
const TAB_KEYS = new Set(['ccc-role', 'ccc-schedflash', 'ccc-docflash']);

let saver = null;          // set once a workspace is open
let wantReload = false;    // the screens asked for a reload; it happens as soon as the save is confirmed

if (CONFIG.mode === 'preview') $('#preview').hidden = false;

// ---------- sign in / out ----------
function showSignIn(message = '') {
  $('#shell').hidden = true; $('#loading').hidden = true; $('#signin').hidden = false;
  $('#signin-msg').textContent = message;
  $('#password').value = '';
  document.title = 'Sign in | Construction Command AI';
}
function showLoading(message, canLeave = false) {
  $('#shell').hidden = true; $('#signin').hidden = true; $('#loading').hidden = false;
  $('#loading-msg').textContent = message; $('#loading-out').hidden = !canLeave;
}
async function signOut(message) {
  await session.signOut();
  for (const k of Object.keys(sessionStorage)) if (k.startsWith(TAB) || k === 'cca-tenant') sessionStorage.removeItem(k);
  if (saver) {            // a workspace was open: the surest way to clear every record from this page is a fresh page
    sessionStorage.setItem('cca-ws-bye', message || 'You are signed out.');
    realReload();
  } else showSignIn(message || 'You are signed out.');
}
const realReload = () => window.location.reload();

$('#signin-form').addEventListener('submit', async e => {
  e.preventDefault();
  const btn = $('#signin-btn');
  btn.disabled = true; $('#signin-msg').textContent = '';
  try {
    await session.signIn($('#email').value.trim(), $('#password').value);
    $('#password').value = '';
    await open();
  } catch (err) {
    showSignIn(err.message || 'Sign-in failed');
  } finally { btn.disabled = false; }
});
$('#loading-out').addEventListener('click', () => signOut());
$('#signout').addEventListener('click', async () => {
  if (saver && saver.pending()) {
    try { await saver.flush(); } catch { /* the save line already says what was not saved */ }
  }
  signOut();
});
$('#skiplink').addEventListener('click', e => { e.preventDefault(); const v = $('#view'); v.tabIndex = -1; v.focus(); });

// ---------- the save line ----------
function showStatus(s) {
  const bar = $('#wsbar'), line = $('#wsave');
  const time = new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  let cls = '', text = '';
  if (s.kind === 'pending' || s.kind === 'saving') { cls = 'busy'; text = 'Saving…'; }
  else if (s.kind === 'saved') { cls = 'ok'; text = `Saved ${time}`; }
  else if (s.kind === 'retrying') { cls = 'warn'; text = s.message; }
  else if (s.kind === 'failed' || s.kind === 'signedout') { cls = 'bad'; text = s.message; }
  if (s.stale && (s.kind === 'saved' || s.kind === 'idle')) {
    cls = 'warn';
    text = s.clash && s.clash.length
      ? 'Someone else changed the same list at the same moment. Your version was kept and theirs was replaced. Reload and check it.'
      : 'This command center was also changed in another window or by someone else. Both changes are saved. Reload to see everything.';
  }
  bar.className = 'wsbar ' + cls;
  line.textContent = text;
  $('#wsretry').hidden = s.kind !== 'retrying';
  $('#wsreload').hidden = !(s.stale || s.kind === 'failed');
  if (wantReload && s.kind === 'saved' && !s.pending) realReload();
}
$('#wsretry').addEventListener('click', () => saver && saver.retryNow());
$('#wsreload').addEventListener('click', realReload);
window.addEventListener('online', () => saver && saver.retryNow());
window.addEventListener('pagehide', () => { if (saver) saver.flushOnExit(); });
window.addEventListener('beforeunload', e => { if (saver && saver.pending() && !wantReload && saver.status.kind !== 'signedout') { e.preventDefault(); e.returnValue = ''; } });

// ---------- what the demo's engine is handed in place of the browser's own storage ----------
// The demo reads and writes localStorage keys named "ccc-...". Here each key goes to one of three places:
// the workspace row in the database (everything people change on the screens), this browser (display
// choices), or this tab (which preview is showing). The engine itself is not changed.
function makeStorage() {
  const saved = new Set(KEYS.saved), local = new Set(KEYS.local);
  const where = k => TAB_KEYS.has(k) ? [sessionStorage, TAB] : [localStorage, LOCAL];
  const methods = {
    getItem(k) {
      if (saved.has(k)) return k in saver.state ? JSON.stringify(saver.state[k]) : null;
      if (!local.has(k)) return null;
      const [st, pre] = where(k);
      try { return st.getItem(pre + k); } catch { return null; }
    },
    setItem(k, v) {
      if (saved.has(k)) { let val; try { val = JSON.parse(v); } catch { return; } if (saver.setState(k, val)) Object.defineProperty(this, k, { value: 1, enumerable: true, configurable: true }); return; }
      if (!local.has(k)) return;                      // a key this build does not know: kept nowhere (the build stops on new keys)
      const [st, pre] = where(k);
      try { st.setItem(pre + k, v); } catch { /* private browsing: the choice just does not stick */ }
    },
    removeItem(k) {
      if (saved.has(k)) { if (k in saver.state && saver.setState(k, undefined)) delete this[k]; return; }
      if (!local.has(k)) return;
      const [st, pre] = where(k);
      try { st.removeItem(pre + k); } catch { /* nothing to remove */ }
    },
  };
  // Object.keys(storage) must list the saved keys, as it does for the real localStorage (the demo's "reset" uses it)
  const storage = Object.create(methods);
  for (const k of Object.keys(saver.state)) if (saved.has(k)) Object.defineProperty(storage, k, { value: 1, enumerable: true, configurable: true });
  return storage;
}

// `location` for the engine: the real one, except that reload() first makes sure the last change is saved.
function makeLocation() {
  const real = window.location;
  return new Proxy({}, {
    get: (_, k) => k === 'reload' ? reloadWhenSaved : (typeof real[k] === 'function' ? real[k].bind(real) : real[k]),
    set: (_, k, v) => { real[k] = v; return true; },
  });
}
function reloadWhenSaved() {
  wantReload = true;
  saver.flush().then(realReload, () => { wantReload = false; });   // not saved: stay on this page; the save line says why
}

// ---------- open the signed-in person's workspace ----------
async function open() {
  const user = session.user();
  if (!user) return showSignIn();
  showLoading('Opening your command center…');
  let row, tenantId;
  try {
    const members = await auth.memberships(await session.token(), user.id);
    if (!Array.isArray(members) || !members.length) {
      await session.signOut();
      return showSignIn('This sign-in is not linked to a company yet. Ask Construction Command AI to finish your setup.');
    }
    const savedTenant = sessionStorage.getItem('cca-tenant');
    tenantId = (members.find(m => m.tenant_id === savedTenant) || members[0]).tenant_id;
    row = await api.load(tenantId);
  } catch (err) {
    if (err.status === 401) { session.clear(); return showSignIn('Your sign-in has run out. Sign in again.'); }
    return showLoading(err.message || 'Could not open your command center.', true);
  }
  if (!row) return showLoading('Your sign-in works, but no command center has been set up for your company yet. Ask Construction Command AI to finish your setup.', true);
  if (row.data.format !== 1 || row.data.pack !== KEYS.pack || !Array.isArray(row.data.PROJECTS) || !Array.isArray(row.data.VENDORS)) {
    return showLoading('The command center stored for your company is not in a form this version can open. Nothing is shown. Ask Construction Command AI to check it.', true);
  }
  sessionStorage.setItem('cca-tenant', tenantId);

  saver = createSaver({ api, tenantId, row, onStatus: showStatus });
  const host = {
    storage: makeStorage(),
    location: makeLocation(),
    provider: `Signed in as ${user.email || 'your account'}`,
    reload: reloadWhenSaved,
    /** Change the stored records (add or edit a job or a sub). fn(data) edits them in place. */
    changeData: (_label, fn) => saver.changeData(fn),
  };
  // the engine gets its own copy: it works on the records in place (dates, totals), and those working
  // copies must never be what is saved back
  const ws = structuredClone(row.data);
  ws.GIS = structuredClone(row.map);
  row.map = null;
  $('#signin').hidden = true; $('#loading').hidden = true; $('#shell').hidden = false;
  $('#samplebar').hidden = row.data.sample !== true;
  document.title = `${row.data.COMPANY || 'Command center'} | Construction Command AI`;
  try {
    startEngine(ws, host);
  } catch (err) {
    console.error(err);
    showLoading('Your command center could not be drawn from the stored records. Nothing was changed. Ask Construction Command AI to check it.', true);
  }
}

const bye = sessionStorage.getItem('cca-ws-bye');
if (bye) { sessionStorage.removeItem('cca-ws-bye'); showSignIn(bye); }
else if (session.user()) open();
else showSignIn();
