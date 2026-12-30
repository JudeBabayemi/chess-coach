// Patterns across many games, and the plan built from them. Pure functions, no browser needed.
import { clocksOf } from './games.js';

/** Every weakness is measured in the same unit: win-chance points lost per game. */
export const AREAS = {
  hanging: {
    name: 'Leaving pieces hanging', unit: 'pieces left loose',
    what: 'Moves after which your opponent could simply win a piece.',
    habit: 'Before every move, ask: what can they capture after this?',
    study: ['Blunder check drill', 'Open one of your recent losses. At each of your moves, name every piece of yours that is undefended before you look at the move you played.'],
    puzzles: true,
  },
  threat: {
    name: "Missing your opponent's threats", unit: 'threats missed',
    what: 'Moves that allowed a winning tactic or a mating attack.',
    habit: 'After each opponent move, name what it threatens before looking at your own ideas.',
    study: ['Defensive tactics', 'Solve puzzles on forks, pins and mating patterns from the defending side: find the threat first, then the move that stops it.'],
    puzzles: true,
  },
  missed: {
    name: 'Missing your own tactics', unit: 'tactics missed',
    what: 'Positions where a winning tactic or mate was available and you played something else.',
    habit: 'On every move, look at checks, captures and threats first.',
    study: ['Tactics sets', 'Do 15 to 20 puzzles at a level where you solve about three in four. Accuracy matters more than speed.'],
    puzzles: true,
  },
  quiet: {
    name: 'Middlegame decisions', unit: 'costly quiet moves',
    what: 'Middlegame moves that lost ground without losing material straight away.',
    habit: 'With no tactics on the board, find your worst-placed piece and improve it.',
    study: ['Annotated game', 'Play through one annotated master game in an opening you use. Pause at each middlegame move and guess the plan first.'],
    puzzles: true,
  },
  opening: {
    name: 'Opening play', unit: 'opening mistakes',
    what: 'Costly moves in roughly the first 12 moves.',
    habit: 'Finish development and castle before starting an attack.',
    study: ['Repair one opening', 'Take the weakest opening below, find where you usually leave known moves, and learn one reliable set-up from there.'],
    puzzles: true,
  },
  endgame: {
    name: 'Endgames', unit: 'endgame mistakes',
    what: 'Costly moves once most pieces were off the board.',
    habit: 'When pieces come off, activate your king.',
    study: ['Core endgames', 'Practise king and pawn endings, then basic rook endings (Lucena and Philidor), against an engine until you can win or hold them each time.'],
    puzzles: true,
  },
  winning: {
    name: 'Converting winning positions', unit: 'slips when winning',
    what: 'Ground given up from clearly winning positions, in games you did not win.',
    habit: 'When winning, trade pieces and stop counterplay before going for more.',
    study: ['Win it again', 'Open a winning position you let slip, choose Play it out, and beat the computer from there twice in a row.'],
    puzzles: true,
  },
  clock: {
    name: 'Time trouble', unit: 'mistakes in time trouble',
    what: 'Ground lost with under a tenth of your time left, including positions lost on time.',
    habit: "Every five moves, compare clocks. If you are behind, play the next simple move straight away.",
    study: ['Clock review', 'In your last three losses on time, find the longest thinks between moves 10 and 25. Decide which ones deserved it.'],
    puzzles: false,
  },
  rushed: {
    name: 'Moving too fast', unit: 'rushed mistakes',
    what: 'Mistakes played almost instantly while you still had plenty of time.',
    habit: 'After choosing a move, take one more look at the whole board before you play it.',
    study: ['Slow solving', 'Solve 10 hard puzzles with no time limit. Write down the full line before you touch a piece.'],
    puzzles: true,
  },
};

export const inTimeTrouble = (g, m) => m.clock !== undefined && m.clock <= Math.max(10, g.base * 0.1);
const rushed = (g, m) => m.spent !== undefined && m.spent <= Math.max(1, g.base * 0.005) && m.clock > g.base * 0.4;

export function areasOfMove(g, m) {
  if (!m.mine || !m.reason) return [];
  const a = [];
  if (m.reason !== 'quiet') a.push(m.reason);
  else if (m.phase === 'middlegame') a.push('quiet');
  if (m.phase !== 'middlegame') a.push(m.phase);
  if (m.before >= 80 && g.result !== 'win') a.push('winning');
  if (inTimeTrouble(g, m)) a.push('clock');
  else if (rushed(g, m)) a.push('rushed');
  return a;
}

/** 'live' covers the three real-time controls together. */
export const LIVE = ['rapid', 'blitz', 'bullet'];
export const inClass = (g, tc) => (tc === 'live' ? LIVE.includes(g.timeClass) : g.timeClass === tc);

/** Which games to analyse next: newest first, and evenly across controls for 'live'. */
export function nextToAnalyse(games, tc, extra = 50) {
  const open = (g) => !g.report && !g.broken;
  const lists = (tc === 'live' ? LIVE : [tc]).map((c) => games.filter((g) => g.timeClass === c).sort((a, b) => b.endTime - a.endTime));
  const newest = tc === 'live' ? 20 : 50;
  const zip = (ls) => Array.from({ length: Math.max(0, ...ls.map((l) => l.length)) }, (_, i) => ls.map((l) => l[i]).filter(Boolean)).flat();
  const first = zip(lists.map((l) => l.slice(0, newest).filter(open)));
  return first.length ? first : zip(lists.map((l) => l.filter(open))).slice(0, extra);
}

const byTime = (a, b) => a.endTime - b.endTime;
const points = (g) => (g.result === 'win' ? 1 : g.result === 'draw' ? 0.5 : 0);
const avg = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);

export function weaknesses(games) {
  const done = games.filter((g) => g.report);
  const t = Object.fromEntries(Object.keys(AREAS).map((k) => [k, { key: k, count: 0, cost: 0, games: new Set(), examples: [], flagged: 0 }]));
  for (const g of done) {
    for (const m of g.report.moves) {
      for (const k of areasOfMove(g, m)) {
        t[k].count++; t[k].cost += m.drop; t[k].games.add(g.id);
        t[k].examples.push({ id: g.id, ply: m.ply, drop: m.drop });
      }
    }
    if (g.result === 'loss' && g.how === 'timeout' && g.timeClass !== 'daily') {
      const last = g.report.moves.at(-1);
      if (last) {
        const held = last.mine ? last.after : 100 - last.after;
        t.clock.cost += held; t.clock.flagged++; t.clock.games.add(g.id);
        t.clock.examples.push({ id: g.id, ply: last.ply, drop: held });
      }
    }
  }
  const n = done.length || 1;
  return Object.values(t).map((x) => ({
    ...x, games: x.games.size, costPerGame: x.cost / n, perGame: (x.count + x.flagged) / n,
    examples: x.examples.sort((a, b) => b.drop - a.drop).slice(0, 5),
  })).sort((a, b) => b.costPerGame - a.costPerGame);
}

export function openings(games) {
  const t = {};
  for (const g of games) {
    const k = `${g.color}|${g.family}`;
    const o = (t[k] ||= { color: g.color, family: g.family, n: 0, w: 0, d: 0, l: 0, exp: 0, rated: 0, ratedPts: 0, exits: [] });
    o.n++; o[g.result[0]]++;
    if (g.myRating && g.oppRating) { o.rated++; o.ratedPts += points(g); o.exp += 1 / (1 + 10 ** ((g.oppRating - g.myRating) / 400)); }
    const at = g.report?.moves[Math.min(24, g.report.moves.length - 1)];
    if (at) o.exits.push(at.mine ? at.before : 100 - at.before);
  }
  return Object.values(t).map((o) => ({
    ...o, score: (o.w + o.d / 2) / o.n, expected: o.rated ? o.exp / o.rated : 0.5, exit: avg(o.exits),
    // Points below expectation, shrunk so that tiny samples do not dominate.
    gap: o.rated ? ((o.exp - o.ratedPts) / o.rated) * (o.n / (o.n + 5)) : (0.5 - (o.w + o.d / 2) / o.n) * (o.n / (o.n + 5)),
  })).sort((a, b) => b.n - a.n);
}
export const weakestOpening = (games) =>
  openings(games).filter((o) => o.n >= 5 && o.gap > 0.03 && o.family !== 'Unknown opening').sort((a, b) => b.gap - a.gap)[0] || null;

export function summary(games) {
  const done = games.filter((g) => g.report);
  const winning = done.filter((g) => {
    const v = g.report.moves.filter((m) => m.mine).map((m) => m.after);
    return v.some((x, i) => x >= 85 && v[i + 1] >= 85) || (v.at(-1) >= 85);
  });
  const phases = {};
  for (const g of done) for (const m of g.report.moves) if (m.mine) {
    const p = (phases[m.phase] ||= { moves: 0, cost: 0 });
    p.moves++; p.cost += m.drop;
  }
  return {
    n: games.length, analysed: done.length, score: avg(games.map(points)),
    w: games.filter((g) => g.result === 'win').length, d: games.filter((g) => g.result === 'draw').length, l: games.filter((g) => g.result === 'loss').length,
    rating: [...games].sort(byTime).at(-1)?.myRating ?? null,
    accuracy: avg(done.map((g) => g.report.accuracy).filter((x) => x !== null)),
    blunders: avg(done.map((g) => g.report.moves.filter((m) => m.mine && m.grade === 'blunder').length)),
    winning: winning.length, converted: winning.filter((g) => g.result === 'win').length, phases,
  };
}

/** Rolling averages, so one bad evening does not look like a trend. */
export function trend(games, window = 10) {
  const done = games.filter((g) => g.report && g.report.accuracy !== null).sort(byTime);
  if (done.length < window) return [];
  return done.slice(window - 1).map((g, i) => ({ t: g.endTime, n: i + window, v: avg(done.slice(i, i + window).map((x) => x.report.accuracy)) }));
}

const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : null; };
const at20 = new WeakMap();
/** Clock use across every imported game; no engine needed. Shares are of the starting time. */
export function clockUse(games) {
  const lost = games.filter((g) => g.result === 'loss');
  const pairs = games.map((g) => {
    if (!at20.has(g)) {
      const c = clocksOf(g.pgn), me = g.color === 'white' ? 38 : 39, opp = 77 - me;
      at20.set(g, g.base && c[me] !== undefined && c[opp] !== undefined ? [c[me] / g.base, c[opp] / g.base] : null);
    }
    return at20.get(g);
  }).filter(Boolean);
  return { losses: lost.length, onTime: lost.filter((g) => g.how === 'timeout').length, n: pairs.length, mine: median(pairs.map((p) => p[0])), theirs: median(pairs.map((p) => p[1])) };
}

export const MIN_GAMES = 10;

export function buildPlan(games, { hours = 3, timeClass = 'rapid', now = Date.now() } = {}) {
  const done = games.filter((g) => g.report);
  if (done.length < MIN_GAMES) return null;
  const all = weaknesses(games);
  const focus = all.filter((w) => w.games >= 3 && w.costPerGame > 0).slice(0, 3);
  if (!focus.length) return null;
  const opening = weakestOpening(games);
  const total = Math.max(60, Math.round(hours * 60));
  // Playing 30%, reviewing 15%, the rest on the focus areas, most on the first.
  const weights = [0.5, 0.3, 0.2].slice(0, focus.length);
  const sum = weights.reduce((a, b) => a + b, 0);
  const round5 = (x) => Math.max(5, Math.round(x / 5) * 5);
  const tasks = [];
  let spare = 0; // time an area cannot use well as study goes to playing
  focus.forEach((f, i) => {
    const a = AREAS[f.key];
    const mins = (total * 0.55 * weights[i]) / sum;
    const drill = a.puzzles && f.count >= 1;
    if (drill) tasks.push({ id: `drill-${f.key}`, area: f.key, minutes: round5(mins / 2), title: `Practise your own positions: ${a.name.toLowerCase()}`, detail: 'Solve positions from your games where this went wrong.', go: `practice/${f.key}` });
    let [title, detail] = a.study;
    if (f.key === 'opening' && opening) { title = `Repair the ${opening.family} as ${opening.color === 'white' ? 'White' : 'Black'}`; detail = `You scored ${Math.round(opening.score * 100)}% over ${opening.n} games. Find where you usually go wrong and learn one reliable set-up.`; }
    tasks.push({ id: `study-${f.key}`, area: f.key, minutes: round5(drill ? mins / 2 : Math.min(mins, 30)), title, detail });
    if (!drill) spare += Math.max(0, mins - 30);
  });
  const clocky = focus.some((f) => f.key === 'clock');
  const slow = ['bullet', 'blitz', 'live'].includes(timeClass);
  tasks.push({ id: 'play', minutes: round5(total * 0.3 + spare), title: slow ? (timeClass === 'live' ? 'Play mostly rapid' : 'Play slower games') : timeClass === 'daily' ? 'Play your daily games' : 'Play focused games', detail: `${slow ? `Use 10 minutes or more per side, so there is time to practise the new habit. ${clocky ? 'When you play blitz, pick a control with an increment, such as 5+5. ' : ''}` : ''}Keep one habit in mind. ${AREAS[focus[0].key].habit}` });
  tasks.push({ id: 'review', minutes: round5(total * 0.15), title: 'Review your losses', detail: 'Sync, then find the turning point of each loss yourself before you look at the engine.', go: 'games/loss' });
  const classes = LIVE.filter((c) => timeClass === 'live' && done.some((g) => g.timeClass === c));
  const split = Object.fromEntries(classes.map((c) => [c, Object.fromEntries(weaknesses(done.filter((g) => g.timeClass === c)).map((w) => [w.key, w.perGame]))]));
  return {
    split, created: now, hours, timeClass, basedOn: done.length,
    focus: focus.map((f) => ({ key: f.key, baseline: f.perGame, target: f.perGame * 0.75, count: f.count + f.flagged, cost: f.costPerGame })),
    opening: opening && { family: opening.family, color: opening.color, n: opening.n, score: opening.score },
    baselineAccuracy: summary(games).accuracy, tasks,
  };
}

export function planProgress(plan, games) {
  const since = games.filter((g) => g.report && g.endTime > plan.created && inClass(g, plan.timeClass));
  const now = Object.fromEntries(weaknesses(since).map((w) => [w.key, w.perGame]));
  // Faster games have more mistakes, so compare with the same mix of time controls.
  const start = (f) => (since.length && since.every((g) => plan.split?.[g.timeClass]) ? avg(since.map((g) => plan.split[g.timeClass][f.key])) : f.baseline);
  return { games: since.length, enough: since.length >= MIN_GAMES, focus: plan.focus.map((f) => ({ ...f, baseline: start(f), target: start(f) * 0.75, now: since.length ? now[f.key] : null })) };
}

/** Practice positions: your costly moves from positions that were still worth playing. */
export function puzzles(games) {
  const out = [];
  for (const g of games) {
    if (!g.report) continue;
    for (const m of g.report.moves) {
      if (!m.reason || m.before < 30 || !m.best.length) continue;
      out.push({ id: `${g.id}#${m.ply}`, game: g.id, fen: m.fen, color: g.color, best: m.best, before: m.before, played: m.san, playedUci: m.uci, reply: m.reply, drop: m.drop, areas: areasOfMove(g, m), opp: g.opp, endTime: g.endTime, ply: m.ply });
    }
  }
  return out.sort((a, b) => b.endTime - a.endTime || b.drop - a.drop);
}

const GAPS = [0, 1, 3, 7, 21, 60]; // days until a solved position comes back
export function schedule(prev, solved, now = Date.now()) {
  const box = solved ? Math.min((prev?.box ?? 0) + 1, GAPS.length - 1) : 0;
  return { box, due: now + (solved ? GAPS[box] * 864e5 : 6e5), last: now };
}
export const isDue = (s, now = Date.now()) => !s || s.due <= now;
