// Keeps the signed-in session for the browser app: saves it, renews it before it runs out, clears it.
// Storage is injected (sessionStorage in the browser, a plain object in tests). sessionStorage on
// purpose: the session ends when the tab closes, so a shared office PC does not stay signed in.

import { AuthError } from './supabase-auth.js';

const RENEW_EARLY_MS = 60_000;   // renew a minute before expiry so a request never goes out stale

/**
 * @param {{ auth: ReturnType<import('./supabase-auth.js').createAuth>,
 *           storage: { getItem(k:string):string|null, setItem(k:string,v:string):void, removeItem(k:string):void },
 *           now?: () => number, key?: string }} opts
 */
export function createSession({ auth, storage, now = Date.now, key = 'cca-session' }) {
  let renewing = null;   // one renewal at a time: Supabase swaps the refresh token on every use

  function load() {
    try {
      const s = JSON.parse(storage.getItem(key) || 'null');
      return s && s.access_token && s.refresh_token && s.user?.id ? s : null;
    } catch { return null; }
  }
  function save(r) {
    const s = {
      access_token: r.access_token,
      refresh_token: r.refresh_token,
      expires_at: now() + (Number(r.expires_in) || 3600) * 1000,
      user: { id: r.user?.id, email: r.user?.email },
    };
    if (!s.access_token || !s.refresh_token || !s.user.id) throw new AuthError('Sign-in service error', 500);
    storage.setItem(key, JSON.stringify(s));
    return s;
  }
  function clear() { storage.removeItem(key); }

  return {
    /** Who is signed in, or null. Never returns the tokens. */
    user() { return load()?.user || null; },

    async signIn(email, password) {
      return save(await auth.signInWithPassword(email, password)).user;
    },

    /** A token that is good right now. Renews when close to expiry; signs out if renewal is refused. */
    async token() {
      const s = load();
      if (!s) throw new AuthError('You are signed out', 401);
      if (s.expires_at - now() > RENEW_EARLY_MS) return s.access_token;
      renewing ||= auth.refresh(s.refresh_token)
        .then(r => save({ ...r, user: r.user || s.user }).access_token)
        .catch(e => { if (e.status !== 0) clear(); throw e; })   // status 0 = no network: keep the session, try later
        .finally(() => { renewing = null; });
      return renewing;
    },

    /** Ends the session on the server too. This browser is cleared even if the server cannot be reached. */
    async signOut() {
      const s = load();
      clear();
      if (s) { try { await auth.signOut(s.access_token); } catch { /* cleared locally either way */ } }
    },

    clear,
  };
}
