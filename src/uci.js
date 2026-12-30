// Minimal UCI client. `post` sends a line to Stockfish; feed its output to `line`.
export class Uci {
  constructor(post) { this.post = post; this.waiters = []; this.chain = Promise.resolve(); }
  line(s) {
    const w = this.waiters[0];
    if (!w) return;
    if (w.on) w.on(s);
    if (s.startsWith(w.until)) { this.waiters.shift(); w.ok(s); }
  }
  fail(err) { this.dead = err; for (const w of this.waiters.splice(0)) w.no(err); }
  ask(cmd, until, on) {
    if (this.dead) return Promise.reject(this.dead);
    return new Promise((ok, no) => { this.waiters.push({ until, on, ok, no }); this.post(cmd); });
  }
  async init() { await this.ask('uci', 'uciok'); this.post('setoption name Hash value 32'); await this.ask('isready', 'readyok'); }
  newGame() { this.post('ucinewgame'); return this.ask('isready', 'readyok'); }
  /** Just the move the engine would play, at whatever strength it is set to. */
  bestMove(fen, nodes) {
    const p = this.chain.then(async () => { this.post(`position fen ${fen}`); const m = (await this.ask(`go nodes ${nodes}`, 'bestmove')).split(' ')[1]; return m === '(none)' ? null : m; });
    this.chain = p.catch(() => {});
    return p;
  }
  /** Evaluation from White's point of view: { cp } or { mate }, plus the best line. */
  evaluate(fen, nodes) {
    const run = async () => {
      let last = null;
      this.post(`position fen ${fen}`);
      await this.ask(`go nodes ${nodes}`, 'bestmove', (s) => {
        const m = s.match(/ score (cp|mate) (-?\d+)(?! (?:upper|lower)bound).* pv (.+)/);
        if (m && !/bound/.test(s)) last = m;
      });
      if (!last) return { cp: 0, pv: [] };
      const v = Number(last[2]) * (fen.split(' ')[1] === 'w' ? 1 : -1);
      return { [last[1]]: v, pv: last[3].trim().split(' ').slice(0, 10) };
    };
    const p = this.chain.then(run);
    this.chain = p.catch(() => {});
    return p;
  }
}

export async function evaluateGame(engine, { fens, over }, nodes, stop = () => false) {
  await engine.newGame();
  const evals = [];
  for (let i = 0; i < fens.length; i++) {
    if (stop()) return null;
    if (i === fens.length - 1 && over) {
      // Mated side is to move; the sign says who won.
      evals.push(over === 'mate' ? { mate: 0, winner: fens[i].split(' ')[1] === 'w' ? 'black' : 'white', pv: [] } : { cp: 0, pv: [] });
    } else evals.push(await engine.evaluate(fens[i], nodes));
  }
  return evals;
}
