// Runs Stockfish in background workers, one per game, so the page stays responsive.
import workerSource from 'virtual:stockfish-worker';
import { Uci, evaluateGame } from './uci.js';
import { replay } from './games.js';

let url;
export async function spawnEngine() {
  url ||= URL.createObjectURL(new Blob([workerSource], { type: 'text/javascript' }));
  const w = new Worker(url);
  const e = new Uci((s) => w.postMessage(s));
  w.onmessage = (m) => typeof m.data === 'string' && e.line(m.data);
  w.onerror = (x) => e.fail(new Error(x.message || 'The chess engine stopped.'));
  e.quit = () => { w.terminate(); e.fail(new Error('stopped')); };
  await e.init();
  return e;
}
let single;
export const sharedEngine = () => (single ||= spawnEngine().catch((e) => { single = null; throw e; }));

export async function analyseAll(games, { nodes, onGame, signal }) {
  const queue = [...games];
  const size = Math.min(queue.length, Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1)));
  let failure = null;
  await Promise.all(Array.from({ length: size }, async () => {
    let e;
    try {
      e = await spawnEngine();
      const quit = () => e.quit();
      signal.addEventListener('abort', quit);
      while (queue.length && !signal.aborted) {
        const g = queue.shift();
        let pos;
        try { pos = replay(g.pgn); } catch { await onGame(g, null); continue; }
        const evals = await evaluateGame(e, pos, nodes, () => signal.aborted);
        if (evals) await onGame(g, evals);
      }
    } catch (x) { if (!signal.aborted) failure = x; } finally { e?.quit(); }
  }));
  if (failure && !signal.aborted && queue.length) throw failure;
}
