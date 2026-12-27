// Turns engine evaluations into judged moves: how much each one cost, and why.
import { Chess } from 'chess.js';
import { replay, clocksOf } from './games.js';

export const JUDGE_VERSION = 1;
export const CUTS = { inaccuracy: 5, mistake: 10, blunder: 15 }; // win-chance points lost
const VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

/** Winning chances (0-100) for `color`. Same curve Lichess uses for centipawns. */
export function winChance(e, color) {
  let w;
  if (e.winner) w = e.winner === 'white' ? 100 : 0;
  else if (e.mate !== undefined) w = e.mate > 0 ? 100 : 0;
  else w = 100 / (1 + Math.exp(-0.00368208 * e.cp));
  return color === 'white' ? w : 100 - w;
}
export const moveAccuracy = (drop) => Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * drop) - 3.1669));

function pieceCount(fen) { return (fen.split(' ')[0].match(/[nbrq]/gi) || []).length; }
export function phaseOf(fen, ply) {
  const n = pieceCount(fen);
  if (n <= 6) return 'endgame';
  return ply < 24 && n > 10 ? 'opening' : 'middlegame';
}

/** Net material `color` gains along a line, read at the last quiet moment. */
export function materialSwing(fen, line, color, max = 8) {
  const c = new Chess(fen);
  let net = 0, quiet = 0;
  const side = color[0];
  for (let i = 0; i < Math.min(line.length, max); i++) {
    let m;
    try { m = c.move({ from: line[i].slice(0, 2), to: line[i].slice(2, 4), promotion: line[i][4] }); } catch { break; }
    const forcing = m.captured || m.promotion;
    if (!forcing && !(i && m.before && new Chess(m.before).inCheck())) quiet = net;
    const gain = (m.captured ? VAL[m.captured] : 0) + (m.promotion ? VAL[m.promotion] - 1 : 0);
    net += m.color === side ? gain : -gain;
    if (i === Math.min(line.length, max) - 1 && !forcing) quiet = net;
  }
  return quiet;
}

/** The main reason a costly move was costly. */
export function reasonFor({ fen, after, played, best, next, color }) {
  const sign = color === 'white' ? 1 : -1;
  const mateFor = (e) => (e.mate !== undefined && !e.winner ? Math.sign(e.mate) * sign : 0);
  if (mateFor(next) < 0 && mateFor(best) >= 0) return 'threat';
  if (mateFor(best) > 0) return 'missed';
  const lost = -materialSwing(after, next.pv, color) - (played.captured ? VAL[played.captured] : 0);
  const gain = materialSwing(fen, best.pv, color);
  if (lost >= 2) {
    const reply = next.pv[0];
    const target = new Chess(after).get(reply.slice(2, 4));
    return target && VAL[target.type] >= 3 ? 'hanging' : 'threat';
  }
  if (gain >= 2) return 'missed';
  return 'quiet';
}

/** Compact report for one game, from the player's side. */
export function judgeGame(game, evals) {
  const { moves, fens } = replay(game.pgn);
  const clocks = game.timeClass === 'daily' ? [] : clocksOf(game.pgn);
  const hasClock = clocks.length >= moves.length;
  const mine = game.color === 'white' ? 0 : 1;
  const out = [];
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    const color = i % 2 ? 'black' : 'white';
    const uci = m.from + m.to + (m.promotion || '');
    const before = winChance(evals[i], color);
    const after = winChance(evals[i + 1], color);
    const drop = uci === evals[i].pv[0] ? 0 : Math.max(0, before - after);
    const r = {
      ply: i, san: m.san, uci, mine: i % 2 === mine, before: +before.toFixed(1), after: +after.toFixed(1), drop: +drop.toFixed(1),
      phase: phaseOf(fens[i], i),
      grade: drop >= CUTS.blunder ? 'blunder' : drop >= CUTS.mistake ? 'mistake' : drop >= CUTS.inaccuracy ? 'inaccuracy' : null,
    };
    if (hasClock) {
      const start = i >= 2 ? clocks[i - 2] : game.base;
      r.clock = start;
      r.spent = Math.max(0, +(start + game.inc - clocks[i]).toFixed(1));
    }
    if (r.mine && drop >= CUTS.mistake) {
      r.reason = reasonFor({ fen: fens[i], after: fens[i + 1], played: m, best: evals[i], next: evals[i + 1], color });
      r.fen = fens[i];
      r.best = evals[i].pv;
      r.reply = evals[i + 1].pv;
    }
    out.push(r);
  }
  const my = out.filter((r) => r.mine);
  return {
    v: JUDGE_VERSION, moves: out, hasClock,
    accuracy: my.length ? +(my.reduce((s, r) => s + moveAccuracy(r.drop), 0) / my.length).toFixed(1) : null,
  };
}
