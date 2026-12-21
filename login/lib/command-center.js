// What the command center screens read and write, through Supabase's REST API with the signed-in
// user's own token (never the service key). The database's row level security decides what comes
// back. This module adds two belts to those braces: every request also filters on the company
// (tenant) id, and every returned row is re-checked, so one stray row stops the screen instead of
// showing another company's data.

export class DataError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

const enc = encodeURIComponent;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
// What a person may set by hand. Same list as the database's own check on permits.status.
export const HAND_STATUSES = ['not_submitted', 'in_review', 'approved', 'issued', 'on_hold', 'finaled', 'expired', 'cancelled'];

/**
 * @param {{ supabaseUrl: string, anonKey: string, getToken: () => Promise<string>, fetch?: typeof fetch }} opts
 */
export function createCommandCenter({ supabaseUrl, anonKey, getToken, fetch: f = globalThis.fetch }) {
  if (!supabaseUrl || !anonKey || !getToken) throw new DataError('The command center is not configured');
  const base = supabaseUrl.replace(/\/+$/, '') + '/rest/v1';

  async function req(method, path, body) {
    const token = await getToken();
    const headers = { apikey: anonKey, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    if (method !== 'GET') headers.Prefer = 'return=representation';
    let res;
    try {
      res = await f(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch {
      throw new DataError('Could not reach the database. Check the connection and try again.', 0);
    }
    if (res.status === 401) throw new DataError('Your sign-in has run out. Sign in again.', 401);
    if (!res.ok) throw new DataError(`The database refused that request (${res.status}).`, res.status);
    const t = await res.text();
    let rows;
    try { rows = t ? JSON.parse(t) : []; } catch { throw new DataError('The database sent an answer that could not be read.', 502); }
    if (!Array.isArray(rows)) throw new DataError('The database sent an answer that could not be read.', 502);
    return rows;
  }

  function tenantId(t) {
    if (!UUID.test(String(t))) throw new DataError('No company selected');
    return String(t);
  }

  /** Read one table for one company, then refuse the lot if any row belongs to someone else. */
  async function read(table, t, select, extra = '', field = 'tenant_id') {
    const id = tenantId(t);
    const rows = await req('GET', `/${table}?select=${select}&${field}=eq.${enc(id)}${extra}`);
    for (const r of rows) {
      if (r[field] !== id) throw new DataError('The database returned a row from another company. Nothing is shown.', 500);
    }
    return rows;
  }

  return {
    /** The company's name. */
    async company(t) {
      const rows = await read('tenants', t, 'id,name', '', 'id');
      return rows[0] || null;
    },
    jobs: t => read('projects', t, 'id,tenant_id,name,address,jurisdiction,status', '&order=name.asc'),
    permits: t => read('permits', t,
      'id,tenant_id,project_id,jurisdiction,permit_no,kind,status,status_raw,check_mode,expires_on,issued_on,last_checked_at,note',
      '&order=permit_no.asc'),
    inspections: t => read('inspections', t, 'id,tenant_id,permit_id,type,scheduled_on,result,result_raw', '&order=scheduled_on.asc'),
    /** What the morning permit check found and nobody has marked as seen yet. */
    findings: t => read('permit_events', t, 'id,tenant_id,permit_id,kind,detail,found_at,seen_at',
      '&seen_at=is.null&order=found_at.desc&limit=100'),

    /** Mark one finding as seen. The database lets a member change that one column and nothing else. */
    async markSeen(t, eventId, when = new Date()) {
      const id = tenantId(t);
      if (!UUID.test(String(eventId))) throw new DataError('That item could not be found');
      const rows = await req('PATCH', `/permit_events?id=eq.${enc(eventId)}&tenant_id=eq.${enc(id)}`, { seen_at: when.toISOString() });
      if (rows.length !== 1) throw new DataError('That item could not be marked as seen', 404);
      return true;
    },

    /**
     * A person updates a permit by hand (the only route for offices with no public data).
     * Only these three fields can be sent; the database's audit log records who changed what.
     */
    async updatePermitByHand(t, permitId, { status, expires_on, note }) {
      const id = tenantId(t);
      if (!UUID.test(String(permitId))) throw new DataError('That permit could not be found');
      if (!HAND_STATUSES.includes(status)) throw new DataError('Pick a status from the list');
      if (expires_on && !DATE.test(expires_on)) throw new DataError('Enter the expiry date as a date');
      const patch = { status, expires_on: expires_on || null, note: String(note || '').slice(0, 500) || null };
      const rows = await req('PATCH', `/permits?id=eq.${enc(permitId)}&tenant_id=eq.${enc(id)}`, patch);
      if (rows.length !== 1 || rows[0].tenant_id !== id) throw new DataError('That permit could not be updated', 404);
      return rows[0];
    },
  };
}

// ---------- plain-English reading of the data (no network; used by the screens and tested in Node) ----------

export const STATUS_WORDS = {
  not_submitted: 'Not submitted', in_review: 'In review', approved: 'Approved', issued: 'Issued',
  on_hold: 'On hold', finaled: 'Closed out', expired: 'Expired', cancelled: 'Cancelled', unknown: 'Not known yet',
};
const CLOSED = new Set(['finaled', 'expired', 'cancelled']);

/** Whole days from today to an ISO date (negative = past). Dates are compared as calendar days. */
export function daysUntil(iso, today) {
  if (!iso || !DATE.test(String(iso).slice(0, 10))) return null;
  const a = Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
  const b = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  return Math.round((a - b) / 86_400_000);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** 2027-01-02 -> Jan 2, 2027 (no time zone involved, so the day never shifts). */
export function sayDate(iso) {
  return DATE.test(String(iso).slice(0, 10)) ? `${MONTHS[+iso.slice(5, 7) - 1]} ${+iso.slice(8, 10)}, ${iso.slice(0, 4)}` : '';
}

/**
 * Everything on the "Today" screen that needs a person, worked out from the records themselves
 * (expiry dates, inspection results) plus whatever the morning check has written.
 * Returns items sorted worst first: { level: 'bad'|'warn'|'info', tag (two words at most), text, permit_id, event_id? }.
 */
export function needsAttention({ permits, inspections, findings, jobs }, today, warnDays = 45) {
  const job = new Map(jobs.map(j => [j.id, j]));
  const permit = new Map(permits.map(p => [p.id, p]));
  const where = p => `${job.get(p.project_id)?.name || 'Unknown job'}, permit ${p.permit_no}`;
  const out = [];

  for (const p of permits) {
    if (CLOSED.has(p.status)) continue;
    const left = daysUntil(p.expires_on, today);
    if (left === null) continue;
    if (left < 0) out.push({ level: 'bad', rank: 0, tag: 'Expired', text: `${where(p)}: expired ${-left} day${left === -1 ? '' : 's'} ago.`, permit_id: p.id });
    else if (left <= warnDays) out.push({ level: 'warn', rank: 2, tag: `${left} day${left === 1 ? '' : 's'}`, text: `${where(p)}: expires in ${left} day${left === 1 ? '' : 's'}.`, permit_id: p.id });
  }
  for (const i of inspections) {
    const p = permit.get(i.permit_id);
    if (!p || CLOSED.has(p.status)) continue;
    const d = daysUntil(i.scheduled_on, today);
    if (i.result === 'failed') out.push({ level: 'bad', rank: 1, tag: 'Failed', text: `${where(p)}: ${i.type} inspection failed${i.scheduled_on ? ' on ' + sayDate(i.scheduled_on) : ''}.`, permit_id: p.id });
    else if ((i.result === 'scheduled' || i.result === 'requested') && d !== null && d >= 0 && d <= 7) {
      out.push({ level: 'info', rank: 4, tag: d === 0 ? 'Today' : d === 1 ? 'Tomorrow' : `In ${d} days`, text: `${where(p)}: ${i.type} inspection ${d === 0 ? 'today' : d === 1 ? 'tomorrow' : 'in ' + d + ' days'}.`, permit_id: p.id });
    }
  }
  const FOUND = {
    status_changed: (p, d) => `${where(p)}: the office changed the status from ${STATUS_WORDS[d.from] || d.from || 'unknown'} to ${STATUS_WORDS[d.to] || d.to || 'unknown'}.`,
    manual_check_due: p => `${where(p)}: time for this week's check with the office (no public data for this one).`,
    not_found: p => `${where(p)}: not found in the office's public data. Check the number.`,
    source_error: p => `${where(p)}: the office's public data could not be read this morning. Status left as it was.`,
  };
  const FOUND_TAG = { status_changed: 'Changed', manual_check_due: 'Check due', not_found: 'Not found', source_error: 'No data' };
  for (const e of findings) {
    const p = permit.get(e.permit_id);
    const say = FOUND[e.kind];
    if (!p || !say) continue;   // expiry and failed inspections are already listed above from the records
    out.push({ level: e.kind === 'status_changed' ? 'warn' : 'info', rank: 3, tag: FOUND_TAG[e.kind], text: say(p, e.detail || {}), permit_id: p.id, event_id: e.id });
  }
  return out.sort((a, b) => a.rank - b.rank || a.text.localeCompare(b.text)).map(({ rank, ...x }) => x);
}
