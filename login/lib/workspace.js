// Reads and saves one company's "workspace" row (db/migrations/0003_workspace.sql) through Supabase's
// REST API with the signed-in person's own token (never the service key). Row level security in the
// database decides what comes back. As in command-center.js, two belts are added to those braces:
// every request names the company (tenant) id, and every returned row is re-checked.
//
// Two parts:
//   createWorkspaceApi  the two network calls (load, save)
//   createSaver         queues changes, saves them a moment later, retries, and notices when another
//                       tab or person saved first (the row's version number moved on)
// Works in a browser and in Node; fetch and timers are injected so tests run offline.

export class WorkspaceError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

const enc = encodeURIComponent;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
/** The same text for the same value whatever order its keys come in (the database stores keys in its own order). */
export function canon(v) {
  if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
  if (isObj(v)) return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
  return v === undefined ? 'undefined' : JSON.stringify(v);
}

/**
 * @param {{ supabaseUrl: string, anonKey: string, getToken: () => Promise<string>, fetch?: typeof fetch }} opts
 */
export function createWorkspaceApi({ supabaseUrl, anonKey, getToken, fetch: f = globalThis.fetch }) {
  if (!supabaseUrl || !anonKey || !getToken) throw new WorkspaceError('The workspace is not configured');
  const base = supabaseUrl.replace(/\/+$/, '') + '/rest/v1/workspaces';

  async function req(method, query, body, keepalive) {
    const token = await getToken();
    const headers = { apikey: anonKey, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    if (method !== 'GET') headers.Prefer = 'return=representation';
    let res;
    try {
      res = await f(base + query, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), ...(keepalive ? { keepalive: true } : {}) });
    } catch {
      throw new WorkspaceError('Could not reach the database. Check the connection.', 0);
    }
    if (res.status === 401) throw new WorkspaceError('Your sign-in has run out. Sign in again.', 401);
    if (!res.ok) throw new WorkspaceError(`The database refused that request (${res.status}).`, res.status);
    const t = await res.text();
    let rows;
    try { rows = t ? JSON.parse(t) : []; } catch { throw new WorkspaceError('The database sent an answer that could not be read.', 502); }
    if (!Array.isArray(rows)) throw new WorkspaceError('The database sent an answer that could not be read.', 502);
    return rows;
  }
  const tenant = t => { if (!UUID.test(String(t))) throw new WorkspaceError('No company selected'); return String(t); };
  const mine = (rows, id) => {
    if (rows.length > 1) throw new WorkspaceError('The database returned more than one workspace. Nothing is shown.', 500);
    for (const r of rows) if (r.tenant_id !== id) throw new WorkspaceError('The database returned a row from another company. Nothing is shown.', 500);
    return rows[0] || null;
  };

  return {
    /**
     * The company's workspace, or null when none has been set up.
     * @param {{ withMap?: boolean }} o  the map is big and never changes from the browser, so re-reads skip it
     * @returns {Promise<null | { tenant_id: string, data: object, state: object, map?: object, version: number, updated_at: string }>}
     */
    async load(t, { withMap = true } = {}) {
      const id = tenant(t);
      const cols = 'tenant_id,data,state,version,updated_at' + (withMap ? ',map' : '');
      const row = mine(await req('GET', `?select=${cols}&tenant_id=eq.${enc(id)}`), id);
      if (!row) return null;
      if (!isObj(row.data) || !isObj(row.state) || !Number.isInteger(row.version) || (withMap && !isObj(row.map))) {
        throw new WorkspaceError('The workspace in the database is not in the expected shape. Nothing is shown.', 500);
      }
      return row;
    },

    /**
     * Save changed parts, but only on top of the version this browser last saw.
     * @param {{ data?: object, state?: object }} patch  only these two parts can be sent; the database refuses any other column
     * @returns {Promise<{ saved: true, version: number, updated_at: string } | { saved: false }>}
     *          saved:false means the row has moved on (someone else saved) or is no longer visible: nothing was written.
     */
    async save(t, version, patch, { keepalive = false } = {}) {
      const id = tenant(t);
      if (!Number.isInteger(version)) throw new WorkspaceError('The workspace version is missing');
      const body = {};
      for (const k of ['data', 'state']) if (patch[k] !== undefined) { if (!isObj(patch[k])) throw new WorkspaceError('Nothing to save'); body[k] = patch[k]; }
      if (!Object.keys(body).length) throw new WorkspaceError('Nothing to save');
      const row = mine(await req('PATCH', `?tenant_id=eq.${enc(id)}&version=eq.${version}&select=tenant_id,version,updated_at`, body, keepalive), id);
      if (!row) return { saved: false };
      if (!Number.isInteger(row.version) || row.version <= version) throw new WorkspaceError('The database sent an answer that could not be read.', 502);
      return { saved: true, version: row.version, updated_at: row.updated_at };
    },
  };
}

/**
 * Holds the browser's copy of data and state, and gets every change to the database.
 *
 * Each change is kept as a small "what to do" step, not as a finished copy. If another tab or person
 * saved first, the newer row is fetched and the pending steps are done again on top of it, so two
 * people changing different things do not wipe each other out. (Two people changing the SAME thing:
 * the later save wins, and both are told the workspace changed elsewhere.)
 *
 * status(s): s.kind is 'idle' | 'pending' | 'saving' | 'saved' | 'retrying' | 'failed' | 'signedout';
 *            s.stale is true once a newer copy from elsewhere has been merged in (the screens should be reloaded);
 *            s.clash lists the state keys where this browser and someone else changed the SAME thing (this browser's version was kept);
 *            s.message is a plain sentence for failures.
 *
 * @param {{ api: ReturnType<typeof createWorkspaceApi>, tenantId: string,
 *           row: { data: object, state: object, version: number },
 *           onStatus?: (s: object) => void, delay?: number,
 *           setTimer?: typeof setTimeout, clearTimer?: typeof clearTimeout }} opts
 */
export function createSaver({ api, tenantId, row, onStatus = () => {}, delay = 700, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let data = row.data, state = row.state, version = row.version;
  let known = JSON.stringify(data);   // the records as the database last confirmed them, to fall back on
  const seen = new Map(Object.entries(state).map(([k, v]) => [k, canon(v)]));   // each state key as the database last had it
  const clash = new Set();            // state keys that someone else changed while this browser was changing them too
  let ops = [];            // steps not yet confirmed by the database, oldest first
  let timer = null, running = null, stale = false, tries = 0, dead = false;
  let waiters = [];        // flush() callers: resolved when nothing is pending, rejected when saving has stopped
  let last = { kind: 'idle', stale: false, pending: 0 };

  const RETRY = new Set([0, 408, 429, 502, 503, 504]);   // no connection, or the service is busy: worth another try
  const tell = (kind, message) => { last = { kind, stale, clash: [...clash], pending: ops.length, message }; try { onStatus(last); } catch { /* a broken status line must not stop a save */ } };
  const settle = err => { const w = waiters; waiters = []; for (const x of w) (err ? x.no(err) : x.ok()); };
  const schedule = ms => { if (timer) clearTimer(timer); timer = setTimer(() => { timer = null; run(); }, ms); };
  const applyState = (op, s) => { if (op.value === undefined) delete s[op.key]; else s[op.key] = op.value; };
  /** Redo every pending step on top of the given copies. A record step that no longer makes sense is handed back to its form. */
  function redo(d, s) {
    for (const op of ops.slice()) {
      if (op.part === 'state') { applyState(op, s); continue; }
      try { op.result = op.fn(d); } catch (e) { ops = ops.filter(o => o !== op); op.done.no(e); }
    }
  }

  function run() {
    if (running) return running;
    if (dead || !ops.length) { if (!ops.length) settle(); return Promise.resolve(); }
    running = (async () => {
      let sent = ops.slice();
      tell('saving');
      try {
        for (let round = 0; ; round++) {
          sent = sent.filter(o => ops.includes(o));
          if (!sent.length) break;                       // every step in this batch was handed back
          const patch = {};
          if (sent.some(o => o.part === 'state')) patch.state = state;
          if (sent.some(o => o.part === 'data')) patch.data = data;
          const r = await api.save(tenantId, version, patch);
          if (r.saved) {
            version = r.version;
            if (patch.data) known = JSON.stringify(data);
            for (const o of sent) if (o.part === 'state') { if (o.key in state) seen.set(o.key, canon(state[o.key])); else seen.delete(o.key); }
            break;
          }
          // The row moved on: someone else saved first. Fetch the newer copy and redo the pending steps on it.
          if (round >= 3) throw new WorkspaceError('The workspace keeps changing somewhere else.', 409);
          const fresh = await api.load(tenantId, { withMap: false });
          if (!fresh) throw new WorkspaceError('This workspace is no longer available to this sign-in.', 403);
          known = JSON.stringify(fresh.data);
          // did they change a key this browser is about to write? Then one of the two versions is about to be replaced: say so.
          for (const o of ops) if (o.part === 'state' && canon(fresh.state[o.key]) !== (seen.get(o.key) ?? 'undefined')) clash.add(o.key);
          seen.clear(); for (const [k, v] of Object.entries(fresh.state)) seen.set(k, canon(v));
          redo(fresh.data, fresh.state);
          data = fresh.data; state = fresh.state; version = fresh.version; stale = true;
        }
        ops = ops.filter(o => !sent.includes(o));
        tries = 0;
        for (const o of sent) o.done?.ok(o.result);
        tell(ops.length ? 'pending' : 'saved');
      } catch (e) {
        const status = e instanceof WorkspaceError ? e.status : undefined;
        if (RETRY.has(status)) {
          // keep every step and try again, slower each time
          tries++;
          tell('retrying', 'Could not save. Your changes are kept on this page and will be tried again.');
        } else {
          // refused or signed out: stop for good and say plainly what is and is not saved
          dead = true;
          const lost = ops; ops = [];
          data = JSON.parse(known);
          const msg = status === 401 ? 'Your sign-in ran out before your last change was saved. Sign in again and redo it.'
            : `${(e && e.message) || 'Could not save.'} Saving has stopped. Anything changed since the last "Saved" is not saved. Reload the page.`;
          const err = new WorkspaceError(msg, status);
          for (const o of lost) o.done?.no(err);
          tell(status === 401 ? 'signedout' : 'failed', msg);
          settle(err);
        }
      } finally { running = null; }
      if (dead) return;
      if (!ops.length) settle();
      else if (tries) schedule(Math.min(30000, 1000 * 2 ** Math.min(tries, 5)));
      else if (!timer) schedule(0);
    })();
    return running;
  }

  return {
    /** The current copies. Treat them as read-only; change them through the two methods below. */
    get data() { return data; },
    get state() { return state; },
    get version() { return version; },
    get status() { return last; },
    pending: () => ops.length,

    /** Set (or, with undefined, remove) one key of the state part. Saved a moment later. Returns false if saving has stopped. */
    setState(key, value) {
      if (dead) { tell(last.kind, last.message); return false; }
      const op = { part: 'state', key: String(key), value: value === undefined ? undefined : JSON.parse(JSON.stringify(value)) };
      if (!running) ops = ops.filter(o => !(o.part === 'state' && o.key === op.key));   // a newer value replaces an unsent older one
      applyState(op, state);
      ops.push(op);
      tell('pending');
      if (!tries) schedule(delay);      // while retrying, the retry timer already has it
      return true;
    },

    /**
     * Change the records (add a job, edit a sub). fn(data) edits the stored records in place and may
     * return a value. Saved at once; the promise settles when the database has it, or says why not.
     */
    changeData(fn) {
      if (dead) return Promise.reject(new WorkspaceError(last.message || 'Saving has stopped. Reload the page.', 409));
      const op = { part: 'data', fn };
      const before = JSON.stringify(data);
      try { op.result = fn(data); } catch (e) { data = JSON.parse(before); return Promise.reject(e); }
      const p = new Promise((ok, no) => { op.done = { ok, no }; });
      ops.push(op);
      tell('pending');
      if (!tries) schedule(0);
      return p;
    },

    /** Save now. Resolves when nothing is waiting; rejects when saving has stopped (refused or signed out). */
    flush() {
      if (dead) return Promise.reject(new WorkspaceError(last.message || 'Could not save.', 409));
      if (!ops.length && !running) return Promise.resolve();
      const p = new Promise((ok, no) => waiters.push({ ok, no }));
      if (!running && !tries) { if (timer) { clearTimer(timer); timer = null; } run(); }
      return p;
    },

    /** Try again now (the "Try again" button, or the connection coming back). */
    retryNow() { if (!dead && !running && ops.length) { if (timer) { clearTimer(timer); timer = null; } run(); } },

    /** Last-moment save when the page is closing (the browser lets a small request finish after the tab is gone). */
    flushOnExit() {
      if (dead || running || !ops.length || ops.some(o => o.part === 'data')) return false;
      if (JSON.stringify(state).length > 60000) return false;       // the browser's limit for these requests is about 64 KB
      api.save(tenantId, version, { state }, { keepalive: true }).catch(() => {});
      return true;
    },
  };
}
