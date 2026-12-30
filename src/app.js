import { Chess } from 'chess.js';
import { Chessground } from '@lichess-org/chessground';
import * as db from './db.js';
import { importGames, monthLinks } from './chesscom.js';
import { fromPgnFile, replay } from './games.js';
import { judgeGame, winChance, moveAccuracy } from './judge.js';
import { Branch } from './branch.js';
import { Cloud, mergeGames } from './cloud.js';
import { CLOUD_URL, CLOUD_KEY } from './cloud-config.js';
import { analyseAll, sharedEngine, spawnEngine } from './pool.js';
import { AREAS, clockUse, LIVE, inClass, nextToAnalyse, MIN_GAMES, weaknesses, openings, summary, buildPlan, planProgress, puzzles, schedule, isDue } from './insights.js';
import { lineChart, bindChart } from './charts.js';
import { ICON, SHADES, pie, bubbles, paired, clockCurve, change, lossParts } from './green.js';
import { rings, donut, gauge, dots, pills, sticks, spark, bindTips } from './cards.js';

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const pct = (x) => `${Math.round(x)}%`;
const day = (t) => (t ? new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : 'Unknown date');
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const one = (x) => (x < 0.095 && x > 0 ? x.toFixed(2) : x.toFixed(1));
const DEPTH = { quick: 40000, standard: 80000, deep: 400000 };
const CLASSES = ['live', 'rapid', 'blitz', 'bullet', 'daily'];

const className = (c) => (c === 'live' ? 'All live' : c[0].toUpperCase() + c.slice(1));
const S = { profile: null, games: [], plans: {}, drills: {}, job: null, note: null, busy: null, limit: 40 };
const cloud = CLOUD_URL ? new Cloud({ url: CLOUD_URL, key: CLOUD_KEY, kv: db, read: () => S, apply: received, onChange: () => cloudCard() }) : null;
const save = async (k) => { await db.set(k, S[k]); cloud?.touch(); };
/** Something another device saved. */
async function received({ games, progress }) {
  if (games) { const c = mergeGames(S.games, games); if (c.length) await db.putGames(c); S.arrived ||= c.length > 0; }
  if (progress) {
    S.profile = { timeClass: 'live', ...S.profile, ...progress.profile }; S.plans = progress.plans; S.drills = progress.drills;
    if (!S.profile.gone) delete S.profile.gone;
    for (const k of ['profile', 'plans', 'drills']) await db.set(k, S[k]);
    S.arrived = true;
  }
}
const current = () => S.games.filter((g) => inClass(g, S.profile.timeClass));
const ordered = (l) => [...l].sort((a, b) => b.endTime - a.endTime);
const route = () => { const [name, ...rest] = location.hash.slice(1).split('/'); return { name: name || 'overview', arg: decodeURIComponent(rest.join('/')) }; };
const go = (h) => { location.hash = h; };

const sanLine = (fen, line, n = 6) => {
  const c = new Chess(fen), out = [];
  for (const u of line.slice(0, n)) {
    const f = c.fen().split(' ');
    try { const m = c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); out.push((f[1] === 'w' ? `${f[5]}. ` : out.length ? '' : `${f[5]}... `) + m.san); } catch { break; }
  }
  return out.join(' ');
};
const GLYPH = { blunder: '??', mistake: '?', inaccuracy: '?!' };

/* ---------- actions ---------- */
async function addGames(list) {
  const have = new Set(S.games.map((g) => g.id));
  const fresh = list.filter((g) => !have.has(g.id) && have.add(g.id));
  if (fresh.length) { await db.putGames(fresh); S.games.push(...fresh); cloud?.touch(); }
  return fresh.length;
}
async function sync(older = false) {
  if (S.busy) return;
  S.busy = 'Fetching your games from chess.com…'; S.note = null; render();
  try {
    const p = S.profile;
    const r = await importGames(p.user, { months: p.months, older,
      onProgress: (n) => { S.busy = `Fetching your games from chess.com… ${n} so far`; bar(); } });
    const n = await addGames(r.games);
    Object.assign(p, { months: r.months, more: r.more, synced: Date.now() });
    if (!current().length && S.games.length) p.timeClass = CLASSES.find((c) => S.games.some((g) => inClass(g, c)));
    await save('profile');
    S.note = n ? `Added ${plural(n, 'game')}.` : 'You are up to date. No new games.';
    if (r.partial) S.note += ' Chess.com stopped answering partway, so use Import older games on the Games page later for the rest.';
    S.busy = null; render();
    if (n) analyse();
  } catch (e) { S.busy = null; S.note = e.message; S.bad = true; S.blocked = !!e.blocked; render(); }
}
async function analyse(extra = 50) {
  if (S.job) return;
  const todo = nextToAnalyse(current(), S.profile.timeClass, extra);
  if (!todo.length) return;
  const ctl = new AbortController();
  S.job = { done: 0, total: todo.length, start: Date.now(), ctl }; bar();
  try {
    await analyseAll(todo, {
      nodes: DEPTH[S.profile.depth] || DEPTH.standard, signal: ctl.signal,
      onGame: async (g, evals) => {
        if (evals) { g.evals = evals; g.report = judgeGame(g, evals); } else g.broken = true;
        await db.putGames([g]); cloud?.touch(45000);
        S.job.done++; bar();
        const v = route().name;
        if (['overview', 'plan'].includes(v) && (S.job.done % 5 === 0 || S.job.done === MIN_GAMES)) render();
      },
    });
  } catch (e) { S.note = `Analysis stopped: ${e.message}`; S.bad = true; }
  S.job = null; cloud?.touch(1000);
  if (['practice', 'game', 'play'].includes(route().name)) bar(); else render();
}
async function start(form) {
  const f = new FormData(form);
  S.profile = { user: f.get('user').trim().replace(/^.*chess\.com\/member\//, '').replace(/[@/\s]/g, ''), timeClass: f.get('timeClass'), hours: Number(f.get('hours')) || 3, depth: 'standard', months: {} };
  await save('profile'); navigator.storage?.persist?.();
  const files = [...form.pgn.files];
  S.user = S.profile.user;
  if (files.length) await loadPgn(files); else await sync();
  if (!S.games.length) { S.profile = null; await save('profile'); render(); }
}
async function loadPgn(files) {
  const found = [];
  for (const f of files) found.push(...fromPgnFile(S.profile.user, await f.text()));
  const n = await addGames(found);
  if (!found.length) { S.note = `No finished standard games in there were played by "${S.profile.user}".`; S.bad = true; } else { S.note = `Added ${plural(n, 'game')} from file.`; }
  if (found.length && !current().length) S.profile.timeClass = found[0].timeClass;
  await save('profile'); render(); if (n) analyse();
}
function download(name, text) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' })); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/* ---------- pieces of page ---------- */
function bar() {
  const el = $('#status'); if (!el) return;
  let h = '';
  if (S.busy) h = `<p class="status">${esc(S.busy)}</p>`;
  else if (S.job) {
    const { done, total, start } = S.job;
    const left = done >= 3 ? ((Date.now() - start) / done) * (total - done) / 6e4 : null;
    h = `<div class="status"><span>Analysing game ${Math.min(done + 1, total)} of ${total}${left === null ? '' : left < 1 ? ', under a minute left' : `, about ${Math.round(left)} min left`}</span><progress max="${total}" value="${done}">${done}</progress><button data-act="stop">Pause</button></div>`;
  } else if (S.note) h = `<p class="status ${S.bad ? 'bad' : ''}" >${esc(S.note)} <button data-act="dismiss">Dismiss</button></p>`;
  el.innerHTML = h;
}
const look = () => S.profile?.look || 'green';
const deviceDark = matchMedia('(prefers-color-scheme: dark)');
/** Colour cards is always dark. A copy is kept outside the database so the next visit starts in the right colours. */
function paint() {
  const theme = S.profile?.theme || 'device', el = document.documentElement;
  el.dataset.look = look();
  el.dataset.mode = look() !== 'green' || theme === 'dark' || (theme === 'device' && deviceDark.matches) ? 'dark' : 'light';
  try { localStorage.setItem('chess-coach-look', `${look()} ${theme}`); } catch { /* storage is off */ }
}
deviceDark.addEventListener('change', paint);
const shell = (body, on) => {
  const p = S.profile;
  const picker = `<select aria-label="Time control" data-change="timeClass">${CLASSES.map((c) => `<option value="${c}" ${c === p.timeClass ? 'selected' : ''}>${className(c)} (${S.games.filter((g) => inClass(g, c)).length})</option>`).join('')}</select>`;
  if (look() === 'green') return greenShell(body, on, picker);
  return `<header><a class="brand" href="#overview">Chess Coach</a>
    <nav>${[['overview', 'Overview'], ['plan', 'Plan'], ['practice', 'Practice'], ['games', 'Games'], ['settings', 'Settings']].map(([k, n]) => `<a href="#${k}" ${on === k ? 'aria-current="page"' : ''}>${n}</a>`).join('')}</nav>
    <div class="tools">${picker}
    <button data-act="sync" ${S.busy ? 'disabled' : ''}>Sync games</button></div></header>
    <div id="status" role="status"></div><main tabindex="-1">${body}</main>`;
};
const links = (user) => `<p>Download from chess.com, then add the files here: ${monthLinks(user).map((m) => `<a href="${esc(m.url)}" target="_blank" rel="noopener">${m.date.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</a>`).join(', ')}.</p>`;
const welcome = () => `<main class="welcome"><div id="status" role="status"></div><div class="bento"><section class="card lime w6 lead-card"><h2>Chess Coach</h2><h1 class="mega">Find the leak. Fix it.</h1><p class="say">See what costs you the most points in your chess.com games, and get a weekly plan to work on it.</p></section>
  <section class="card dark w6"><form data-form="start">
    <label>Chess.com username<input name="user" required value="${esc(S.user || '')}" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <div class="row"><label>Main time control<select name="timeClass">${CLASSES.map((c) => `<option value="${c}">${className(c)}</option>`).join('')}</select></label>
    <label>Hours a week to practise<input name="hours" type="number" min="1" max="40" step="0.5" value="3"></label></div>
    <button class="primary" ${S.busy ? 'disabled' : ''}>Get my games</button>
    <details ${S.blocked ? 'open' : ''}><summary>Use a game file instead</summary>${S.user ? links(S.user) : ''}<label>PGN files of games you played under that username<input type="file" name="pgn" accept=".pgn,text/plain" multiple></label></details>
    <details><summary>Restore a backup file</summary><label>Chess Coach backup file<input type="file" accept=".json,application/json" data-change="restore"></label></details>
  </form>${cloud && !cloud.session ? `<details class="signbox"><summary>Sign in to your online backup</summary>${signInForm()}</details>` : ''}</section></div>
  <p class="fine foot-row">Analysis runs on this device, and your data stays in this browser${cloud ? ' unless you sign in to online backup. The app contacts chess.com to download your public games' : '. The app only contacts chess.com, to download your public games'}.</p></main>`;

/* ---------- online backup ---------- */
const when = (t) => { const d = new Date(t), today = new Date().toDateString() === d.toDateString(); return `${today ? 'today' : day(t)} at ${d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`; };
const signInForm = () => `<form data-form="cloud" class="signin"><label>Email<input name="email" type="email" required autocomplete="username"></label><label>Password<input name="password" type="password" required autocomplete="current-password"></label><button class="ink">Sign in</button></form><p class="fine" data-cloud-error role="alert"></p>`;
function cloudBody() {
  const c = cloud, other = c.error?.kind === 'other';
  if (!c.session) return `${c.error ? `<p><strong>${esc(c.error.message)}</strong></p>` : ''}<p>Sign in to save your games, plan and practice online, and pick up where you left off on another device.</p>${signInForm()}`;
  return `<p><strong>${c.busy ? 'Backing up…' : c.error ? esc(c.error.message) : `Backed up ${when(c.last)}`}</strong></p><p class="cap">${c.error && c.last ? `Last backed up ${when(c.last)}. ` : ''}Signed in as ${esc(c.session.email)}. Changes are saved by themselves.</p>
    <div class="row">${other ? `<button class="ink" data-act="cloudtheirs">Use the online copy here</button>` : `<button class="ink" data-act="cloudnow" ${c.busy ? 'disabled' : ''}>Back up now</button><button data-act="cloudold">Older copies</button>`}<button data-act="cloudout">Sign out</button></div><div id="older" class="row"></div>`;
}
function cloudCard() {
  const el = $('#cloud'), typing = /INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName);
  if (S.arrived && !cloud.busy) { S.arrived = false; if (!typing && !['practice', 'game', 'play'].includes(route().name)) { render(); return; } }
  if (el && !el.contains(document.activeElement?.closest?.('input'))) el.innerHTML = cloudBody();
  if (cloud.error && ['signin', 'other'].includes(cloud.error.kind) && !el && !cloud.busy) { S.note = `${cloud.error.message} Open Settings.`; S.bad = true; bar(); }
}
async function cloudSignIn(form) {
  const b = form.querySelector('button'), out = form.parentElement.querySelector('[data-cloud-error]'); b.disabled = true; out.textContent = 'Signing in…';
  try {
    await cloud.signIn(form.email.value.trim(), form.password.value);
    out.textContent = 'Getting your backup…'; document.activeElement?.blur(); await cloud.sync();
    S.note = cloud.error ? cloud.error.message : S.profile ? null : 'Signed in. Nothing is backed up yet, so start with your username.'; S.bad = !!cloud.error; S.arrived = false; render();
  } catch (e) { b.disabled = false; out.textContent = e.message; }
}
async function useCloudCopy() {
  if (!confirm('Replace everything on this device with your online copy?')) return;
  S.job?.ctl.abort(); await db.clear(); Object.assign(S, { profile: null, games: [], plans: {}, drills: {} }); await cloud.forget(); await cloud.sync(); render();
}
async function olderCopies() {
  const el = $('#older'); el.textContent = 'Looking…';
  try {
    const l = await cloud.history();
    el.innerHTML = l.length ? `<p class="cap" style="flex-basis:100%">Go back to an earlier plan and practice record. Your games are not affected.</p>${l.map((h) => `<button data-older="${h.id}">${when(h.saved_at)}</button>`).join('')}` : '<p class="cap">None yet. One is kept for each day you make changes, up to ten.</p>';
  } catch (e) { el.textContent = e.message; }
}
async function goBackTo(id, label) {
  if (!confirm(`Replace your plan and practice record with the copy from ${label}?`)) return;
  try {
    const d = await cloud.older(id);
    S.plans = d.plans; S.drills = d.drills; S.profile.epoch = Date.now(); delete S.profile.gone;
    for (const k of ['profile', 'plans', 'drills']) await save(k);
    S.note = `Went back to the copy from ${label}.`; S.bad = false; render(); cloud.sync();
  } catch (e) { $('#older').textContent = e.message; }
}

function needMore(what) {
  const g = current(), a = g.filter((x) => x.report).length;
  if (!g.length) return `<section class="card dark empty"><h1>No ${S.profile.timeClass} games yet</h1><p>Pick another time control at the top, or play some games and sync.</p></section>`;
  return `<section class="card dark empty"><h1>${what} needs ${MIN_GAMES} analysed games</h1><p>${a} of your ${S.profile.timeClass} games ${a === 1 ? 'is' : 'are'} analysed so far. Fewer than ${MIN_GAMES} would mostly show luck.</p>${S.job || S.busy ? '' : g.length > a ? '<button class="primary" data-act="analyse">Analyse my games</button>' : '<p>Play a few more, then sync.</p>'}</section>`;
}

const card = (cls, title, sub, body, side = '') => `<section class="card ${cls}"><div class="top"><div><h2>${title}</h2>${sub ? `<p class="cap">${sub}</p>` : ''}</div>${side}</div>${body}</section>`;
const cap1 = (s) => s[0].toUpperCase() + s.slice(1);

const leakMore = (w) => `<div class="more"><p>${AREAS[w.key].what} Counted ${plural(w.count, 'time')}${w.flagged ? `, plus ${w.flagged} lost on time` : ''}, in ${plural(w.games, 'game')}.</p><ul>${w.examples.map((e) => { const g = S.games.find((x) => x.id === e.id); return `<li><a href="#game/${encodeURIComponent(e.id)}|${e.ply}">Move ${Math.floor(e.ply / 2) + 1} against ${esc(g.opp)}</a>, ${day(g.endTime)}</li>`; }).join('')}</ul></div>`;
const openingTable = (ops) => `<div class="scroll"><table class="ops"><thead><tr><th>Opening</th><th class="n">Games</th><th>Score</th><th class="n">Against expected</th></tr></thead><tbody>${ops.map((o) => { const d = Math.round(o.score * 100) - Math.round(o.expected * 100); return `<tr><td>${esc(o.family)} <span class="muted">${cap1(o.color)}</span></td><td class="n">${o.n}</td><td><div class="score"><span class="strack"><span style="width:${o.score * 100}%"></span><i style="left:${o.expected * 100}%"></i></span><b>${pct(o.score * 100)}</b></div></td><td class="n"><span class="pill ${d > 2 ? 'up' : d < -2 ? 'down' : ''}">${d > 0 ? '+' : d < 0 ? '−' : ''}${Math.abs(d)}</span></td></tr>`; }).join('')}</tbody></table></div>`;
const PAGES = { overview: 'Overview', plan: 'Plan', practice: 'Practice', games: 'Games', settings: 'Settings' };
const KNIGHT = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 21h11v-2.200c0-5.300-1-10.800-6.500-12.800L11 3 8.800 5.800C6.500 7.500 5 10 4 13l1.800 1.900 2.700-.9 2.700-1.500c-.3 2.700-3.700 3.700-4.200 6.500z"/></svg>';
function greenShell(body, on, picker) {
  const p = S.profile, a = (k) => `<a href="#${k}" ${on === k ? 'aria-current="page"' : ''}>${ICON[k]}${PAGES[k]}</a>`;
  const todo = puzzles(current()).filter((x) => isDue(S.drills[x.id])).length;
  return `<div class="app"><aside><a class="brand" href="#overview"><span class="logo">${KNIGHT}</span>Chess Coach</a>
    <nav aria-label="Pages"><h2>MENU</h2>${['overview', 'plan', 'practice', 'games'].map(a).join('')}<h2>TOOLS</h2>${a('settings')}</nav>
    ${todo ? `<div class="promo"><b>${todo} to solve</b><p>Positions from your own mistakes</p><a href="#practice">Start practice</a></div>` : ''}</aside>
    <div><div class="bar"><div><h1>${PAGES[on] || 'Overview'}</h1><p class="date">${new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</p></div>
    <div class="tools">${picker}<button data-act="sync" ${S.busy ? 'disabled' : ''}>Sync games</button><div class="who"><span>${ICON.user}</span><span><b>${esc(p.user)}</b>chess.com</span></div></div></div>
    <div id="status" role="status"></div><main tabindex="-1">${body}</main></div></div>`;
}
const stat = (cls, icon, label, value, note, pill = '') => `<section class="card stat w6 g-stat ${cls}"><div class="head"><span class="chipico">${ICON[icon]}</span>${pill}</div><h2 class="lab">${label}</h2><div class="figure"><b>${value}</b><span>${note}</span></div></section>`;
function greenOverview() {
  const games = current(), s = summary(games), tc = S.profile.timeClass;
  if (s.analysed < MIN_GAMES) return needMore('Your overview');
  const live = tc === 'live', classes = live ? LIVE.filter((c) => games.some((g) => g.timeClass === c)) : [tc];
  const ws = weaknesses(games).filter((w) => w.costPerGame > 0.05), top = ws[0], max = top?.costPerGame || 1;
  const share = (l) => { const x = l.filter((g) => g.result === 'loss'); return { n: x.length, v: x.length ? (x.filter((g) => g.how === 'timeout').length / x.length) * 100 : 0 }; };
  const pts = (l) => ({ n: l.length, v: l.length ? (l.reduce((a, g) => a + (g.result === 'win' ? 1 : g.result === 'draw' ? 0.5 : 0), 0) / l.length) * 100 : 0 });
  const dT = change(games, share), dS = change(games, pts), all = share(games);
  const pill = (d, upGood) => { if (!d) return ''; const x = Math.round(d.now) - Math.round(d.was); return `<span class="pill ${!x || !d.clear ? '' : (x > 0) === upGood ? 'up' : 'down'}">${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x)} pts</span>`; };
  const period = (d, t) => (d ? `${t}, last 30 days vs the 30 before` : `${t}, all imported games`);
  const parts = lossParts(games), lost = parts.reduce((a, p) => a + p.v, 0), curve = clockCurve(games);
  const ops = openings(games).filter((o) => o.n >= 3 && o.family !== 'Unknown opening').slice(0, 7), pending = games.filter((g) => !g.report && !g.broken).length;
  const done = ordered(games.filter((g) => g.report));
  const acc = live ? classes.map((c) => { const x = summary(games.filter((g) => g.timeClass === c)); return { name: className(c), v: x.accuracy, b: x.blunders }; }).filter((x) => x.v !== null)
    : ['opening', 'middlegame', 'endgame'].map((ph) => ({ name: cap1(ph), v: phaseAccuracy(done, ph) })).filter((x) => x.v !== null);
  return `<div class="bento">
  <div class="w8 g-main"><div class="bento">
    ${stat('lime', 'leak', 'Biggest leak', top ? AREAS[top.key].name : 'None yet', top ? `Seen in ${top.games} of ${s.analysed} analysed games` : '', '<a class="button" href="#plan">See my plan</a>')}
    ${tc === 'daily' ? stat('', 'clock', 'Blunders', one(s.blunders), 'Average per game') : stat('', 'clock', 'Lost on time', pct(dT ? dT.now : all.v), period(dT, 'Share of losses'), pill(dT, false))}
    ${stat('', 'score', 'Score', pct(dS ? dS.now : pts(games).v), period(dS, 'Points won'), pill(dS, true))}
    ${stat('', 'cup', 'Winning positions won', s.winning ? pct((s.converted / s.winning) * 100) : '–', 'Analysed games where you were clearly winning', s.winning ? `<span class="pill">${s.converted} of ${s.winning}</span>` : '')}
    ${curve.length ? card('white w12', 'Your clock against theirs', 'Typical share of starting time left after each move', `<p class="key2"><span><i></i>You</span><span><i class="b"></i>Opponents</span></p>${paired(curve.map((c) => ({ name: `Move ${c.move}`, a: c.mine, b: c.theirs, tipA: `Move ${c.move}: you have ${pct(c.mine)} left`, tipB: `Move ${c.move}: opponents have ${pct(c.theirs)} left` })))}`) : ''}
  </div></div>
  <div class="w4 g-side stack">
    ${lost ? card('white tint', 'How you lose', `${lost} losses in all imported games`, `${pie(parts)}<ul class="rows">${parts.map((p, i) => `<li><i style="background:${SHADES[i]}"></i>${p.name}<b>${p.v}</b><span class="pill">${pct((p.v / lost) * 100)}</span></li>`).join('')}</ul>`) : ''}
    ${card('white grow', 'Rating', 'Across imported games', `<div class="ratings">${classes.map((c) => { const r = games.filter((g) => g.timeClass === c && g.myRating).sort((a, b) => a.endTime - b.endTime).map((g) => g.myRating); if (!r.length) return ''; const d = r.at(-1) - r[0]; return `<div><p><span>${className(c)}</span><b>${r.at(-1)}</b><span class="pill ${d > 0 ? 'up' : d < 0 ? 'down' : ''}">${d > 0 ? '+' : d < 0 ? '−' : ''}${Math.abs(d)}</span></p>${spark(r, `${className(c)}: from ${r[0]} to ${r.at(-1)}, best ${Math.max(...r)}`, 44)}</div>`; }).join('')}</div>`)}
  </div>
  ${card('white w8 g-main', 'Where you lose points', 'Winning chances lost per game. Select a row for examples. One move can count in more than one row.', ws.length ? `<div class="leakrow">${bubbles(ws.slice(0, 4).map((w) => ({ name: AREAS[w.key].name, v: w.costPerGame, text: one(w.costPerGame) })))}<div class="gl">${ws.map((w, i) => `<details><summary><i style="background:${SHADES[i] || 'var(--rest)'}"></i><span>${AREAS[w.key].name}</span><b>${one(w.costPerGame)}</b><span class="gt"><em style="width:${(w.costPerGame / max) * 100}%"></em></span></summary>${leakMore(w)}</details>`).join('')}</div></div>` : '<p>Nothing stands out yet.</p>')}
  ${card('white w4 g-side', 'Accuracy', `${live ? 'By time control' : 'By phase'}, from ${s.analysed} analysed games`, `<p class="mega">${s.accuracy.toFixed(1)}%</p><p class="cap">${one(s.blunders)} blunders per game</p><div class="gl accs">${acc.map((x) => `<div class="accrow"><span>${x.name}</span><b>${x.v.toFixed(1)}%</b><span class="gt"><em style="width:${x.v}%"></em></span>${x.b !== undefined ? `<small>${one(x.b)} blunders per game</small>` : ''}</div>`).join('')}</div><p class="cap foot">The app's own score, so it differs from chess.com's.</p>`)}
  ${card('white w12', 'Openings', 'Your score against what your ratings predict<span class="wide"> (the upright line)</span>', ops.length ? openingTable(ops) : '<p>No opening has come up three times yet.</p>')}
  </div><p class="fine foot-row">${s.analysed} of ${games.length} games analysed.${s.analysed < 30 ? ' Treat this as an early read; it gets more reliable from about 30 games.' : ''} ${pending && !S.job ? '<button data-act="analyse">Analyse 50 more</button>' : ''}</p>`;
}

function overview() {
  if (look() === 'green') return greenOverview();
  const games = current(), s = summary(games), tc = S.profile.timeClass;
  if (s.analysed < MIN_GAMES) return needMore('Your overview');
  const live = tc === 'live', done = ordered(games.filter((g) => g.report));
  const ws = weaknesses(games).filter((w) => w.costPerGame > 0.05), top = ws[0], max = top?.costPerGame || 1;
  const classes = live ? LIVE.filter((c) => games.some((g) => g.timeClass === c)) : [tc];
  const clocks = classes.filter((c) => c !== 'daily').map((c) => [c, clockUse(games.filter((g) => g.timeClass === c))]).filter(([, u]) => u.n >= MIN_GAMES);
  const lost = clocks.reduce((a, [, u]) => a + u.losses, 0), flagged = clocks.reduce((a, [, u]) => a + u.onTime, 0);
  const sets = live ? classes.map((c) => ({ name: className(c), v: summary(games.filter((g) => g.timeClass === c)).accuracy })).filter((x) => x.v !== null)
    : ['opening', 'middlegame', 'endgame'].map((ph) => ({ name: cap1(ph), v: phaseAccuracy(done, ph) })).filter((x) => x.v !== null);
  const byDay = {};
  for (const g of games) { const k = new Date(g.endTime).toLocaleDateString('en-CA'); const d = (byDay[k] ||= { t: g.endTime, n: 0, p: 0 }); d.n++; d.p += g.result === 'win' ? 1 : g.result === 'draw' ? 0.5 : 0; }
  const days = Object.values(byDay).sort((a, b) => a.t - b.t).slice(-15), dn = days.reduce((a, d) => a + d.n, 0), dp = days.reduce((a, d) => a + d.p, 0);
  const ops = openings(games).filter((o) => o.n >= 3 && o.family !== 'Unknown opening').slice(0, 8);
  const todo = puzzles(games).filter((p) => isDue(S.drills[p.id])).length;
  const recent = done.slice(0, 30).reverse();
  const pending = games.filter((g) => !g.report && !g.broken).length;
  return `<h1 class="sr">Overview of your ${tc} games</h1><div class="bento">
  ${card('lime w6 lead-card', 'Biggest leak', `In your ${tc} games`, `<div class="push"><p class="mega">${top ? AREAS[top.key].name : 'Nothing stands out'}</p>${top ? `<p class="say">${AREAS[top.key].what} It showed up in ${top.games} of ${s.analysed} analysed games.</p>` : ''}</div>`, '<a class="button" href="#plan">See my plan</a>')}
  ${card('orange w6 tall', 'Where you lose points', 'Winning chances lost per game. Select a row for examples.', `<div class="leaks">${ws.map((w) => `<details><summary><span class="ltrack"><span class="lfill" style="width:${Math.max(2, (w.costPerGame / max) * 100)}%"></span></span><span class="lname">${AREAS[w.key].name}</span><b>${one(w.costPerGame)}</b></summary>
      ${leakMore(w)}</details>`).join('')}</div><p class="cap foot">One move can count in more than one row.</p>`)}
  ${lost ? card('blue w3', 'Lost on time', 'Share of your losses', `${donut((flagged / lost) * 100, `${flagged} of ${lost} losses were on time`)}<p class="under">${flagged} of ${lost} losses</p>`) : ''}
  ${card(`yellow ${lost ? 'w3' : 'w6'}`, 'Wins finished', 'Clearly winning games you won', s.winning ? `<div class="push">${gauge((s.converted / s.winning) * 100, `You won ${s.converted} of ${s.winning} clearly winning games`)}</div><p class="under">${s.converted} of ${s.winning} games</p>` : '<p class="push">No clearly winning positions yet.</p>')}
  ${sets.length ? card('forest w4', 'Accuracy', live ? 'By time control' : 'By phase of the game', `${rings(sets, `${Math.round(s.accuracy)}%`)}<ul class="legend">${sets.map((x, i) => `<li><i class="s${i}"></i>${x.name}<b>${x.v.toFixed(1)}%</b></li>`).join('')}</ul>`) : ''}
  ${clocks.length ? card('purple w4', 'Clock after 20 moves', 'Typical share of time left', `${pills(clocks.map(([c, u]) => ({ name: className(c), bars: [{ v: u.mine * 100, tip: `${className(c)}: you have ${pct(u.mine * 100)} left` }, { v: u.theirs * 100, cls: 'alt', tip: `${className(c)}: opponents have ${pct(u.theirs * 100)} left` }] })))}<p class="keys"><span><i></i>You</span><span><i class="alt"></i>Opponents</span></p>`) : ''}
  ${card('dark w4', 'Rating', 'Across imported games', `<div class="ratings ${classes.length === 1 ? 'solo' : ''}">${classes.map((c) => { const r = games.filter((g) => g.timeClass === c && g.myRating).sort((a, b) => a.endTime - b.endTime).map((g) => g.myRating); if (!r.length) return ''; const d = r.at(-1) - r[0]; return `<div><p><span>${className(c)}</span><b>${r.at(-1)}</b><small>${d >= 0 ? '↑' : '↓'} ${Math.abs(d)}</small></p>${spark(r, `${className(c)}: from ${r[0]} to ${r.at(-1)}, best ${Math.max(...r)}`, classes.length === 1 ? 150 : 56)}</div>`; }).join('')}</div>`)}
  ${card('white w5', 'Score by day', `Last ${plural(days.length, 'day')} you played. Each dot is 20%.`, dots(days.map((d) => ({ v: d.p / d.n, label: new Date(d.t).getDate(), tip: `${day(d.t)}: ${pct((d.p / d.n) * 100)} from ${plural(d.n, 'game')}` }))), `<p class="big">${pct((dp / dn) * 100)}</p>`)}
  ${card('white w3 solo-phone', 'Blunders', 'Average per game', `<p class="mega hot push">${one(s.blunders)}</p>`)}
  <a class="card dark w4 cta" href="#practice"><div class="top"><h2>Practice</h2><span class="plus" aria-hidden="true">+</span></div><p class="mega push">${todo ? `${todo} to solve` : 'All done'}</p><p class="cap">Positions from your own mistakes</p></a>
  ${card('dark w8', 'Openings', 'Your score against what your ratings predict<span class="wide"> (the white line)</span>', ops.length ? openingTable(ops) : '<p>No opening has come up three times yet.</p>')}
  ${card('white w4', 'Accuracy by game', `Last ${recent.length} analysed, oldest first`, `${sticks(recent.map((g) => ({ cls: g.result === 'win' ? '' : 'lost', v: g.report.accuracy ?? 0, tip: `${pct(g.report.accuracy ?? 0)} against ${g.opp}, ${className(g.timeClass)}, ${day(g.endTime)}` })))}<p class="keys"><span><i class="won"></i>Won</span><span><i class="lost"></i>Not won</span></p><p class="cap">This is the app's own score, so it differs from chess.com's.</p>`)}
  </div>
  <p class="fine foot-row">${s.analysed} of ${games.length} games analysed.${s.analysed < 30 ? ' Treat this as an early read; it gets more reliable from about 30 games.' : ''} ${pending && !S.job ? '<button data-act="analyse">Analyse 50 more</button>' : ''}</p>`;
}
function phaseAccuracy(games, phase) {
  let n = 0, t = 0;
  for (const g of games) for (const m of g.report.moves) if (m.mine && m.phase === phase) { n++; t += moveAccuracy(m.drop); }
  return n >= 20 ? t / n : null;
}

function plan() {
  const games = current(), tc = S.profile.timeClass, saved = S.plans[tc];
  let p = saved;
  if (!p) {
    if (games.filter((g) => g.report).length < MIN_GAMES) return needMore('Your plan');
    p = buildPlan(games, { hours: S.profile.hours, timeClass: tc });
    if (!p) return '<section class="card dark empty"><h1>No repeated weakness found</h1><p>Analyse more games to give the plan something to work with.</p><button class="primary" data-act="analyse">Analyse more games</button></section>';
  }
  const week = Math.floor((Date.now() - p.created) / 6048e5), pr = planProgress(p, games), t = p.ticks?.[week] || {};
  const total = p.tasks.reduce((a, x) => a + x.minutes, 0), did = p.tasks.filter((x) => t[x.id]).reduce((a, x) => a + x.minutes, 0);
  const hrs = (m) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}`);
  const parts = [{ name: 'Play', m: 0 }, ...p.focus.map((f) => ({ name: AREAS[f.key].name, key: f.key, m: 0 })), { name: 'Review', m: 0 }];
  for (const x of p.tasks) (x.id === 'play' ? parts[0] : x.id === 'review' ? parts.at(-1) : parts.find((q) => q.key === x.area)).m += x.minutes;
  const tones = ['orange', 'purple', 'blue'];
  return `<div class="bento">
  ${saved ? card('lime w6 lead-card', week < 4 ? 'Your plan' : 'Plan finished', `Started ${day(p.created)}, from ${p.basedOn} ${tc} games`, `<div class="push"><h1 class="mega">${week < 4 ? `Week ${week + 1} of 4` : 'Four weeks done'}</h1><p class="say">${week < 4 ? `${hrs(total)} this week, on your three biggest leaks.`.replace('three', { 1: 'one', 2: 'two', 3: 'three' }[p.focus.length]) : 'Make a new plan from your latest games.'}</p></div>`, '<button data-act="newplan">New plan</button>')
    : card('lime w6 lead-card', 'Plan ready', `From ${p.basedOn} analysed ${tc} games`, `<div class="push"><h1 class="mega">Four weeks to plug your leaks</h1><p class="say">Starting saves today's numbers, so you can see what changes.${S.job ? ' Analysis is still running; waiting gives you a better plan.' : ''}</p><div class="row end"><label>Hours a week<input type="number" min="1" max="40" step="0.5" value="${S.profile.hours}" data-change="hours"></label><button class="ink" data-act="startplan">Start this plan</button></div></div>`)}
  ${saved ? card('yellow w6', 'Done this week', 'By time', `<div class="push">${gauge((did / total) * 100, `${hrs(did)} of ${hrs(total)} done this week`)}</div><p class="under">${hrs(did)} of ${hrs(total)}</p>`)
    : card('white w6', 'Your week', 'Total practice time', `<p class="mega hot push">${hrs(total)}</p>`)}
  ${card('white w12', 'Where the time goes', 'Each week', `<div class="split">${parts.filter((q) => q.m).map((q) => `<div style="flex:${q.m} 1 0" data-tip="${esc(`${q.name}: ${hrs(q.m)}`)}"><i></i><b>${hrs(q.m)}</b><span>${q.name}</span></div>`).join('')}</div>`)}
  ${card('dark w12', 'To do this week', saved ? 'Tick each one off as you go. It resets every week.' : 'You can tick these off once you start the plan.', `<ul class="tasks">${p.tasks.map((x) => `<li>${saved ? `<input type="checkbox" id="t-${x.id}" data-tick="${x.id}" ${t[x.id] ? 'checked' : ''}>` : ''}<div><label ${saved ? `for="t-${x.id}"` : ''}>${esc(x.title)}</label><p>${esc(x.detail)}</p></div>${x.go ? `<a class="button" href="#${x.go}">${x.go.startsWith('practice') ? 'Practise' : 'Losses'}</a>` : ''}<b class="mins">${hrs(x.minutes)}</b></li>`).join('')}</ul>`)}
  ${pr.focus.map((f, i) => { const a = AREAS[f.key], now = f.now, full = Math.max(f.baseline, now ?? 0) || 1; return card(`${tones[i]} w4 focus`, a.name, `${cap1(a.unit)}, per game`, `<div class="trio">${[['Start', f.baseline], ['Now', now], ['Target', f.target]].map(([n, v]) => `<div><b>${v === null ? '–' : v.toFixed(2)}</b><div class="ptrack"><div class="pfill ${n === 'Target' ? 'alt' : ''}" style="height:${v === null ? 0 : Math.max(4, (v / full) * 100)}%"></div></div><span>${n}</span></div>`).join('')}</div><p class="verdict">${!saved ? 'Starting point' : !pr.enough ? `${pr.games} of ${MIN_GAMES} games needed to judge` : now <= f.target ? '✓ Target met' : now < f.baseline ? '↘ Improving' : '→ No change yet'}</p><p class="habit"><strong>Habit:</strong> ${a.habit}</p>`); }).join('')}
  </div>`;
}

function gamesList(arg) {
  const all = ordered(current()), list = arg === 'loss' ? all.filter((g) => g.result === 'loss') : all, s = summary(current());
  const n = s.n || 1, seg = [['win', s.w, 'Wins'], ['draw', s.d, 'Draws'], ['loss', s.l, 'Losses']];
  return `<div class="bento">${card('white w12', 'Games', `${s.n} imported, ${s.analysed} analysed`, `<div class="wdl">${seg.map(([k, v, name]) => (v ? `<div class="${k}" style="flex:${v} 1 0" data-tip="${name}: ${v} (${pct((v / n) * 100)})"></div>` : '')).join('')}</div><p class="keys">${seg.map(([k, v, name]) => `<span><i class="${k}"></i>${name} <b>${v}</b></span>`).join('')}</p>`)}
  ${card('dark w12', arg === 'loss' ? 'Losses' : 'All games', 'Open an analysed game to see where it turned', `${list.length ? `<div class="scroll"><table><thead><tr><th>Opponent</th><th>Result</th><th>Opening</th><th class="n">Accuracy</th><th class="n">Blunders</th><th>Date</th></tr></thead><tbody>${list.slice(0, S.limit).map((g) => `<tr><td>${g.report ? `<a href="#game/${encodeURIComponent(g.id)}">${esc(g.opp)}</a>` : esc(g.opp)} ${g.oppRating ? `<span class="muted">${g.oppRating}</span>` : ''}</td><td><span class="pill ${{ win: 'up', loss: 'down' }[g.result] || ''}">${cap1(g.result)}</span></td><td>${esc(g.family)}</td><td class="n">${g.report?.accuracy != null ? pct(g.report.accuracy) : '–'}</td><td class="n">${g.report ? g.report.moves.filter((m) => m.mine && m.grade === 'blunder').length : '–'}</td><td class="nowrap">${day(g.endTime)}</td></tr>`).join('')}</tbody></table></div>` : '<p>Nothing here yet.</p>'}
    <div class="row">${list.length > S.limit ? '<button data-act="showmore">Show more</button>' : ''}${all.some((g) => !g.report && !g.broken) && !S.job ? '<button data-act="analyse">Analyse more games</button>' : ''}${S.profile.more ? '<button data-act="older">Import older games</button>' : ''}</div>`, `<div class="row tabs"><a class="chip" href="#games" ${arg ? '' : 'aria-current="true"'}>All</a><a class="chip" href="#games/loss" ${arg === 'loss' ? 'aria-current="true"' : ''}>Losses</a></div>`)}</div>`;
}

const settings = () => `<h1 class="sr">Settings</h1><div class="bento">
  ${card('lime w6', 'Account', 'On chess.com', `<p class="mega push">${esc(S.profile.user)}</p><p class="say">${plural(S.games.length, 'game')} saved in this browser</p>`)}
  ${card('dark w6', 'Analysis strength', 'For games analysed from now on', `<label class="push"><span class="sr">Strength</span><select data-change="depth">${[['quick', 'Quick: finds the big mistakes'], ['standard', 'Standard'], ['deep', 'Deep: several times slower']].map(([k, n]) => `<option value="${k}" ${k === S.profile.depth ? 'selected' : ''}>${n}</option>`).join('')}</select></label>`)}
  ${card('dark w12', 'Look', 'Switch any time. Your data stays the same.', `<div class="looks">${[['green', 'Calm green', ['#e0dcdd', ['#fff', '#003e20', '#09b35d']]], ['colour', 'Colour cards', ['#000', ['#cdff57', '#fb783c', '#a391ff']]]].map(([k, n, [bg, c]]) => `<button data-look-pick="${k}" aria-pressed="${look() === k}"><span class="sw" style="background:${bg}">${c.map((x) => `<i style="background:${x}"></i>`).join('')}</span>${n}</button>`).join('')}</div>${look() === 'green' ? `<div class="looks" role="group" aria-label="Light or dark">${[['device', 'Match device', 'linear-gradient(90deg,#e0dcdd 50%,#0c0f0e 50%)', ['#fff', '#09b35d', '#28ad6b', '#303834']], ['light', 'Light', '#e0dcdd', ['#fff', '#003e20', '#09b35d']], ['dark', 'Dark', '#0c0f0e', ['#303834', '#cdf1dc', '#28ad6b']]].map(([k, n, bg, c]) => `<button data-theme="${k}" aria-pressed="${(S.profile.theme || 'device') === k}"><span class="sw" style="background:${bg}">${c.map((x) => `<i style="background:${x}"></i>`).join('')}</span>${n}</button>`).join('')}</div>` : '<p class="cap">Colour cards is always dark.</p>'}`)}
  ${cloud ? card('white w12', 'Online backup', 'Keeps your phone and computer in step', `<div id="cloud">${cloudBody()}</div>`) : ''}
  ${card('white w6', cloud ? 'Backup file' : 'Backup', cloud ? 'An extra copy that you keep yourself' : 'Clearing your browser data deletes everything here', `<div class="push"><button class="ink" data-act="backup">Save a backup</button><label>Restore a backup<input type="file" accept=".json,application/json" data-change="restore"></label></div>`)}
  ${card('white w6', 'Add games from a file', 'Only needed if syncing does not work', `<div class="push">${links(S.profile.user)}<label>PGN files<input type="file" multiple accept=".pgn,text/plain" data-change="pgn"></label></div>`)}
  ${card('dark w12', 'Start over', 'Deletes games, analysis and plans from this browser', '', '<button class="danger" data-act="reset">Delete all saved data</button>')}</div>`;

/* ---------- boards ---------- */
const dests = (c) => { const m = new Map(); for (const x of c.moves({ verbose: true })) m.set(x.from, [...(m.get(x.from) || []), x.to]); return m; };
let ground;
function mount(el, cfg) { ground?.destroy?.(); ground = Chessground(el, { animation: { duration: 180 }, coordinates: true, ...cfg }); }

function showGame(arg) {
  const cut = arg.lastIndexOf('|'), hasPly = cut > 0 && /^\d+$/.test(arg.slice(cut + 1));
  const g = S.games.find((x) => x.id === arg) || (hasPly && S.games.find((x) => x.id === arg.slice(0, cut)));
  if (!g?.report) { $('main').innerHTML = '<section class="card dark empty"><h1>Game not found</h1><p>It may not be analysed yet.</p><a class="button" href="#games">Back to games</a></section>'; return; }
  const { moves, fens } = replay(g.pgn), rep = g.report;
  let at = hasPly && arg !== g.id ? Number(arg.slice(cut + 1)) + 1 : 0;
  const points = g.evals.map((e, i) => ({ v: winChance(e, g.color), tip: `${i ? `${Math.ceil(i / 2)}${i % 2 ? '.' : '...'} ${moves[i - 1].san}: ` : 'Start: '}${pct(winChance(e, g.color))} winning chances` }));
  $('main').innerHTML = `<div class="pagehead"><a href="#games">Back to games</a><h1>${esc(g.white)} against ${esc(g.black)}</h1>
    <p>${g.result[0].toUpperCase() + g.result.slice(1)} as ${g.color === 'white' ? 'White' : 'Black'}, ${esc(g.opening)}, ${day(g.endTime)}${/^https:\/\//.test(g.url || '') ? `. <a href="${esc(g.url)}" target="_blank" rel="noopener">Open on chess.com</a>` : ''}</p></div>
    <div class="review"><div class="card dark"><div class="board"></div><div class="row center"><button data-step="-9999">Start</button><button data-step="-1">Back</button><button data-step="1">Next</button><button data-step="miss">Next mistake</button></div></div>
    <div class="stack"><section class="card white grow"><div class="note" aria-live="polite"></div></section><section class="card dark"><h2 class="sr">Moves</h2><div class="moves">${rep.moves.map((m, i) => `${i % 2 ? '' : `<span class="num">${i / 2 + 1}.</span>`}<button data-ply="${i + 1}" class="${m.grade || ''}">${m.san}${m.grade ? ` ${GLYPH[m.grade]}` : ''}</button>`).join('')}</div><p class="cap foot">?? blunder, ? mistake, ?! inaccuracy. Arrow keys step through. Move a piece at any point to start your own branch.</p></section>
    <section class="card dark"><h2>Your winning chances</h2><p class="cap">Select a point to jump there</p>${lineChart({ id: 'eval', points, min: 0, max: 100, ticks: [0, 50, 100], label: 'Your winning chances through the game', height: 200, wide: 560, fmt: (v) => `${v}%`, area: true, endLabel: false })}</section></div></div>`;
  mount($('.board'), { orientation: g.color, fen: fens[0], drawable: { enabled: true } });
  const show = () => {
    at = Math.max(0, Math.min(moves.length, at));
    const m = rep.moves[at - 1], last = moves[at - 1], best = m && g.evals[at - 1].pv;
    const flag = m?.grade && best?.length;
    const c = new Chess(fens[at]), side = c.turn() === 'w' ? 'white' : 'black', spot = (n) => `play/${encodeURIComponent(g.id)}|${n}`;
    ground.set({ fen: fens[at], turnColor: side, lastMove: last ? [last.from, last.to] : undefined, check: c.inCheck(),
      movable: { free: false, color: side, dests: dests(c), events: { after: (x, y) => { S.firstMove = { from: x, to: y, promotion: 'q' }; go(spot(at)); } } } });
    const retry = m?.mine && m.grade;
    ground.setAutoShapes(flag ? [{ orig: best[0].slice(0, 2), dest: best[0].slice(2, 4), brush: 'green' }] : []);
    $('.note').innerHTML = !m ? '<h3>Starting position</h3><p>Select Next mistake to jump to the first turning point.</p>' : `<h3>${Math.ceil(at / 2)}${at % 2 ? '.' : '...'} ${m.san}${m.grade ? `, ${m.grade === 'inaccuracy' ? 'an' : 'a'} ${m.grade}` : ''}</h3>
      <p class="swing">${pct(m.before)} → ${pct(m.after)}</p><p>${m.mine ? 'Your' : "Your opponent's"} winning chances${m.spent !== undefined ? `, after ${Math.round(m.spent)}s of thought` : ''}</p>
      ${flag ? `<p><strong>Better:</strong> ${sanLine(fens[at - 1], best)}</p>` : ''}${m.mine && m.reason && g.evals[at].pv.length ? `<p><strong>What it allowed:</strong> ${sanLine(fens[at], g.evals[at].pv)}</p>` : ''}`;
    if (!c.isGameOver() || retry) $('.note').insertAdjacentHTML('beforeend', `<p class="row"><a class="button primary" href="#${spot(retry ? at - 1 : at)}">${retry ? 'Try a better move' : 'Play from here'}</a></p>`);
    document.querySelectorAll('.moves [aria-current]').forEach((b) => b.removeAttribute('aria-current'));
    const b = $(`.moves [data-ply="${at}"]`); b?.setAttribute('aria-current', 'true');
    const box = $('.moves'); if (b) box.scrollTop = b.offsetTop - box.offsetTop - box.clientHeight / 2;
  };
  S.step = (d) => {
    if (d === 'miss') { const n = rep.moves.findIndex((m, i) => i >= at && m.mine && m.reason); if (n >= 0) at = n + 1; else { const f = rep.moves.findIndex((m) => m.mine && m.reason); if (f >= 0) at = f + 1; } } else at += Number(d);
    show();
  };
  S.jump = (p) => { at = p; show(); };
  bindChart($('main'), 'eval', points, (i) => { at = i; show(); });
  show();
}

/* ---------- play from here ---------- */
const splitArg = (arg) => {
  const cut = arg.lastIndexOf('|'), n = cut > 0 && /^\d+$/.test(arg.slice(cut + 1)) ? Number(arg.slice(cut + 1)) : null;
  return n === null ? [S.games.find((x) => x.id === arg), 0] : [S.games.find((x) => x.id === arg.slice(0, cut)), n];
};
let easier;
const easierEngine = () => (easier ||= spawnEngine().then((e) => { e.post('setoption name UCI_LimitStrength value true'); e.post('setoption name UCI_Elo value 1320'); return e; }).catch((e) => { easier = null; throw e; }));
const GRADE = { best: ['✓', 'Best move'], excellent: ['✓', 'Excellent'], good: ['✓', 'Good'], inaccuracy: ['?!', 'Inaccuracy'], mistake: ['?', 'Mistake'], blunder: ['??', 'Blunder'] };

function playFrom(arg) {
  const [g, idx] = splitArg(arg);
  if (!g) { $('main').innerHTML = '<section class="card dark empty"><h1>Game not found</h1><a class="button" href="#games">Back to games</a></section>'; return; }
  const { moves, fens } = replay(g.pgn), start = fens[Math.min(idx, fens.length - 1)], real = moves[idx], first = S.firstMove;
  S.firstMove = null;
  // Coming back to the same point keeps the line; arriving with a new move starts again.
  const b = !first && S.branch?.id === arg ? S.branch : Object.assign(new Branch(start, g.color, async (fen) => (await sharedEngine()).evaluate(fen, 250000)), { id: arg, foe: S.branch?.foe || 'best' });
  S.branch = b;
  const other = g.color === 'white' ? 'black' : 'white', mv = (n) => { const [, t, , , , no] = b.at(n).fen().split(' '); return `${no}${t === 'w' ? '.' : '...'}`; };
  let token = 0, hint = false, thinking = false, error = '';
  $('main').innerHTML = `<div class="pagehead"><a href="#game/${encodeURIComponent(g.id)}${idx ? `|${idx - 1}` : ''}">Back to the game</a><h1>Your branch from move ${fens[idx].split(' ')[5]}</h1>
    <p>Against ${esc(g.opp)}, ${day(g.endTime)}. You are ${g.color === 'white' ? 'White' : 'Black'}.${real ? ` In the game, ${(idx % 2 ? 'black' : 'white') === g.color ? 'you' : 'they'} played ${real.san} here.` : ''}</p></div>
    <div class="review"><div class="card dark"><div class="board"></div><div class="row center"><button data-step="-1">Back</button><button data-step="1">Next</button><button data-step="undo">Take back</button><button data-step="hint">Show best move</button></div></div>
    <div class="stack"><section class="card white"><div class="note" aria-live="polite"></div></section>
    <section class="card dark"><div class="row end first"><label>Your opponent<select data-change="foe">${[['best', 'Computer, best moves'], ['easier', 'Computer, easier'], ['me', 'I move both sides']].map(([k, n]) => `<option value="${k}" ${k === b.foe ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
      <form data-form="san" class="typed"><label>Type a move<input name="san" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="Nf3"></label><button>Play</button></form></div>
      <div class="moves branch"></div><p class="cap foot" id="branchacc"></p></section>
    <section class="card dark" id="branchchart" hidden></section></div></div>`;
  mount($('.board'), { orientation: g.color, drawable: { enabled: true } });
  const alive = () => S.branch === b && $('.moves.branch') && S.playToken === mark;
  const mark = S.playToken = {};

  const describe = (i) => {
    const m = b.line[i], r = m.review, you = m.color === b.you, who = you ? 'Your move' : b.foe === 'me' ? 'Their move' : 'Computer';
    const no = `${m.no}${m.color === 'white' ? '.' : '...'}`;
    if (!r) return `<h3>${no} ${m.san}</h3><p>${who}. Checking it…</p>`;
    const bad = r.drop >= 5, line = bad && r.better.length ? sanLine(b.at(i).fen(), r.better) : '';
    if (!you) return `<p class="reply"><strong>${who}: ${m.san}.</strong> ${bad ? `${GRADE[r.grade][1]}. There is something for you here.` : r.grade === 'best' ? 'The best reply.' : 'A sound reply.'}</p>`;
    return `<h3>${no} ${m.san} <span class="pill ${bad ? (r.drop >= 10 ? 'down' : '') : 'up'}">${GRADE[r.grade].join(' ')}</span></h3><p class="swing">${pct(r.before)} → ${pct(r.after)}</p><p>Your winning chances</p>${line ? `<p><strong>Better:</strong> ${line}</p>` : ''}`;
  };
  const draw = () => {
    if (!alive()) return;
    const c = b.at(), turn = b.turn(), over = b.over(), n = b.cur, last = b.line[n - 1], e = b.known(), mine = turn === b.you, end = n === b.line.length;
    const canMove = !over && (mine || b.foe === 'me');
    ground.set({ fen: c.fen(), turnColor: turn, lastMove: last ? [last.uci.slice(0, 2), last.uci.slice(2, 4)] : undefined, check: c.inCheck(),
      movable: { free: false, color: canMove ? turn : undefined, dests: canMove ? dests(c) : new Map(), events: { after: (x, y) => move({ from: x, to: y, promotion: 'q' }) } } });
    const tell = !over && e?.pv.length && (hint || (b.foe === 'me' && !mine));
    ground.setAutoShapes(tell ? [{ orig: e.pv[0].slice(0, 2), dest: e.pv[0].slice(2, 4), brush: 'green' }] : []);
    let h = '';
    if (over) {
      const acc = b.accuracy(), yours = b.line.slice(0, n).filter((m) => m.color === b.you && m.review), count = (k) => yours.filter((m) => m.review.grade === k).length;
      h += `<h3>${over.by}. ${over.winner ? (over.winner === b.you ? 'You win' : 'You lose') : "It's a draw"}</h3><p>${acc === null ? '' : `Your accuracy in this branch: ${acc.toFixed(0)}%, with ${plural(count('mistake'), 'mistake')} and ${plural(count('blunder'), 'blunder')}. `}The real game was a ${g.result}.</p>`;
    }
    if (last) {
      const prev = b.line[n - 2];
      if (last.color !== b.you && prev?.color === b.you) h += describe(n - 2);
      h += describe(n - 1);
    } else h += `<h3>${mine ? 'Your move' : 'Their move'}</h3><p>${mine ? 'Move a piece on the board. Every move gets reviewed, and you can take any of them back.' : b.foe === 'me' ? 'The arrow shows their best move. Play it, or try something else.' : 'The computer moves first here.'}</p>`;
    if (!over && last && tell) h += `<p><strong>${mine ? 'Best move' : 'Their best reply'}:</strong> ${sanLine(c.fen(), e.pv, 4)}</p>`;
    else if (!over && !last && tell) h += `<p><strong>Best line:</strong> ${sanLine(c.fen(), e.pv, 4)}</p>`;
    if (hint && !e) h += '<p>Looking for the best move…</p>';
    if (thinking && end) h += '<p class="cap">The computer is thinking…</p>';
    if (error) h += `<p>${esc(error)}</p>`;
    $('.note').innerHTML = h;
    $('.moves.branch').innerHTML = b.line.length ? b.line.map((m, i) => `${m.color === 'white' || !i ? `<span class="num">${m.no}${m.color === 'white' ? '.' : '...'}</span>` : ''}<button data-ply="${i + 1}" class="${m.review?.drop >= 5 ? m.review.grade : ''}" ${i + 1 === n ? 'aria-current="true"' : ''}>${m.san}${m.review?.drop >= 5 ? ` ${GRADE[m.review.grade][0]}` : ''}</button>`).join('') : '<span class="muted">Your moves will appear here.</span>';
    const acc = b.accuracy(); $('#branchacc').textContent = acc === null ? '' : `Your accuracy in this branch: ${acc.toFixed(0)}%`;
    const evs = Array.from({ length: b.line.length + 1 }, (_, i) => b.known(i)), known = evs.findIndex((x) => !x), list = known < 0 ? evs : evs.slice(0, known), box = $('#branchchart');
    box.hidden = list.length < 2;
    if (list.length > 1) {
      const pts = list.map((x, i) => ({ v: winChance(x, b.you), tip: `${i ? b.line[i - 1].san : 'Start'}: ${pct(winChance(x, b.you))}` }));
      box.innerHTML = `<h2>Your winning chances</h2><p class="cap">Select a point to jump there</p>${lineChart({ id: 'branch', points: pts, min: 0, max: 100, ticks: [0, 50, 100], label: 'Your winning chances in this branch', height: 180, wide: 560, fmt: (v) => `${v}%`, area: true, endLabel: false })}`;
      bindChart(box, 'branch', pts, (i) => S.jump(i));
    }
    $('[data-step=undo]').disabled = !n; $('[data-step=hint]').disabled = !!over;
  };
  const fail = () => { thinking = false; error = 'The chess engine stopped. Reload the page to continue.'; draw(); };
  /** The computer's turn, if it has one. Any action by the player changes the token and cancels it. */
  async function answer(t) {
    if (b.foe === 'me' || b.turn() === b.you || b.over() || b.cur !== b.line.length) return;
    thinking = true; draw();
    const fen = b.at().fen(), wait = new Promise((ok) => setTimeout(ok, 500));
    const u = b.foe === 'best' ? (await b.judge()).pv[0] : await (await easierEngine()).bestMove(fen, 60000);
    await wait;
    if (t !== token || !alive()) return;
    thinking = false;
    if (!u) return;
    b.push({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); draw();
    await b.review(b.cur - 1); draw();
  }
  async function move(m) {
    const t = ++token; hint = false; thinking = false; error = '';
    try { b.push(m); } catch { draw(); error = ''; $('.note').insertAdjacentHTML('afterbegin', '<p><strong>That move is not legal here.</strong> Use notation like Nf3 or e8=Q.</p>'); return; }
    draw();
    try { await b.review(b.cur - 1); draw(); if (t === token && alive()) await answer(t); } catch { if (alive()) fail(); }
  }
  const settle = () => { const t = ++token; thinking = false; draw(); b.judge().then(() => { draw(); if (t === token && alive()) return answer(t); }).catch(() => alive() && fail()); };
  S.jump = (n) => { hint = false; b.cur = Math.max(0, Math.min(b.line.length, n)); settle(); };
  S.step = (d) => {
    if (d === 'undo') { hint = false; b.takeBack(); settle(); } else if (d === 'hint') { hint = true; settle(); } else S.jump(b.cur + Number(d));
  };
  S.typed = (s) => { if (b.foe === 'me' || b.turn() === b.you) move(s.trim()); };
  S.setFoe = (k) => { b.foe = k; settle(); };
  if (first) move(first); else settle();
}

function practice(area) {
  const all = puzzles(current()), pool = AREAS[area] ? all.filter((p) => p.areas.includes(area)) : all;
  const due = pool.filter((p) => isDue(S.drills[p.id]));
  // Repeats first, then unseen ones.
  due.sort((a, b) => !!S.drills[b.id] - !!S.drills[a.id]);
  const used = Object.keys(AREAS).filter((k) => all.some((p) => p.areas.includes(k)));
  const top = `<div class="pagehead">${look() === 'green' ? '' : '<h1>Practice</h1>'}<p>Positions from your own games where you went wrong. Solved ones come back later, at longer gaps.</p>
    <div class="row"><label><span class="sr">Area</span><select data-change="area"><option value="">All areas (${all.length})</option>${used.map((k) => `<option value="${k}" ${k === area ? 'selected' : ''}>${AREAS[k].name} (${all.filter((p) => p.areas.includes(k)).length})</option>`).join('')}</select></label></div></div>`;
  const p = due[0];
  if (!p) { $('main').innerHTML = `${top}<section class="card dark empty"><h2>${pool.length ? 'Nothing due right now' : 'No positions yet'}</h2><p>${pool.length ? 'You have done every position here. They will come back when it is time to repeat them.' : 'Analyse some games first. Your mistakes become practice positions.'}</p></section>`; return; }
  $('main').innerHTML = `${top}<div class="review"><div class="card dark"><div class="board"></div></div><div class="stack"><section class="card yellow"><p class="cap eyebrow">${plural(due.length, 'position')} to do</p><h2 class="mega">${p.color === 'white' ? 'White' : 'Black'} to move</h2><p class="say">Find a better move than the one you played against ${esc(p.opp)}, ${day(p.endTime)}.</p></section><section class="card dark grow">
    <form data-form="san" class="row end first"><label>Or type a move<input name="san" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="Nf3"></label><button>Play</button></form>
    <div class="note" aria-live="polite"></div><div class="row" id="after"><button data-act="reveal">Show the answer</button></div></section></div></div>`;
  let tried = false, over = false;
  const c = new Chess(p.fen);
  const reset = () => ground.set({ fen: p.fen, turnColor: p.color, lastMove: undefined, check: c.inCheck(), movable: { free: false, color: p.color, dests: dests(c), events: { after: (a, b) => answer({ from: a, to: b, promotion: 'q' }) } } });
  mount($('.board'), { orientation: p.color, drawable: { enabled: true } }); reset();
  const grade = (ok) => { if (tried) return; tried = true; S.drills[p.id] = schedule(S.drills[p.id], ok); save('drills'); };
  const finish = (h) => {
    over = true; ground.set({ movable: { dests: new Map(), color: undefined } });
    $('.note').innerHTML = `${h}<p><strong>Best line:</strong> ${sanLine(p.fen, p.best)}</p><p><strong>You played</strong> ${p.played}, which dropped your winning chances from ${pct(p.before)} to ${pct(p.before - p.drop)}.${p.reply.length ? ` It allowed ${sanLine(after(p.fen, p.playedUci), p.reply, 5)}.` : ''}</p>`;
    $('#after').innerHTML = `<button class="primary" data-act="next">Next position</button><a class="button" href="#game/${encodeURIComponent(p.game)}|${p.ply}">See the game</a><a class="button" href="#play/${encodeURIComponent(p.game)}|${p.ply}">Play it out</a>`;
    $('#after button').focus({ preventScroll: true });
  };
  async function answer(mv) {
    if (over) return;
    const t = new Chess(p.fen); let m;
    try { m = t.move(mv); } catch { $('.note').innerHTML = '<p>That move is not legal here.</p>'; reset(); return; }
    const uci = m.from + m.to + (m.promotion || '');
    ground.set({ fen: t.fen(), lastMove: [m.from, m.to], movable: { dests: new Map() } });
    let ok = uci === p.best[0] || t.isCheckmate(), same = uci === p.playedUci;
    if (!ok && !same && !t.isDraw()) {
      $('.note').innerHTML = '<p>Checking your move…</p>';
      try {
        const e = await sharedEngine();
        const [b, a] = [await e.evaluate(p.fen, 150000), await e.evaluate(t.fen(), 150000)];
        ok = winChance(b, p.color) - winChance(a, p.color) < 5;
      } catch { /* fall back to exact match only */ }
      if (!$('.note') || S.puzzle !== p.id || over) return;
    }
    if (ok) { const first = !tried; grade(true); finish(`<h3>✓ ${m.san} works${first ? '' : ', got it this time'}</h3>`); } else {
      grade(false); $('.note').innerHTML = `<h3>✗ ${m.san}</h3><p>${same ? 'That is the move you played in the game.' : 'This gives up too much.'} Try again.</p>`;
      setTimeout(() => { if (S.puzzle === p.id && !over) reset(); }, 500);
    }
  }
  S.puzzle = p.id;
  S.typed = (s) => { const t = new Chess(p.fen); try { const m = t.move(s.trim(), { strict: false }); answer({ from: m.from, to: m.to, promotion: m.promotion }); } catch { $('.note').innerHTML = '<p>That move is not legal here. Use notation like Nf3 or e8=Q.</p>'; } };
  S.reveal = () => { grade(false); const b = p.best[0]; const t = new Chess(p.fen); t.move({ from: b.slice(0, 2), to: b.slice(2, 4), promotion: b[4] }); ground.set({ fen: t.fen(), lastMove: [b.slice(0, 2), b.slice(2, 4)] }); finish('<h3>The answer</h3>'); };
}
const after = (fen, u) => { const c = new Chess(fen); c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); return c.fen(); };

/* ---------- render and events ---------- */
function render() {
  const app = $('#app'), r = route();
  paint();
  S.puzzle = null; S.step = null; S.jump = null; S.typed = null; S.playToken = null;
  if (!S.profile || (!S.games.length && !S.profile.synced)) { app.innerHTML = welcome(); if (S.profile) { app.querySelector('[name=user]').value = S.profile.user; } bar(); return; }
  const view = { overview, plan, games: () => gamesList(r.arg), settings, practice: () => '', game: () => '', play: () => '' }[r.name] || overview;
  app.innerHTML = shell(view(), ['game', 'play'].includes(r.name) ? 'games' : r.name); bar();
  if (r.name === 'practice') practice(r.arg);
  if (r.name === 'game') showGame(r.arg);
  if (r.name === 'play') playFrom(r.arg);
}
const ACT = {
  sync: () => sync(), older: () => sync(true), analyse: () => analyse(), stop: () => S.job?.ctl.abort(), dismiss: () => { S.note = null; S.bad = false; bar(); },
  startplan: async () => { S.plans[S.profile.timeClass] = { ...buildPlan(current(), { hours: S.profile.hours, timeClass: S.profile.timeClass }), ticks: {} }; await save('plans'); render(); scrollTo(0, 0); },
  newplan: async () => { if (confirm('Replace this plan? Its ticks and starting numbers will be lost.')) { delete S.plans[S.profile.timeClass]; (S.profile.gone ||= {})[S.profile.timeClass] = Date.now(); await save('profile'); await save('plans'); render(); scrollTo(0, 0); } },
  cloudnow: () => cloud.sync(), cloudout: () => cloud.signOut(), cloudold: olderCopies, cloudtheirs: useCloudCopy,
  showmore: () => { S.limit += 40; render(); }, next: () => practice(route().arg), reveal: () => S.reveal(),
  backup: () => download(`chess-coach-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify({ app: 'chess-coach', profile: S.profile, games: S.games, plans: S.plans, drills: S.drills })),
  reset: async () => { if (confirm(`Delete all games, analysis and plans saved in this browser?${cloud?.session ? ' Your online copy stays, and you will be signed out here.' : ''}`)) { S.job?.ctl.abort(); await db.clear(); location.hash = ''; location.reload(); } },
};
document.addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.older) { goBackTo(b.dataset.older, b.textContent); return; }
  if (b.dataset.lookPick) { S.profile.look = b.dataset.lookPick; save('profile'); render(); $(`[data-look-pick=${S.profile.look}]`)?.focus(); return; }
  if (b.dataset.theme) { S.profile.theme = b.dataset.theme; save('profile'); render(); $(`[data-theme=${S.profile.theme}]`)?.focus(); return; }
  if (b.dataset.act) ACT[b.dataset.act](); else if (b.dataset.step) S.step?.(b.dataset.step); else if (b.dataset.ply) S.jump?.(Number(b.dataset.ply));
});
document.addEventListener('submit', (e) => {
  e.preventDefault();
  if (e.target.dataset.form === 'start') { S.bad = false; start(e.target); }
  if (e.target.dataset.form === 'cloud') cloudSignIn(e.target);
  if (e.target.dataset.form === 'san') { S.typed(e.target.san.value); e.target.reset(); }
});
document.addEventListener('change', async (e) => {
  const t = e.target, k = t.dataset.change;
  if (t.dataset.tick) { const p = S.plans[S.profile.timeClass], w = Math.floor((Date.now() - p.created) / 6048e5); ((p.ticks ||= {})[w] ||= {})[t.dataset.tick] = t.checked; (p.tickAt ||= {})[`${w}|${t.dataset.tick}`] = Date.now(); await save('plans'); const id = t.id; render(); $(`#${id}`)?.focus(); return; }
  if (k === 'timeClass') { S.profile.timeClass = t.value; await save('profile'); if (['game', 'practice', 'play'].includes(route().name) && location.hash !== '#overview') go('overview'); else render(); }
  if (k === 'hours') { S.profile.hours = Math.max(1, Math.min(40, Number(t.value) || 3)); S.profile.edited = Date.now(); await save('profile'); render(); }
  if (k === 'depth') { S.profile.depth = t.value; S.profile.edited = Date.now(); await save('profile'); }
  if (k === 'foe') S.setFoe?.(t.value);
  if (k === 'area') go(t.value ? `practice/${t.value}` : 'practice');
  if (k === 'pgn' && t.files[0]) { S.bad = false; loadPgn([...t.files]); }
  if (k === 'restore' && t.files[0]) {
    try {
      const d = JSON.parse(await t.files[0].text());
      if (d.app !== 'chess-coach' || !d.profile || !Array.isArray(d.games)) throw 0;
      if (S.games.length && !confirm('Replace everything saved here with this backup?')) return;
      S.job?.ctl.abort(); await db.clear(); await db.putGames(d.games);
      Object.assign(S, { profile: d.profile, games: d.games, plans: d.plans || {}, drills: d.drills || {}, note: 'Backup restored.', bad: false });
      if (cloud?.session) { S.profile.epoch = Date.now(); await cloud.forget(); }
      await save('profile'); await save('plans'); await save('drills'); render();
    } catch { S.note = 'That file is not a Chess Coach backup.'; S.bad = true; bar(); }
  }
});
document.addEventListener('keydown', (e) => {
  if (!S.step || /INPUT|SELECT/.test(e.target.tagName) || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
  e.preventDefault(); S.step(e.key === 'ArrowLeft' ? -1 : 1);
});
bindTips();
addEventListener('hashchange', () => { S.note = null; S.bad = false; render(); scrollTo(0, 0); });

(async () => {
  try {
    [S.profile, S.games, S.plans, S.drills] = [await db.get('profile'), await db.allGames(), (await db.get('plans')) || {}, (await db.get('drills')) || {}];
  } catch { S.note = 'This browser is blocking storage, so nothing will be saved. Try a normal window instead of a private one.'; S.bad = true; }
  if (cloud) await cloud.open().catch(() => {});
  render(); cloud?.sync();
})();
addEventListener('online', () => cloud?.sync());
document.addEventListener('visibilitychange', () => {
  if (!cloud?.session) return;
  if (document.hidden ? cloud.timer : Date.now() - cloud.last > 6e4) cloud.sync();
});
