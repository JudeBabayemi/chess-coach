// Online backup and sync between devices, on Supabase. Games are stored in pieces covering eight days each, so
// a change only sends a small part. Changes from two devices are merged item by item, never overwritten.
const sorted = (x) => (Array.isArray(x) ? x.map(sorted) : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).sort().filter((k) => x[k] !== undefined).map((k) => [k, sorted(x[k])])) : x);
/** cyrb53: a short fingerprint, used only to notice changes. */
export function print(s) {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909); b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}
const SHARED = ['user', 'hours', 'depth', 'months', 'more', 'synced', 'edited', 'epoch', 'gone'];
/** The part of the app's state that travels, besides games. Look, light or dark, and time control stay per device. */
export const progressOf = ({ profile, plans, drills }) => ({ profile: Object.fromEntries(SHARED.filter((k) => profile[k] !== undefined).map((k) => [k, profile[k]])), plans, drills });
const later = (a, b, k) => ((b?.[k] || 0) > (a?.[k] || 0) ? b : a);

function mergePlan(a, b) {
  if (!a || !b || a.created !== b.created) return later(a, b, 'created') || a || b;
  const out = { ...a, ticks: structuredClone(a.ticks || {}), tickAt: { ...a.tickAt } };
  for (const [w, t] of Object.entries(b.ticks || {})) for (const [id, on] of Object.entries(t)) {
    const k = `${w}|${id}`, mine = out.ticks[w]?.[id], ta = a.tickAt?.[k] || 0, tb = b.tickAt?.[k] || 0;
    if (mine === undefined || tb > ta || (tb === ta && on)) { (out.ticks[w] ||= {})[id] = on; if (tb) out.tickAt[k] = tb; }
  }
  return out;
}
/** Gives the same answer whichever side is a. A higher epoch means "someone chose to replace progress with this". */
export function mergeProgress(a, b) {
  const pa = a.profile, pb = b.profile, ea = pa.epoch || 0, eb = pb.epoch || 0, edit = later(pa, pb, 'edited'), sync = later(pa, pb, 'synced');
  const profile = { ...pa, hours: edit.hours, depth: edit.depth, edited: edit.edited, months: { ...pa.months, ...pb.months }, more: sync.more, synced: sync.synced };
  if (ea !== eb) { const w = ea > eb ? a : b; return { profile: { ...profile, epoch: w.profile.epoch, gone: w.profile.gone }, plans: w.plans, drills: w.drills }; }
  const gone = { ...pa.gone }; for (const [k, t] of Object.entries(pb.gone || {})) gone[k] = Math.max(gone[k] || 0, t);
  profile.gone = Object.keys(gone).length ? gone : undefined;
  const plans = {}; for (const k of new Set([...Object.keys(a.plans), ...Object.keys(b.plans)])) { const p = mergePlan(a.plans[k], b.plans[k]); if (p && p.created > (gone[k] || 0)) plans[k] = p; }
  const drills = { ...a.drills }; for (const [k, d] of Object.entries(b.drills)) { const m = drills[k]; if (!m || d.last > m.last || (d.last === m.last && d.box > m.box)) drills[k] = d; }
  return { profile, plans, drills };
}

const marks = new WeakMap();
const evalMark = (g) => { if (!g.evals) return g.broken ? 'b' : ''; if (marks.get(g)?.of !== g.evals) marks.set(g, { of: g.evals, v: print(JSON.stringify(g.evals)) }); return marks.get(g).v; };
const gamesPrint = (l) => print(l.map((g) => `${g.id} ${g.endTime} ${evalMark(g)}`).sort().join('\n'));
export function pieceOf(g) {
  if (!g.endTime) return 'games-undated';
  const d = new Date(g.endTime);
  return `games-${d.toISOString().slice(0, 7)}-${Math.floor((d.getUTCDate() - 1) / 8)}`;
}
/** Adds what `theirs` knows to `games`, in place. Returns the games that are new or changed. */
export function mergeGames(games, theirs) {
  const have = new Map(games.map((g) => [g.id, g])), changed = [];
  for (const t of theirs) {
    const g = have.get(t.id);
    if (!g) { games.push(t); have.set(t.id, t); changed.push(t); continue; }
    let hit = false;
    if ((t.endTime || 0) < (g.endTime || 0)) { g.endTime = t.endTime; hit = true; }
    if (t.evals && (!g.evals || evalMark(t) > evalMark(g))) { g.evals = t.evals; g.report = t.report; delete g.broken; hit = true; } else if (t.broken && !g.evals && !g.broken) { g.broken = true; hit = true; }
    if (hit) changed.push(g);
  }
  return changed;
}

const through = async (data, s) => new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(s)).arrayBuffer());
export async function pack(x) { const b = await through(JSON.stringify(x), new CompressionStream('gzip')); let s = ''; for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode(...b.subarray(i, i + 32768)); return btoa(s); }
export async function unpack(s) { return JSON.parse(new TextDecoder().decode(await through(Uint8Array.from(atob(s), (c) => c.charCodeAt(0)), new DecompressionStream('gzip')))); }

const fail = (kind, message) => Object.assign(new Error(message), { kind });

export class Cloud {
  /**
   * kv: { get, set } kept on this device. read(): the app's { profile, games, plans, drills }.
   * apply({ games, progress }): store what came from another device. onChange(): the status changed.
   */
  constructor({ url, key, kv, read, apply, onChange = () => {} }) { Object.assign(this, { url: url.replace(/\/+$/, ''), key, kv, read, apply, onChange, session: null, docs: {}, last: 0, error: null, busy: false }); }
  async open() { this.session = (await this.kv.get('cloudSession')) || null; this.docs = (await this.kv.get('cloudDocs')) || {}; this.last = (await this.kv.get('cloudLast')) || 0; return !!this.session; }
  async call(path, { method = 'GET', body, auth = true, prefer } = {}) {
    let r;
    try {
      r = await fetch(this.url + path, { method, headers: { apikey: this.key, ...(auth && { Authorization: `Bearer ${this.session.access_token}` }), ...(body && { 'Content-Type': 'application/json' }), ...(prefer && { Prefer: prefer }) }, body: body && JSON.stringify(body) });
    } catch { throw fail('offline', 'The online backup cannot be reached. It will try again by itself.'); }
    const text = await r.text(); let d = null; try { d = text && JSON.parse(text); } catch { /* not JSON */ }
    if (!r.ok) throw Object.assign(fail(r.status === 401 ? 'expired' : 'server', `The online backup returned an error (${r.status}). It will try again by itself.`), { status: r.status, code: d?.code });
    return d;
  }
  async keep(s) { this.session = s && { access_token: s.access_token, refresh_token: s.refresh_token, expires: Date.now() + s.expires_in * 1000, email: s.user?.email || this.session?.email }; await this.kv.set('cloudSession', this.session); }
  async signIn(email, password) {
    let s;
    try { s = await this.call('/auth/v1/token?grant_type=password', { method: 'POST', body: { email, password }, auth: false }); } catch (e) { throw e.status >= 400 && e.status < 429 ? fail('login', 'That email and password do not match.') : e.kind === 'offline' ? fail('offline', 'The online backup cannot be reached. Check your connection and try again.') : e; }
    this.docs = {}; this.error = null; await this.kv.set('cloudDocs', {}); await this.keep(s);
  }
  async signOut() {
    clearTimeout(this.timer); this.timer = null;
    try { if (this.session) await this.call('/auth/v1/logout?scope=local', { method: 'POST' }); } catch { /* the sign-in is dropped here either way */ }
    this.session = null; this.docs = {}; this.error = null; this.last = 0;
    for (const k of ['cloudSession', 'cloudDocs', 'cloudLast']) await this.kv.set(k, null);
    this.onChange();
  }
  /** After local data was replaced or cleared: compare everything again. */
  async forget() { this.docs = {}; await this.kv.set('cloudDocs', {}); await this.kv.set('cloudSession', this.session); await this.kv.set('cloudLast', this.last); }
  async fresh(force) {
    const stored = await this.kv.get('cloudSession'); // another tab may have renewed it, or signed out
    if (!stored) { this.session = null; throw fail('signin', 'Sign in again to continue your online backup.'); }
    this.session = stored;
    if (!force && stored.expires - Date.now() > 6e4) return;
    try { await this.keep(await this.call('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: stored.refresh_token }, auth: false })); } catch (e) {
      if (e.status >= 400 && e.status < 429) { this.session = null; await this.kv.set('cloudSession', null); throw fail('signin', 'Sign in again to continue your online backup.'); }
      throw e;
    }
  }
  /** Something changed here: back it up soon. Repeated calls do not push it further away. */
  touch(delay = 4000) {
    if (!this.session) return;
    const due = Date.now() + delay;
    if (this.timer && this.due <= due) return;
    clearTimeout(this.timer); this.due = due; this.timer = setTimeout(() => this.sync(), delay);
  }
  /** Never throws. The outcome is in `error` and `last`. */
  sync() {
    if (!this.session) return Promise.resolve();
    if (this.running) { this.again = true; return this.running; }
    clearTimeout(this.timer); this.timer = null; this.busy = true; this.onChange();
    const job = async () => {
      try {
        await this.fresh();
        for (let i = 0; ; i++) {
          try { await this.round(); break; } catch (e) {
            if (e.kind === 'expired' && i < 1) await this.fresh(true); else if (e.kind !== 'conflict' || i > 4) throw e.kind === 'expired' ? fail('server', 'The online backup refused the sign-in. It will try again by itself.') : e;
          }
        }
        this.last = Date.now(); this.error = null; await this.kv.set('cloudLast', this.last);
      } catch (e) {
        this.error = e.kind ? e : fail('bug', `The online backup stopped: ${e.message}`);
        if (['offline', 'server'].includes(this.error.kind)) this.touch(3e5);
      }
    };
    const lock = globalThis.navigator?.locks;
    this.running = (lock ? lock.request('chess-coach-cloud', job) : job()).finally(() => { this.running = null; this.busy = false; this.onChange(); if (this.again) { this.again = false; this.touch(1000); } });
    return this.running;
  }
  async round() {
    const list = await this.call('/rest/v1/backups?select=name,rev'), revs = new Map(list.map((d) => [d.name, d.rev]));
    const load = async (name) => { const [d] = await this.call(`/rest/v1/backups?select=rev,body&name=eq.${name}`); return { rev: d.rev, data: await unpack(d.body) }; };
    const stale = (name) => revs.has(name) && this.docs[name]?.rev !== revs.get(name);
    // Pull. Progress is read first, to make sure this is the same player, and stored last.
    const theirs = stale('progress') ? await load('progress') : null, me = this.read().profile;
    if (theirs && me && theirs.data.profile.user.toLowerCase() !== me.user.toLowerCase()) throw Object.assign(fail('other', `Your online backup is for ${theirs.data.profile.user}, but this device has games for ${me.user}.`), { user: theirs.data.profile.user });
    for (const name of revs.keys()) if (name !== 'progress' && stale(name)) {
      const d = await load(name);
      await this.apply({ games: d.data }); this.docs[name] = { rev: d.rev, sum: gamesPrint(d.data) };
    }
    if (theirs) {
      const s = this.read();
      await this.apply({ progress: s.profile ? mergeProgress(progressOf(s), theirs.data) : theirs.data });
      this.docs.progress = { rev: theirs.rev, sum: print(JSON.stringify(sorted(theirs.data))) };
    }
    await this.kv.set('cloudDocs', this.docs);
    // Push what differs from the online copy.
    const s = this.read(); if (!s.profile) return;
    const parts = new Map(Object.keys(this.docs).filter((n) => n !== 'progress').map((n) => [n, []]));
    for (const g of s.games) { const n = pieceOf(g); if (!parts.has(n)) parts.set(n, []); parts.get(n).push(g); }
    for (const [name, l] of parts) await this.push(name, l, gamesPrint(l));
    const p = sorted(progressOf(s)); await this.push('progress', p, print(JSON.stringify(p)));
  }
  async push(name, data, sum) {
    const known = this.docs[name]; if (known?.sum === sum) return;
    const body = await pack(data); let rows;
    try {
      rows = known ? await this.call(`/rest/v1/backups?name=eq.${name}&rev=eq.${known.rev}&select=rev`, { method: 'PATCH', body: { body }, prefer: 'return=representation' })
        : await this.call('/rest/v1/backups?select=rev', { method: 'POST', body: { name, body }, prefer: 'return=representation' });
    } catch (e) { if (e.code === '23505') rows = []; else throw e; }
    if (!rows.length) throw fail('conflict', 'Another device saved at the same moment.');
    this.docs[name] = { rev: rows[0].rev, sum }; await this.kv.set('cloudDocs', this.docs);
  }
  async history() { await this.fresh(); return this.call('/rest/v1/backup_history?select=id,saved_at&order=saved_at.desc'); }
  async older(id) { await this.fresh(); const [d] = await this.call(`/rest/v1/backup_history?select=body&id=eq.${Number(id)}`); return unpack(d.body); }
}
