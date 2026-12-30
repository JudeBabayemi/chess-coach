import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fromApi, fromPgnFile, openingFrom, parseTimeControl, timeClassOf, clocksOf, replay } from '../src/games.js';
import { winChance, materialSwing, judgeGame } from '../src/judge.js';
import { weaknesses, buildPlan, planProgress, schedule, isDue, puzzles, openings, nextToAnalyse, clockUse } from '../src/insights.js';
import { Uci, evaluateGame } from '../src/uci.js';
import { change, clockCurve, lossParts, bubbles } from '../src/green.js';
import { Branch } from '../src/branch.js';
import { mergeProgress, mergeGames, pieceOf, pack, unpack } from '../src/cloud.js';
import { importGames } from '../src/chesscom.js';

export async function nodeEngine() {
  const p = spawn(process.execPath, ['node_modules/stockfish/bin/stockfish-19-lite-single.js']);
  const u = new Uci((s) => p.stdin.write(s + '\n'));
  createInterface({ input: p.stdout }).on('line', (l) => u.line(l));
  await u.init();
  return { u, stop: () => p.kill() };
}

const PGN = `[Event "Live Chess"]
[Site "Chess.com"]
[Date "2026.11.02"]
[White "Me"]
[Black "Rival"]
[Result "0-1"]
[ECOUrl "https://www.chess.com/openings/Kings-Pawn-Opening-Wayward-Queen-Attack-2...Nc6"]
[UTCDate "2026.11.02"]
[UTCTime "10:00:00"]
[WhiteElo "1000"]
[BlackElo "1010"]
[TimeControl "600"]
[Termination "Rival won by resignation"]
[Link "https://www.chess.com/game/live/1"]

1. e4 {[%clk 0:09:58]} 1... e5 {[%clk 0:09:57]} 2. Qh5 {[%clk 0:09:50]} 2... Nc6 {[%clk 0:09:50]} 3. Qxf7+ {[%clk 0:09:49.5]} 3... Kxf7 {[%clk 0:09:45]} 0-1`;

test('PGN import reads side, result, clocks and opening', () => {
  const [g] = fromPgnFile('me', PGN);
  assert.equal(g.color, 'white'); assert.equal(g.result, 'loss'); assert.equal(g.how, 'resigned');
  assert.equal(g.timeClass, 'rapid'); assert.equal(g.family, 'Kings Pawn Opening');
  assert.deepEqual(clocksOf(PGN).slice(0, 5), [598, 597, 590, 590, 589.5]);
  assert.equal(fromPgnFile('stranger', PGN).length, 0);
});
test('time controls', () => {
  assert.equal(timeClassOf(parseTimeControl('60')), 'bullet');
  assert.equal(timeClassOf(parseTimeControl('180+2')), 'blitz');
  assert.equal(timeClassOf(parseTimeControl('600')), 'rapid');
  assert.equal(timeClassOf(parseTimeControl('1/86400')), 'daily');
});
test('opening names', () => {
  assert.deepEqual(openingFrom({ ECOUrl: 'https://www.chess.com/openings/Sicilian-Defense-Open-Najdorf-Variation-6.Be2' }), { opening: 'Sicilian Defense Open Najdorf Variation', family: 'Sicilian Defense' });
  assert.equal(openingFrom({ ECOUrl: 'x/Queens-Gambit-Declined-3.Nc3' }).family, 'Queens Gambit Declined');
  assert.equal(openingFrom({}).family, 'Unknown opening');
});
test('API records: results, and variants skipped', () => {
  const g = { rules: 'chess', pgn: PGN, url: 'u', time_control: '600', time_class: 'rapid', end_time: 1, rated: true, white: { username: 'Me', rating: 1, result: 'timeout' }, black: { username: 'Rival', rating: 2, result: 'win' } };
  assert.equal(fromApi('ME', g).result, 'loss'); assert.equal(fromApi('rival', g).result, 'win'); assert.equal(fromApi('rival', g).how, 'timeout');
  assert.equal(fromApi('me', { ...g, white: { ...g.white, result: 'repetition' }, black: { ...g.black, result: 'repetition' } }).result, 'draw');
  assert.equal(fromApi('me', { ...g, rules: 'chess960' }), null);
});
test('import goes newest first, skips finished months, stops at the limit', async () => {
  const seen = [];
  const A = (m) => `https://api.chess.com/pub/player/me/games/2020/${m}`;
  const game = (id) => ({ rules: 'chess', pgn: PGN, url: id, time_control: '600', end_time: 1, white: { username: 'Me', result: 'win' }, black: { username: 'R', result: 'resigned' } });
  const real = globalThis.fetch;
  globalThis.fetch = async (u) => { seen.push(u); return { ok: true, status: 200, json: async () => (u.endsWith('archives') ? { archives: [A('01'), A('02'), A('03')] } : { games: [game(u + 'a'), game(u + 'b')] }) }; };
  try {
    const r = await importGames('Me', { months: { [A('03')]: true }, enough: 2, older: true });
    assert.deepEqual(seen.slice(1), [A('02')]); assert.equal(r.games.length, 2); assert.equal(r.more, true); assert.ok(r.months[A('02')]);
    seen.length = 0;
    const s = await importGames('Me', { months: { [A('02')]: true } });
    assert.deepEqual(seen.slice(1), [A('03')]); assert.equal(s.more, true);
    // A month that fails partway keeps the games already fetched.
    const inner = globalThis.fetch;
    globalThis.fetch = async (u) => (u === A('02') ? { ok: false, status: 500 } : inner(u));
    const part = await importGames('Me', {});
    assert.equal(part.games.length, 2); assert.equal(part.partial, true); assert.equal(part.more, true); assert.ok(!part.months[A('02')]);
  } finally { globalThis.fetch = real; }
});
test('win chance is symmetric and handles mates', () => {
  assert.equal(winChance({ cp: 0 }, 'white'), 50);
  assert.equal(winChance({ mate: -3 }, 'black'), 100);
  assert.equal(winChance({ mate: 0, winner: 'white' }, 'white'), 100);
  assert.ok(Math.abs(winChance({ cp: 200 }, 'white') + winChance({ cp: 200 }, 'black') - 100) < 1e-9);
});
test('material swing ignores even trades', () => {
  const fen = '4k3/8/8/3p4/4P3/8/8/4K3 w - - 0 1';
  assert.equal(materialSwing(fen, ['e4d5', 'e8d7', 'e1d2'], 'white'), 1);
  const trade = '3rk3/8/8/8/8/8/8/3RK3 w - - 0 1';
  assert.equal(materialSwing(trade, ['d1d8', 'e8d8', 'e1d2'], 'white'), 0);
});
test('Stockfish judges a queen giveaway as a hanging-piece blunder', async () => {
  const e = await nodeEngine();
  try {
    const [g] = fromPgnFile('me', PGN);
    g.report = judgeGame(g, await evaluateGame(e.u, replay(g.pgn), 50000));
    const m = g.report.moves[4];
    assert.equal(m.san, 'Qxf7+'); assert.equal(m.grade, 'blunder'); assert.equal(m.reason, 'hanging'); assert.equal(m.phase, 'opening');
    assert.equal(m.clock, 590); assert.equal(m.spent, 0.5);
    const top = weaknesses([g]).filter((w) => w.count).map((w) => w.key).sort();
    assert.deepEqual(top, ['hanging', 'opening', 'rushed']);
    assert.equal(puzzles([g]).length, 1);
    // Mate on the board must be scored for the winner.
    const mate = fromPgnFile('me', PGN.replace(/1\. e4[\s\S]*/, '1. f3 e5 2. g4 Qh4# 0-1'))[0];
    const r = judgeGame(mate, await evaluateGame(e.u, replay(mate.pgn), 50000));
    assert.equal(r.moves[3].drop, 0); assert.equal(r.moves[2].reason, 'threat');
  } finally { e.stop(); }
});
const fake = (i, extra = {}) => ({ id: 'g' + i, color: 'white', result: i % 2 ? 'win' : 'loss', how: 'resigned', family: 'X', base: 600, timeClass: 'rapid', endTime: 1000 + i, report: { accuracy: 80, moves: [{ ply: 40, mine: true, reason: 'hanging', phase: 'middlegame', drop: 30, before: 60, after: 30, grade: 'blunder', best: ['a2a3'], reply: [], ...extra }] } });
test('plan needs enough games, ranks by cost and fits the time available', () => {
  assert.equal(buildPlan([fake(1)]), null);
  const games = Array.from({ length: 12 }, (_, i) => fake(i));
  const p = buildPlan(games, { hours: 4, now: 5000 });
  assert.equal(p.focus[0].key, 'hanging'); assert.equal(p.focus[0].baseline, 1); assert.equal(p.focus[0].target, 0.75);
  const mins = p.tasks.reduce((s, t) => s + t.minutes, 0);
  assert.ok(Math.abs(mins - 240) <= 15, String(mins));
  assert.equal(planProgress(p, games).games, 0);
  assert.equal(planProgress(p, [...games, { ...fake(99), endTime: 9000 }]).focus[0].now, 1);
});
test('repetition schedule', () => {
  const a = schedule(null, true, 0); assert.equal(a.due, 864e5); assert.equal(isDue(a, 1), false);
  assert.equal(schedule(a, true, 0).due, 3 * 864e5); assert.equal(schedule(a, false, 0).box, 0); assert.equal(isDue(undefined), true);
});
test('openings compare with rating expectation', () => {
  const o = openings(Array.from({ length: 6 }, (_, i) => ({ ...fake(0), id: i, myRating: 1000, oppRating: 1000 })))[0];
  assert.equal(o.expected, 0.5); assert.equal(o.score, 0); assert.ok(o.gap > 0.2);
});
test('all live: even analysis order and a like-for-like baseline', () => {
  const mk = (i, timeClass, report) => ({ ...fake(i), id: timeClass + i, timeClass, ...(report ? {} : { report: undefined }) });
  const open = [...Array.from({ length: 60 }, (_, i) => mk(i, 'blitz')), ...Array.from({ length: 5 }, (_, i) => mk(i, 'bullet')), mk(1, 'daily')];
  const next = nextToAnalyse(open, 'live');
  assert.equal(next.filter((g) => g.timeClass === 'blitz').length, 20); assert.equal(next.filter((g) => g.timeClass === 'bullet').length, 5);
  assert.equal(next.some((g) => g.timeClass === 'daily'), false); assert.equal(next[0].id, 'blitz59');
  // Bullet has a mistake every game, rapid none: a rapid-only stretch must be compared with rapid.
  const clean = (i) => { const g = mk(i, 'rapid', true); g.report = { accuracy: 95, moves: [] }; return g; };
  const base = [...Array.from({ length: 6 }, (_, i) => mk(i, 'bullet', true)), ...Array.from({ length: 6 }, (_, i) => clean(i))];
  const p = buildPlan(base, { timeClass: 'live', now: 5000 });
  assert.equal(p.focus[0].baseline, 0.5);
  assert.equal(planProgress(p, [...base, { ...clean(50), endTime: 9000 }]).focus[0].baseline, 0);
  assert.equal(planProgress(p, [...base, { ...mk(51, 'bullet', true), endTime: 9000 }]).focus[0].baseline, 1);
});
test('clock use reads both sides after 20 moves', () => {
  const pgn = Array.from({ length: 40 }, (_, i) => `x {[%clk 0:0${i % 2 ? 4 : 2}:00]}`).join(' ');
  const u = clockUse([{ pgn, color: 'white', base: 300, result: 'loss', how: 'timeout' }, { pgn: '', color: 'black', base: 300, result: 'loss', how: 'resigned' }]);
  assert.deepEqual(u, { losses: 2, onTime: 1, n: 1, mine: 0.4, theirs: 0.8 });
});
test('green look numbers', () => {
  const D = 864e5, now = 100 * D, mk = (n, ago, v) => Array.from({ length: n }, () => ({ endTime: now - ago * D, v }));
  const pick = (l) => ({ n: l.length, v: l.reduce((a, g) => a + g.v, 0) / (l.length || 1) });
  assert.equal(change([...mk(30, 5, 60), ...mk(5, 40, 50)], pick, now), null);
  assert.deepEqual(change([...mk(30, 5, 60), ...mk(30, 40, 50)], pick, now), { now: 60, was: 50, diff: 10, clear: false });
  assert.equal(change([...mk(900, 5, 60), ...mk(900, 40, 50)], pick, now).clear, true);
  const pgn = Array.from({ length: 10 }, (_, i) => `[%clk 0:0${i % 2 ? 4 : 2}:00]`).join(' ');
  const c = clockCurve(Array.from({ length: 10 }, () => ({ pgn, color: 'black', base: 300, timeClass: 'blitz' })));
  assert.deepEqual(c, [{ move: 5, n: 10, mine: 80, theirs: 40 }]);
  assert.deepEqual(lossParts([{ result: 'loss', how: 'timeout' }, { result: 'loss', how: 'timeout' }, { result: 'loss', how: 'abandoned' }, { result: 'win', how: 'timeout' }]), [{ name: 'Out of time', v: 2 }, { name: 'Other', v: 1 }]);
  assert.equal((bubbles([{ name: 'a', v: 9, text: '9' }, { name: 'b', v: 1, text: '1' }]).match(/<circle/g) || []).length, 2);
});
test('branch: play, review, take back, and endings', async () => {
  const e = await nodeEngine();
  try {
    // White can mate with Ra8; Ra7 lets it slip.
    const b = new Branch('6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 30', 'white', (f) => e.u.evaluate(f, 30000));
    b.push('Ra7'); const slip = await b.review(0);
    assert.equal(b.line[0].no, 30); assert.equal(slip.better[0], 'a1a8'); assert.notEqual(slip.grade, 'best');
    b.push('h6'); await b.review(1); assert.equal(b.turn(), 'white');
    b.takeBack(); assert.equal(b.cur, 0); assert.equal(b.line.length, 0);
    b.push({ from: 'a1', to: 'a8', promotion: 'q' }); const ok = await b.review(0);
    assert.equal(ok.grade, 'best'); assert.equal(ok.after, 100); assert.deepEqual(b.over(), { by: 'Checkmate', winner: 'white' }); assert.ok(b.accuracy() > 99);
    b.cur = 0; assert.equal(b.over(), null); assert.throws(() => b.push('Ke5')); assert.equal(b.line.length, 1);
    b.push('h3'); assert.equal(b.line.length, 1);
    // Shuffling back and forth is a draw by repetition.
    const d = new Branch('6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1', 'white', (f) => e.u.evaluate(f, 1000));
    for (const m of ['Kf1', 'Kf8', 'Kg1', 'Kg8', 'Kf1', 'Kf8', 'Kg1', 'Kg8']) d.push(m);
    assert.equal(d.over().by, 'Same position three times'); assert.equal((await d.judge()).cp, 0);
    assert.match(await e.u.bestMove('6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1', 5000), /^a1a8/);
  } finally { e.stop(); }
});
test('two devices merge the same way round', () => {
  const base = { created: 100, ticks: { 0: { a: true } }, tickAt: { '0|a': 5 } };
  const a = { profile: { user: 'x', hours: 3, edited: 1, synced: 5, more: true, months: { m1: true } }, plans: { live: base }, drills: { p: { box: 2, last: 10 }, q: { box: 1, last: 3 } } };
  const b = { profile: { user: 'x', hours: 7, edited: 9, synced: 2, more: false, months: { m2: true }, gone: { rapid: 50 } }, plans: { live: { created: 100, ticks: { 0: { a: false, b: true } }, tickAt: { '0|a': 9, '0|b': 6 } }, rapid: { created: 40 } }, drills: { p: { box: 0, last: 20 } } };
  const m = mergeProgress(a, b);
  assert.deepEqual(JSON.parse(JSON.stringify(m)), JSON.parse(JSON.stringify(mergeProgress(b, a))));
  assert.equal(m.profile.hours, 7); assert.equal(m.profile.more, true); assert.deepEqual(m.profile.months, { m1: true, m2: true });
  assert.deepEqual(m.plans.live.ticks[0], { a: false, b: true }); assert.equal(m.plans.rapid, undefined);
  assert.equal(m.drills.p.last, 20); assert.equal(m.drills.q.last, 3);
  const old = { ...a, profile: { ...a.profile, epoch: 99 }, drills: {} };
  assert.deepEqual(mergeProgress(old, b).drills, {}); assert.deepEqual(mergeProgress(b, old).drills, {});
});
test('games merge without losing analysis', async () => {
  const mk = (id, x) => ({ id, endTime: Date.UTC(2026, 11, 9), ...x });
  const l = [mk('1'), mk('2', { evals: [{ cp: 1 }], report: 'r' }), mk('3', { broken: true })];
  const c = mergeGames(l, [mk('1', { evals: [{ cp: 5 }], report: 's' }), mk('2'), mk('3'), mk('4')]);
  assert.deepEqual(c.map((g) => g.id), ['1', '4']); assert.equal(l[0].report, 's'); assert.equal(l[1].report, 'r'); assert.equal(l.length, 4);
  assert.equal(pieceOf(l[0]), 'games-2026-12-1'); assert.deepEqual(await unpack(await pack({ é: '♞' })), { é: '♞' });
});
