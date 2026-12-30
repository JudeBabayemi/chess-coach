import { Chess } from 'chess.js';
import { Chessground } from '@lichess-org/chessground';
import * as db from './db.js';
import { importGames, monthLinks } from './chesscom.js';
import { fromPgnFile, replay } from './games.js';
import { judgeGame, winChance } from './judge.js';
import { analyseAll, sharedEngine } from './pool.js';
import { AREAS, clockUse, LIVE, inClass, nextToAnalyse, MIN_GAMES, weaknesses, openings, summary, trend, buildPlan, planProgress, puzzles, schedule, isDue } from './insights.js';
import { lineChart, bindChart } from './charts.js';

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
const save = (k) => db.set(k, S[k]);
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
  if (fresh.length) { await db.putGames(fresh); S.games.push(...fresh); }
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
        await db.putGames([g]);
        S.job.done++; bar();
        const v = route().name;
        if (['overview', 'plan'].includes(v) && (S.job.done % 5 === 0 || S.job.done === MIN_GAMES)) render();
      },
    });
  } catch (e) { S.note = `Analysis stopped: ${e.message}`; S.bad = true; }
  S.job = null;
  if (route().name === 'practice' || route().name === 'game') bar(); else render();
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
const shell = (body, on) => {
  const p = S.profile;
  return `<header><a class="brand" href="#overview">Chess Coach</a>
    <nav>${[['overview', 'Overview'], ['plan', 'Plan'], ['practice', 'Practice'], ['games', 'Games'], ['settings', 'Settings']].map(([k, n]) => `<a href="#${k}" ${on === k ? 'aria-current="page"' : ''}>${n}</a>`).join('')}</nav>
    <div class="tools"><select aria-label="Time control" data-change="timeClass">${CLASSES.map((c) => `<option value="${c}" ${c === p.timeClass ? 'selected' : ''}>${className(c)} (${S.games.filter((g) => inClass(g, c)).length})</option>`).join('')}</select>
    <button data-act="sync" ${S.busy ? 'disabled' : ''}>Sync games</button></div></header>
    <div id="status" role="status"></div><main tabindex="-1">${body}</main>`;
};
const links = (user) => `<p>Download from chess.com, then add the files here: ${monthLinks(user).map((m) => `<a href="${esc(m.url)}" target="_blank" rel="noopener">${m.date.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</a>`).join(', ')}.</p>`;
const welcome = () => `<main class="welcome"><h1>Chess Coach</h1>
  <p class="lead">Find what costs you the most points in your chess.com games, and get a weekly plan to fix it.</p>
  <div id="status" role="status"></div>
  <form data-form="start">
    <label>Chess.com username<input name="user" required value="${esc(S.user || '')}" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <div class="row"><label>Main time control<select name="timeClass">${CLASSES.map((c) => `<option value="${c}">${className(c)}</option>`).join('')}</select></label>
    <label>Hours a week to practise<input name="hours" type="number" min="1" max="40" step="0.5" value="3"></label></div>
    <button class="primary" ${S.busy ? 'disabled' : ''}>Get my games</button>
    <details ${S.blocked ? 'open' : ''}><summary>Use a game file instead</summary>${S.user ? links(S.user) : ''}<label>PGN files of games you played under that username<input type="file" name="pgn" accept=".pgn,text/plain" multiple></label></details>
    <details><summary>Restore a backup</summary><label>Chess Coach backup file<input type="file" accept=".json,application/json" data-change="restore"></label></details>
  </form>
  <p class="fine">Analysis runs on this device, and your data stays in this browser. The app only contacts chess.com, to download your public games.</p></main>`;

function needMore(what) {
  const g = current(), a = g.filter((x) => x.report).length;
  if (!g.length) return `<section><h1>No ${S.profile.timeClass} games yet</h1><p>Pick another time control at the top, or play some games and sync.</p></section>`;
  return `<section><h1>${what} needs ${MIN_GAMES} analysed games</h1><p>${a} of your ${S.profile.timeClass} games ${a === 1 ? 'is' : 'are'} analysed so far. Fewer than ${MIN_GAMES} would mostly show luck.</p>${S.job || S.busy ? '' : g.length > a ? '<button class="primary" data-act="analyse">Analyse my games</button>' : '<p>Play a few more, then sync.</p>'}</section>`;
}

function overview() {
  const games = current(), s = summary(games);
  if (s.analysed < MIN_GAMES) return needMore('Your overview');
  const all = weaknesses(games), ws = all.filter((w) => w.costPerGame > 0.05), top = ws[0], max = top?.costPerGame || 1;
  const live = S.profile.timeClass === 'live', tr = live ? [] : trend(games), ops = openings(games).filter((o) => o.n >= 3).slice(0, 12);
  const lo = tr.length ? Math.max(0, Math.floor((Math.min(...tr.map((t) => t.v)) - 3) / 10) * 10) : 0;
  S.trend = tr.map((t) => ({ v: t.v, tip: `${day(t.t)}: ${t.v.toFixed(1)}% over the 10 games to here` }));
  const pending = games.filter((g) => !g.report && !g.broken).length;
  return `<section class="hero"><p class="eyebrow">Biggest cost in your ${S.profile.timeClass} games</p><h1>${top ? AREAS[top.key].name : 'No clear weakness yet'}</h1>
    ${top ? `<p class="lead">${AREAS[top.key].what} It costs you about ${one(top.costPerGame)} points of winning chances per game, across ${top.games} of ${s.analysed} analysed games.</p><a class="button primary" href="#plan">See my plan</a>` : ''}</section>
  <dl class="stats">
    ${live ? '' : `<div><dt>Rating</dt><dd>${s.rating ?? '–'}</dd></div>`}
    <div><dt>Wins, draws, losses</dt><dd>${s.w} / ${s.d} / ${s.l}</dd></div>
    <div><dt>Accuracy</dt><dd>${s.accuracy.toFixed(1)}%</dd></div>
    <div><dt>Blunders per game</dt><dd>${one(s.blunders)}</dd></div>
    <div><dt>Winning positions won</dt><dd>${s.winning ? `${s.converted} of ${s.winning}` : '–'}</dd></div></dl>
  ${live ? byControl() : ''}${clockTable()}<section><h2>Where you lose points</h2><p class="sub">Winning chances lost per game, in percentage points. One move can count in more than one row.</p>
    <div class="bars">${ws.map((w) => `<details class="bar"><summary><span class="name">${AREAS[w.key].name}</span><span class="track"><span class="fill" style="width:${Math.max(1, (w.costPerGame / max) * 100)}%"></span></span><span class="val">${one(w.costPerGame)}</span></summary>
      <div class="more"><p>${AREAS[w.key].what} Counted ${plural(w.count, 'time')}${w.flagged ? `, plus ${plural(w.flagged, 'loss').replace('losss', 'losses')} on time` : ''}, in ${plural(w.games, 'game')}.</p><ul>${w.examples.map((e) => { const g = S.games.find((x) => x.id === e.id); return `<li><a href="#game/${encodeURIComponent(e.id)}|${e.ply}">Move ${Math.floor(e.ply / 2) + 1} against ${esc(g.opp)}</a>, ${day(g.endTime)}</li>`; }).join('')}</ul></div></details>`).join('')}</div></section>
  ${tr.length > 1 ? `<section><h2>Accuracy trend</h2><p class="sub">Average of each 10 games in a row, oldest to newest. This is the app's own accuracy score, so it will differ from chess.com's.</p>
    ${lineChart({ id: 'trend', points: S.trend, min: lo, max: 100, ticks: [lo, (lo + 100) / 2, 100], label: `Accuracy from ${tr[0].v.toFixed(1)}% to ${tr.at(-1).v.toFixed(1)}%`, fmt: (v) => `${Math.round(v)}%` })}
    <details><summary>Show as a table</summary><div class="scroll"><table><thead><tr><th>Up to</th><th class="n">Accuracy</th></tr></thead><tbody>${tr.map((t) => `<tr><td>${day(t.t)}</td><td class="n">${t.v.toFixed(1)}%</td></tr>`).join('')}</tbody></table></div></details></section>` : ''}
  <section><h2>Openings</h2><p class="sub">From all ${plural(games.length, `${S.profile.timeClass} game`)} imported. Expected score allows for your opponents' ratings. Openings you played at least three times.</p>
    ${ops.length ? `<div class="scroll"><table><thead><tr><th>Opening</th><th>Side</th><th class="n">Games</th><th class="n">Score</th><th class="n">Expected</th><th class="n">Chances after move 12</th></tr></thead><tbody>${ops.map((o) => `<tr><td>${esc(o.family)}</td><td>${o.color === 'white' ? 'White' : 'Black'}</td><td class="n">${o.n}</td><td class="n">${pct(o.score * 100)}</td><td class="n">${pct(o.expected * 100)}</td><td class="n">${o.exit === null ? '–' : pct(o.exit)}</td></tr>`).join('')}</tbody></table></div>` : '<p>No opening has come up three times yet.</p>'}</section>
  <p class="fine">${s.analysed} of ${games.length} games analysed.${s.analysed < 30 ? ' Treat this as an early read; it gets more reliable from about 30 games.' : ''} ${pending && !S.job ? '<button data-act="analyse">Analyse 50 more</button>' : ''}</p>`;
}

function clockTable() {
  const tc = S.profile.timeClass, rows = (tc === 'live' ? LIVE : tc === 'daily' ? [] : [tc]).map((c) => [c, clockUse(S.games.filter((g) => g.timeClass === c))]).filter(([, u]) => u.n >= MIN_GAMES);
  return rows.length ? `<section><h2>Clock</h2><p class="sub">From all imported games. Time left is the typical (median) share of the starting clock after 20 moves each.</p><div class="scroll"><table><thead><tr><th>Control</th><th class="n">Losses on time</th><th class="n">Your time left</th><th class="n">Opponents' time left</th></tr></thead><tbody>${rows.map(([c, u]) => `<tr><td>${className(c)}</td><td class="n">${u.onTime} of ${u.losses}</td><td class="n">${pct(u.mine * 100)}</td><td class="n">${pct(u.theirs * 100)}</td></tr>`).join('')}</tbody></table></div></section>` : '';
}
function byControl() {
  return `<section><h2>By time control</h2><p class="sub">Pick one at the top of the page for its full breakdown.</p><div class="scroll"><table><thead><tr><th>Control</th><th class="n">Rating</th><th class="n">Analysed</th><th class="n">Accuracy</th><th class="n">Blunders per game</th><th>Biggest cost</th></tr></thead><tbody>${LIVE.map((c) => {
    const l = S.games.filter((g) => g.timeClass === c), s = summary(l), w = weaknesses(l)[0];
    return l.length ? `<tr><td>${className(c)}</td><td class="n">${s.rating ?? '–'}</td><td class="n">${s.analysed}</td><td class="n">${s.accuracy === null ? '–' : `${s.accuracy.toFixed(1)}%`}</td><td class="n">${s.blunders === null ? '–' : one(s.blunders)}</td><td>${s.analysed >= MIN_GAMES ? AREAS[w.key].name : 'Too few games'}</td></tr>` : '';
  }).join('')}</tbody></table></div></section>`;
}

function plan() {
  const games = current(), tc = S.profile.timeClass, p = S.plans[tc];
  if (!p) {
    if (games.filter((g) => g.report).length < MIN_GAMES) return needMore('Your plan');
    const draft = buildPlan(games, { hours: S.profile.hours, timeClass: tc });
    if (!draft) return '<section><h1>No repeated weakness found</h1><p>Analyse more games to give the plan something to work with.</p><button class="primary" data-act="analyse">Analyse more games</button></section>';
    return `<section class="hero"><p class="eyebrow">Based on ${draft.basedOn} analysed ${tc} games</p><h1>Your plan is ready</h1><p class="lead">Four weeks on ${draft.focus.map((f) => AREAS[f.key].name.toLowerCase()).join(', then ')}. Starting it saves today's numbers, so you can see what changes.</p>
      <div class="row end"><label>Hours a week<input type="number" min="1" max="40" step="0.5" value="${S.profile.hours}" data-change="hours"></label><button class="primary" data-act="startplan">Start this plan</button></div>${S.job ? '<p class="fine">Analysis is still running. Waiting for it to finish gives you a better plan.</p>' : ''}</section>${tasks(draft, false)}`;
  }
  const week = Math.floor((Date.now() - p.created) / 6048e5), pr = planProgress(p, games);
  return `<section class="hero"><p class="eyebrow">Started ${day(p.created)}, based on ${p.basedOn} ${tc} games</p><h1>${week < 4 ? `Week ${week + 1} of 4` : 'Four weeks done'}</h1>${week >= 4 ? '<p class="lead">Make a new plan from your latest games.</p>' : ''}</section>
    ${tasks(p, true, week)}
    <section><h2>Is it working?</h2><p class="sub">${pr.games ? `${plural(pr.games, `analysed ${tc} game`)} since you started.${pr.enough ? '' : ` Wait for ${MIN_GAMES} before reading much into this.`}` : 'Play some games and sync. Results since you started will show here.'}</p>
    <div class="scroll"><table><thead><tr><th>Per game</th><th class="n">At the start</th><th class="n">Target</th><th class="n">Since then</th><th>Result</th></tr></thead><tbody>${pr.focus.map((f) => `<tr><td>${AREAS[f.key].unit[0].toUpperCase() + AREAS[f.key].unit.slice(1)}</td><td class="n">${f.baseline.toFixed(2)}</td><td class="n">${f.target.toFixed(2)}</td><td class="n">${f.now === null ? '–' : f.now.toFixed(2)}</td><td>${!pr.enough ? 'Too early' : f.now <= f.target ? '✓ Target met' : f.now < f.baseline ? '↘ Improving' : '→ Not yet'}</td></tr>`).join('')}</tbody></table></div></section>
    <p class="fine"><button data-act="newplan">Make a new plan</button></p>`;
}
function tasks(p, live, week = 0) {
  const t = p.ticks?.[week] || {}, total = p.tasks.reduce((s, x) => s + x.minutes, 0), done = p.tasks.filter((x) => t[x.id]).length;
  return `<section><h2>Each week</h2><p class="sub">About ${total < 90 ? `${total} minutes` : `${+(total / 60).toFixed(1)} hours`} in total.${live ? ` ${done} of ${p.tasks.length} done this week.` : ''}</p>
    <ul class="tasks">${p.tasks.map((x) => `<li>${live ? `<input type="checkbox" id="t-${x.id}" data-tick="${x.id}" ${t[x.id] ? 'checked' : ''}>` : ''}<div><label ${live ? `for="t-${x.id}"` : ''}>${esc(x.title)}</label><p>${esc(x.detail)}${x.go ? ` <a href="#${x.go}">${x.go.startsWith('practice') ? 'Open practice' : 'Show losses'}</a>` : ''}</p></div><span class="mins">${x.minutes} min</span></li>`).join('')}</ul></section>
    <section><h2>Why these</h2>${p.focus.map((f) => `<h3>${AREAS[f.key].name}</h3><p>${AREAS[f.key].what} Counted ${plural(f.count, 'time')} in ${p.basedOn} games, costing ${one(f.cost)} points of winning chances per game.</p><p><strong>Habit:</strong> ${AREAS[f.key].habit}</p>`).join('')}</section>`;
}

function gamesList(arg) {
  const all = ordered(current()), list = arg === 'loss' ? all.filter((g) => g.result === 'loss') : all;
  return `<section><h1>Games</h1><div class="row"><a class="chip" href="#games" ${arg ? '' : 'aria-current="true"'}>All</a><a class="chip" href="#games/loss" ${arg === 'loss' ? 'aria-current="true"' : ''}>Losses</a></div>
    ${list.length ? `<div class="scroll"><table><thead><tr><th>Opponent</th><th>Result</th><th>Opening</th><th class="n">Accuracy</th><th class="n">Blunders</th><th>Date</th></tr></thead><tbody>${list.slice(0, S.limit).map((g) => `<tr><td>${g.report ? `<a href="#game/${encodeURIComponent(g.id)}">${esc(g.opp)}</a>` : esc(g.opp)} ${g.oppRating ? `<span class="muted">${g.oppRating}</span>` : ''}</td><td>${g.result[0].toUpperCase() + g.result.slice(1)}</td><td>${esc(g.family)}</td><td class="n">${g.report?.accuracy != null ? pct(g.report.accuracy) : '–'}</td><td class="n">${g.report ? g.report.moves.filter((m) => m.mine && m.grade === 'blunder').length : '–'}</td><td class="nowrap">${day(g.endTime)}</td></tr>`).join('')}</tbody></table></div>` : '<p>Nothing here yet.</p>'}
    <div class="row">${list.length > S.limit ? '<button data-act="showmore">Show more</button>' : ''}${all.some((g) => !g.report && !g.broken) && !S.job ? '<button data-act="analyse">Analyse more games</button>' : ''}${S.profile.more ? '<button data-act="older">Import older games</button>' : ''}</div></section>`;
}

const settings = () => `<section><h1>Settings</h1>
  <p>Playing as <strong>${esc(S.profile.user)}</strong> on chess.com. ${plural(S.games.length, 'game')} saved in this browser.</p>
  <label>Analysis strength<select data-change="depth">${[['quick', 'Quick: finds the big mistakes'], ['standard', 'Standard'], ['deep', 'Deep: several times slower']].map(([k, n]) => `<option value="${k}" ${k === S.profile.depth ? 'selected' : ''}>${n}</option>`).join('')}</select></label><p class="fine">Applies to games analysed from now on.</p>
  <h2>Add games from a file</h2><p>Only needed if syncing does not work.</p>${links(S.profile.user)}<label>PGN files<input type="file" multiple accept=".pgn,text/plain" data-change="pgn"></label>
  <h2>Backup</h2><p>Clearing your browser data deletes everything here, so save a copy now and then.</p><div class="row"><button data-act="backup">Save a backup</button></div><label>Restore a backup<input type="file" accept=".json,application/json" data-change="restore"></label>
  <h2>Start over</h2><button class="danger" data-act="reset">Delete all saved data</button></section>`;

/* ---------- boards ---------- */
const dests = (c) => { const m = new Map(); for (const x of c.moves({ verbose: true })) m.set(x.from, [...(m.get(x.from) || []), x.to]); return m; };
let ground;
function mount(el, cfg) { ground?.destroy?.(); ground = Chessground(el, { animation: { duration: 180 }, coordinates: true, ...cfg }); }

function showGame(arg) {
  const cut = arg.lastIndexOf('|'), hasPly = cut > 0 && /^\d+$/.test(arg.slice(cut + 1));
  const g = S.games.find((x) => x.id === arg) || (hasPly && S.games.find((x) => x.id === arg.slice(0, cut)));
  if (!g?.report) { $('main').innerHTML = '<section><h1>Game not found</h1><p>It may not be analysed yet.</p><a href="#games">Back to games</a></section>'; return; }
  const { moves, fens } = replay(g.pgn), rep = g.report;
  let at = hasPly && arg !== g.id ? Number(arg.slice(cut + 1)) + 1 : 0;
  const points = g.evals.map((e, i) => ({ v: winChance(e, g.color), tip: `${i ? `${Math.ceil(i / 2)}${i % 2 ? '.' : '...'} ${moves[i - 1].san}: ` : 'Start: '}${pct(winChance(e, g.color))} winning chances` }));
  $('main').innerHTML = `<p><a href="#games">Back to games</a></p><h1>${esc(g.white)} against ${esc(g.black)}</h1>
    <p class="sub">${g.result[0].toUpperCase() + g.result.slice(1)} as ${g.color === 'white' ? 'White' : 'Black'}, ${esc(g.opening)}, ${day(g.endTime)}${/^https:\/\//.test(g.url || '') ? `. <a href="${esc(g.url)}" target="_blank" rel="noopener">Open on chess.com</a>` : ''}</p>
    <div class="review"><div><div class="board"></div><div class="row center"><button data-step="-9999">Start</button><button data-step="-1">Back</button><button data-step="1">Next</button><button data-step="miss">Next mistake</button></div></div>
    <div><div class="note" aria-live="polite"></div><div class="moves">${rep.moves.map((m, i) => `${i % 2 ? '' : `<span class="num">${i / 2 + 1}.</span>`}<button data-ply="${i + 1}" class="${m.grade || ''}">${m.san}${m.grade ? ` ${GLYPH[m.grade]}` : ''}</button>`).join('')}</div></div></div>
    <h2>Your winning chances</h2><p class="sub">After each move. Select a point to jump there.</p>${lineChart({ id: 'eval', points, min: 0, max: 100, ticks: [0, 50, 100], label: 'Your winning chances through the game', height: 150, fmt: (v) => `${v}%`, area: true, endLabel: false })}
    <p class="fine">?? blunder, ? mistake, ?! inaccuracy. Use the arrow keys to step through.</p>`;
  mount($('.board'), { orientation: g.color, viewOnly: true, fen: fens[0] });
  const show = () => {
    at = Math.max(0, Math.min(moves.length, at));
    const m = rep.moves[at - 1], last = moves[at - 1], best = m && g.evals[at - 1].pv;
    const flag = m?.grade && best?.length;
    ground.set({ fen: fens[at], lastMove: last ? [last.from, last.to] : undefined, check: new Chess(fens[at]).inCheck() });
    ground.setAutoShapes(flag ? [{ orig: best[0].slice(0, 2), dest: best[0].slice(2, 4), brush: 'green' }] : []);
    $('.note').innerHTML = !m ? '<p>Starting position.</p>' : `<h3>${Math.ceil(at / 2)}${at % 2 ? '.' : '...'} ${m.san}${m.grade ? `, ${m.grade === 'inaccuracy' ? 'an' : 'a'} ${m.grade}` : ''}</h3>
      <p>${m.mine ? 'Your' : "Your opponent's"} winning chances: ${pct(m.before)} before, ${pct(m.after)} after.${m.spent !== undefined ? ` Time spent: ${Math.round(m.spent)}s.` : ''}</p>
      ${flag ? `<p><strong>Better:</strong> ${sanLine(fens[at - 1], best)}</p>` : ''}${m.mine && m.reason && g.evals[at].pv.length ? `<p><strong>What it allowed:</strong> ${sanLine(fens[at], g.evals[at].pv)}</p>` : ''}`;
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

function practice(area) {
  const all = puzzles(current()), pool = AREAS[area] ? all.filter((p) => p.areas.includes(area)) : all;
  const due = pool.filter((p) => isDue(S.drills[p.id]));
  // Repeats first, then unseen ones.
  due.sort((a, b) => !!S.drills[b.id] - !!S.drills[a.id]);
  const used = Object.keys(AREAS).filter((k) => all.some((p) => p.areas.includes(k)));
  const top = `<h1>Practice</h1><p class="sub">Positions from your own games where you went wrong. Solved ones come back later, at longer gaps.</p>
    <div class="row"><label>Show<select data-change="area"><option value="">All areas (${all.length})</option>${used.map((k) => `<option value="${k}" ${k === area ? 'selected' : ''}>${AREAS[k].name} (${all.filter((p) => p.areas.includes(k)).length})</option>`).join('')}</select></label></div>`;
  const p = due[0];
  if (!p) { $('main').innerHTML = `${top}<section><h2>${pool.length ? 'Nothing due right now' : 'No positions yet'}</h2><p>${pool.length ? 'You have done every position here. They will come back when it is time to repeat them.' : 'Analyse some games first. Your mistakes become practice positions.'}</p></section>`; return; }
  $('main').innerHTML = `${top}<div class="review"><div><div class="board"></div></div><div>
    <p class="eyebrow">${plural(due.length, 'position')} to do</p><h2>${p.color === 'white' ? 'White' : 'Black'} to move</h2><p>Find a better move than the one you played against ${esc(p.opp)}, ${day(p.endTime)}.</p>
    <form data-form="san" class="row end"><label>Or type a move<input name="san" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="Nf3"></label><button>Play</button></form>
    <div class="note" aria-live="polite"></div><div class="row" id="after"><button data-act="reveal">Show the answer</button></div></div></div>`;
  let tried = false, over = false;
  const c = new Chess(p.fen);
  const reset = () => ground.set({ fen: p.fen, turnColor: p.color, lastMove: undefined, check: c.inCheck(), movable: { free: false, color: p.color, dests: dests(c), events: { after: (a, b) => answer({ from: a, to: b, promotion: 'q' }) } } });
  mount($('.board'), { orientation: p.color, drawable: { enabled: true } }); reset();
  const grade = (ok) => { if (tried) return; tried = true; S.drills[p.id] = schedule(S.drills[p.id], ok); save('drills'); };
  const finish = (h) => {
    over = true; ground.set({ movable: { dests: new Map(), color: undefined } });
    $('.note').innerHTML = `${h}<p><strong>Best line:</strong> ${sanLine(p.fen, p.best)}</p><p><strong>You played</strong> ${p.played}, which dropped your winning chances from ${pct(p.before)} to ${pct(p.before - p.drop)}.${p.reply.length ? ` It allowed ${sanLine(after(p.fen, p.playedUci), p.reply, 5)}.` : ''}</p>`;
    $('#after').innerHTML = `<button class="primary" data-act="next">Next position</button><a class="button" href="#game/${encodeURIComponent(p.game)}|${p.ply}">See the game</a>`;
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
  S.puzzle = null; S.step = null;
  if (!S.profile || (!S.games.length && !S.profile.synced)) { app.innerHTML = welcome(); if (S.profile) { app.querySelector('[name=user]').value = S.profile.user; } bar(); return; }
  const view = { overview, plan, games: () => gamesList(r.arg), settings, practice: () => '', game: () => '' }[r.name] || overview;
  app.innerHTML = shell(view(), r.name === 'game' ? 'games' : r.name); bar();
  if (r.name === 'overview' && S.trend?.length > 1) bindChart(app, 'trend', S.trend);
  if (r.name === 'practice') practice(r.arg);
  if (r.name === 'game') showGame(r.arg);
}
const ACT = {
  sync: () => sync(), older: () => sync(true), analyse: () => analyse(), stop: () => S.job?.ctl.abort(), dismiss: () => { S.note = null; S.bad = false; bar(); },
  startplan: async () => { S.plans[S.profile.timeClass] = { ...buildPlan(current(), { hours: S.profile.hours, timeClass: S.profile.timeClass }), ticks: {} }; await save('plans'); render(); scrollTo(0, 0); },
  newplan: async () => { if (confirm('Replace this plan? Its ticks and starting numbers will be lost.')) { delete S.plans[S.profile.timeClass]; await save('plans'); render(); scrollTo(0, 0); } },
  showmore: () => { S.limit += 40; render(); }, next: () => practice(route().arg), reveal: () => S.reveal(),
  backup: () => download(`chess-coach-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify({ app: 'chess-coach', profile: S.profile, games: S.games, plans: S.plans, drills: S.drills })),
  reset: async () => { if (confirm('Delete all games, analysis and plans saved in this browser?')) { S.job?.ctl.abort(); await db.clear(); location.hash = ''; location.reload(); } },
};
document.addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.act) ACT[b.dataset.act](); else if (b.dataset.step) S.step?.(b.dataset.step); else if (b.dataset.ply) S.jump?.(Number(b.dataset.ply));
});
document.addEventListener('submit', (e) => {
  e.preventDefault();
  if (e.target.dataset.form === 'start') { S.bad = false; start(e.target); }
  if (e.target.dataset.form === 'san') { S.typed(e.target.san.value); e.target.reset(); }
});
document.addEventListener('change', async (e) => {
  const t = e.target, k = t.dataset.change;
  if (t.dataset.tick) { const p = S.plans[S.profile.timeClass], w = Math.floor((Date.now() - p.created) / 6048e5); ((p.ticks ||= {})[w] ||= {})[t.dataset.tick] = t.checked; await save('plans'); const id = t.id; render(); $(`#${id}`)?.focus(); return; }
  if (k === 'timeClass') { S.profile.timeClass = t.value; await save('profile'); if (['game', 'practice'].includes(route().name) && location.hash !== '#overview') go('overview'); else render(); }
  if (k === 'hours') { S.profile.hours = Math.max(1, Math.min(40, Number(t.value) || 3)); await save('profile'); render(); }
  if (k === 'depth') { S.profile.depth = t.value; await save('profile'); }
  if (k === 'area') go(t.value ? `practice/${t.value}` : 'practice');
  if (k === 'pgn' && t.files[0]) { S.bad = false; loadPgn([...t.files]); }
  if (k === 'restore' && t.files[0]) {
    try {
      const d = JSON.parse(await t.files[0].text());
      if (d.app !== 'chess-coach' || !d.profile || !Array.isArray(d.games)) throw 0;
      if (S.games.length && !confirm('Replace everything saved here with this backup?')) return;
      S.job?.ctl.abort(); await db.clear(); await db.putGames(d.games);
      Object.assign(S, { profile: d.profile, games: d.games, plans: d.plans || {}, drills: d.drills || {}, note: 'Backup restored.', bad: false });
      await save('profile'); await save('plans'); await save('drills'); render();
    } catch { S.note = 'That file is not a Chess Coach backup.'; S.bad = true; bar(); }
  }
});
document.addEventListener('keydown', (e) => {
  if (!S.step || /INPUT|SELECT/.test(e.target.tagName) || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
  e.preventDefault(); S.step(e.key === 'ArrowLeft' ? -1 : 1);
});
addEventListener('hashchange', () => { S.note = null; S.bad = false; render(); scrollTo(0, 0); });

(async () => {
  try {
    [S.profile, S.games, S.plans, S.drills] = [await db.get('profile'), await db.allGames(), (await db.get('plans')) || {}, (await db.get('drills')) || {}];
  } catch { S.note = 'This browser is blocking storage, so nothing will be saved. Try a normal window instead of a private one.'; S.bad = true; }
  render();
})();
