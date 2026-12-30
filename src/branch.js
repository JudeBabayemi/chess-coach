// A line of play that leaves a real game at some point. Holds the moves and reviews each one.
import { Chess } from 'chess.js';
import { winChance, moveAccuracy, CUTS } from './judge.js';

const parts = (u) => ({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });

export class Branch {
  /** evaluate(fen) resolves to an engine evaluation, as from Uci.evaluate. */
  constructor(fen, you, evaluate) { Object.assign(this, { start: fen, you, line: [], cur: 0, foe: 'best', evals: new Map(), evaluate }); }
  /** The position after n moves, with the branch's history so repetitions count. */
  at(n = this.cur) { const c = new Chess(this.start); for (const m of this.line.slice(0, n)) c.move(parts(m.uci)); return c; }
  turn(n = this.cur) { return this.at(n).turn() === 'w' ? 'white' : 'black'; }
  /** null while play goes on, else { by, winner } */
  over(n = this.cur) {
    const c = this.at(n);
    if (c.isCheckmate()) return { by: 'Checkmate', winner: c.turn() === 'w' ? 'black' : 'white' };
    if (!c.isDraw()) return null;
    return { by: c.isStalemate() ? 'Stalemate' : c.isInsufficientMaterial() ? 'Not enough pieces to win' : c.isThreefoldRepetition() ? 'Same position three times' : 'Fifty moves without progress', winner: null };
  }
  key(n) { const o = this.over(n); return this.at(n).fen() + (o ? `|${o.by}` : ''); }
  known(n = this.cur) { return this.evals.get(this.key(n)); }
  async judge(n = this.cur) {
    const k = this.key(n), o = this.over(n);
    if (!this.evals.has(k)) {
      const fen = this.at(n).fen();
      this.evals.set(k, o ? (o.winner ? { mate: 0, winner: o.winner, pv: [] } : { cp: 0, pv: [] }) : await this.evaluate(fen));
    }
    return this.evals.get(k);
  }
  /** Plays from the point being viewed; anything after it is dropped. Throws if illegal. */
  push(move) {
    const c = this.at(), m = typeof move === 'string' ? c.move(move, { strict: false }) : c.move(move);
    this.line.length = this.cur;
    this.line.push({ san: m.san, uci: m.from + m.to + (m.promotion || ''), color: m.color === 'w' ? 'white' : 'black', no: Number(m.before.split(' ')[5]) });
    this.cur++;
    return this.line[this.cur - 1];
  }
  /** Back to your previous turn. */
  takeBack() {
    let n = this.cur - 1;
    while (n > 0 && this.turn(n) !== this.you) n--;
    this.cur = Math.max(0, n); this.line.length = this.cur;
  }
  async review(i) {
    const m = this.line[i];
    const [b, a] = [await this.judge(i), await this.judge(i + 1)];
    if (this.line[i] !== m) return null; // taken back meanwhile
    const before = winChance(b, m.color), after = winChance(a, m.color), best = m.uci === b.pv[0];
    const drop = best ? 0 : Math.max(0, before - after);
    m.review = { before, after, drop, better: b.pv, grade: best ? 'best' : drop < 2 ? 'excellent' : drop < CUTS.inaccuracy ? 'good' : drop < CUTS.mistake ? 'inaccuracy' : drop < CUTS.blunder ? 'mistake' : 'blunder' };
    return m.review;
  }
  accuracy() {
    const r = this.line.filter((m) => m.color === this.you && m.review).map((m) => moveAccuracy(m.review.drop));
    return r.length ? r.reduce((a, b) => a + b, 0) / r.length : null;
  }
}
