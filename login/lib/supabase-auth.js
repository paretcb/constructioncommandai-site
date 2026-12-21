// Sign-in wiring for Supabase Auth, using plain fetch (no Supabase library, no npm install).
// Works in a browser and in Node. The network call is injected so tests run offline.
//
// Rules this module keeps:
// - only the public anon key is used here; the service key never comes near the browser
// - no self sign-up: magic links go only to existing users (create_user: false)
// - error messages never include the password or tokens

export class AuthError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

/**
 * @param {{ supabaseUrl: string, anonKey: string, fetch?: typeof fetch }} opts
 */
export function createAuth({ supabaseUrl, anonKey, fetch: f = globalThis.fetch }) {
  if (!supabaseUrl || !anonKey) throw new AuthError('Auth is not configured');
  const base = supabaseUrl.replace(/\/+$/, '');

  async function call(path, { method = 'POST', body, token } = {}) {
    const headers = { apikey: anonKey, 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    let res;
    try {
      res = await f(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    } catch {
      throw new AuthError('Could not reach the sign-in service', 0);
    }
    const text = await res.text();
    const data = text ? safeJson(text) : null;
    if (!res.ok) throw new AuthError(friendly(res.status), res.status);
    return data;
  }

  return {
    /** Email + password. Returns { access_token, refresh_token, expires_in, user }. */
    async signInWithPassword(email, password) {
      if (!email || !password) throw new AuthError('Enter your email and password', 400);
      return call('/auth/v1/token?grant_type=password', { body: { email, password } });
    },

    /** One-time sign-in link by email, for existing users only. */
    async sendMagicLink(email, redirectTo) {
      if (!email) throw new AuthError('Enter your email', 400);
      const q = redirectTo ? `?redirect_to=${encodeURIComponent(redirectTo)}` : '';
      await call('/auth/v1/otp' + q, { body: { email, create_user: false } });
      return { sent: true };
    },

    async refresh(refreshToken) {
      return call('/auth/v1/token?grant_type=refresh_token', { body: { refresh_token: refreshToken } });
    },

    async getUser(accessToken) {
      return call('/auth/v1/user', { method: 'GET', token: accessToken });
    },

    /** Revokes the refresh token on the server, not just in this browser. */
    async signOut(accessToken) {
      await call('/auth/v1/logout', { token: accessToken });
      return { signedOut: true };
    },

    /**
     * The companies and roles this user holds. Row level security already limits what comes back;
     * the user_id filter just narrows it to the signed-in person's own rows.
     */
    async memberships(accessToken, userId) {
      const q = `/rest/v1/memberships?select=tenant_id,role&user_id=eq.${encodeURIComponent(userId)}`;
      return call(q, { method: 'GET', token: accessToken });
    },
  };
}

function safeJson(t) { try { return JSON.parse(t); } catch { return null; } }

function friendly(status) {
  if (status === 400 || status === 401) return 'Email or password not recognised';
  if (status === 403) return 'This account is not allowed to sign in';
  if (status === 422) return 'That request was not accepted';
  if (status === 429) return 'Too many attempts. Wait a minute and try again';
  return 'Sign-in service error';
}
