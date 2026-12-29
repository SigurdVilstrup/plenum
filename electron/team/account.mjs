// Plenum Team sign-in: Supabase Auth email OTP over fetch. No SDK, no deep link.
// The session lives in the existing encrypted secrets store (Keychain-backed master key).
import path from 'node:path';
import * as store from '../lane/secrets.mjs';
import { runHome } from '../paths.mjs';
import { SUPABASE_URL, SUPABASE_KEY } from './config.mjs';

// Under runHome() so the MCP/tab guards that protect ~/.plenum cover it.
export const teamDir = () => path.join(runHome(), 'team');
const SESSION = 'TEAM_SESSION';

let fetchImpl = (...a) => fetch(...a);
let session = null; // { access_token, refresh_token, expires_at, email, user_id }
let refreshing = null;
let authEpoch = 0;

/** Test hook. */
export function _setFetch(fn) {
  fetchImpl = fn;
  session = null;
  refreshing = null;
  authEpoch += 1;
}

function userIdFromJwt(token) {
  try {
    const part = String(token || '').split('.')[1];
    if (!part) return null;
    const sub = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'))?.sub;
    return typeof sub === 'string' && sub ? sub : null;
  } catch {
    return null;
  }
}

async function auth(p, body, token) {
  const res = await fetchImpl(`${SUPABASE_URL}/auth/v1${p}`, {
    method: 'POST',
    headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body ?? {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.msg || data.error_description || data.message || `Sign-in failed (${res.status})`);
    err.code = data.error_code || data.code || res.status;
    err.status = res.status;
    throw err;
  }
  return data;
}

async function save(s) {
  session = s;
  if (s) await store.set(teamDir(), SESSION, JSON.stringify(s));
  else await store.remove(teamDir(), SESSION).catch(() => {});
}

function fromAuth(d, prev = null) {
  return {
    access_token: d.access_token,
    refresh_token: d.refresh_token,
    expires_at: d.expires_at,
    email: d.user?.email ?? prev?.email ?? null,
    user_id: d.user?.id ?? prev?.user_id ?? userIdFromJwt(d.access_token),
  };
}

async function load() {
  if (session) return session;
  const map = await store.getMap(teamDir(), [SESSION]).catch(() => ({}));
  if (!map[SESSION]) return null;
  try {
    session = JSON.parse(map[SESSION]);
  } catch {
    session = null;
  }
  return session;
}

export function normalizeEmail(email) {
  const e = String(email ?? '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new Error('Enter a valid email address.');
  return e;
}

export const OTP_LENGTH = 8;
export const OTP_TTL_S = 60;

export function normalizeCode(code) {
  const c = String(code ?? '').replace(/\D/g, '');
  // Accept a 6-digit code until every client and the mailer have moved to 8.
  if (c.length !== 6 && c.length !== OTP_LENGTH) throw new Error('Enter the code from the email.');
  return c;
}

export function normalizeInvite(code, { required = false } = {}) {
  const c = String(code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!c) {
    if (required) throw new Error('Enter the invite code.');
    return '';
  }
  if (c.length !== 8) throw new Error('Enter the 8-character invite code.');
  return `${c.slice(0, 4)}-${c.slice(4)}`;
}

async function rpc(name, body, token) {
  const res = await fetchImpl(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${token || SUPABASE_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body ?? {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = String(data.message || data.error || data.msg || `Request failed (${res.status})`);
    const err = new Error(msg.replace(/^.*?:\s*/, '') || msg);
    err.code = data.code || res.status;
    err.status = res.status;
    throw err;
  }
  return data;
}

async function prepareInvite(email, invite, { required = false } = {}) {
  const code = normalizeInvite(invite, { required });
  if (!code) return;
  try {
    await rpc('account_invite_prepare', { p_email: email, p_code: code });
  } catch (err) {
    if (/bad_invite/i.test(err.message)) throw new Error('That invite is not valid.');
    throw err;
  }
}

// Existing accounts sign in with email. Creating an account needs a one-time invite.
export async function sendCode(email, invite, { create = false } = {}) {
  const normalized = normalizeEmail(email);
  try {
    await prepareInvite(normalized, invite, { required: create });
    await auth('/otp', { email: normalized, create_user: true });
  } catch (err) {
    if (err.status === 429 || err.code === 'over_email_send_rate_limit') throw new Error('Too many codes sent. Wait a minute and try again.');
    if (err.code === 'otp_disabled' || err.code === 'signup_disabled') throw new Error('Sign-up is paused right now. Try again later.');
    if (err.status === 403 || /ask a signed-in user for an invite/i.test(err.message)) throw new Error('Ask a signed-in user for an invite.');
    throw err;
  }
}

export async function createInvite() {
  const token = await accessToken();
  if (!token) throw new Error('Signed out.');
  const data = await rpc('account_invite_create', {}, token);
  if (!data?.code) throw new Error('Could not make an invite.');
  return data;
}

export function inviteLink(code) {
  return `https://plenum.sh/account/?invite=${encodeURIComponent(normalizeInvite(code))}`;
}

export async function verifyCode(email, code) {
  const myEpoch = ++authEpoch;
  refreshing = null;
  const d = await auth('/verify', { type: 'email', email: normalizeEmail(email), token: normalizeCode(code) });
  if (myEpoch !== authEpoch) throw new Error('Signed out.');
  await save(fromAuth(d));
  return status();
}

/** Valid access token, refreshed when within a minute of expiry. null when signed out. */
export async function accessToken() {
  const s = await load();
  if (!s) return null;
  if (s.expires_at && s.expires_at * 1000 - Date.now() > 60_000) return s.access_token;
  if (refreshing) return refreshing;
  const myEpoch = authEpoch;
  refreshing = (async () => {
    try {
      const d = await auth('/token?grant_type=refresh_token', { refresh_token: s.refresh_token });
      if (myEpoch !== authEpoch) return null;
      await save(fromAuth(d, s));
      return session?.access_token ?? null;
    } catch (err) {
      if (myEpoch !== authEpoch) return null;
      // 4xx (except rate limiting) means the session is dead: expired, used, revoked. 5xx/offline: keep it.
      if (err.status >= 400 && err.status < 500 && err.status !== 429) { await save(null); return null; }
      throw err;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

/** REST call as the signed-in user. */
export async function rest(p, init = {}) {
  const token = await accessToken();
  if (!token) throw new Error('Signed out.');
  return fetchImpl(`${SUPABASE_URL}${p}`, { ...init, headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${token}`, ...(init.headers || {}) } });
}

/** { signedIn, userId, email, active } — active means the account may load Plenum Team. */
export async function status() {
  const s = await load();
  if (!s) return { signedIn: false };
  const uid = () => (session?.user_id ?? s.user_id ?? userIdFromJwt(session?.access_token ?? s.access_token)) || null;
  let res;
  try {
    res = await rest('/rest/v1/accounts?select=active');
  } catch (err) {
    if (err.message === 'Signed out.') return { signedIn: false };
    return { signedIn: true, userId: uid(), email: s.email, active: null, offline: true };
  }
  if (!res.ok) return { signedIn: true, userId: uid(), email: s.email, active: null, offline: true };
  const rows = await res.json();
  return { signedIn: true, userId: uid(), email: session?.email ?? s.email, active: rows[0]?.active === true };
}

const ACCOUNT_PAGE = 'https://plenum.sh/account/';

/**
 * plenum.sh/account/ for upgrading: a single-use link signed in as this account when the server
 * hands one out, else the plain page (sign in there with a code).
 */
export async function upgradeUrl() {
  try {
    const res = await rest('/functions/v1/web-handoff', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ intent: 'upgrade' }),
    });
    const d = res.ok ? await res.json() : null;
    if (typeof d?.url === 'string' && d.url.startsWith(`${ACCOUNT_PAGE}#`)) return d.url;
  } catch { /* offline or signed out: the plain page still works */ }
  return ACCOUNT_PAGE;
}

export async function signOut() {
  const s = await load();
  const tok = s ? await accessToken().catch(() => s.access_token) : null;
  authEpoch += 1;
  refreshing = null;
  if (tok) await auth('/logout?scope=local', {}, tok).catch(() => {});
  await save(null);
}
