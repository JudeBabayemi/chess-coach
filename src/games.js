// Turning chess.com data (API JSON or PGN text) into plain game records.
import { Chess } from 'chess.js';

const DRAWS = new Set(['agreed', 'repetition', 'stalemate', 'insufficient', '50move', 'timevsinsufficient']);

export function headersOf(pgn) {
  const h = {};
  for (const m of pgn.matchAll(/^\[(\w+)\s+"((?:[^"\\]|\\.)*)"\]/gm)) h[m[1]] = m[2];
  return h;
}

export function parseTimeControl(tc = '') {
  if (tc.includes('/')) return { base: Number(tc.split('/')[1]) || 86400, inc: 0, daily: true };
  const [b, i] = tc.split('+').map(Number);
  return { base: b || 0, inc: i || 0, daily: false };
}

export function timeClassOf({ base, inc, daily }) {
  if (daily) return 'daily';
  const est = base + 40 * inc;
  return est < 180 ? 'bullet' : est < 600 ? 'blitz' : 'rapid';
}

export function openingFrom(h) {
  let name = '';
  if (h.ECOUrl) name = decodeURIComponent(h.ECOUrl.split('/').pop()).replace(/-/g, ' ');
  else if (h.Opening) name = h.Opening;
  name = name.replace(/\s+\d+\.{1,3}.*$/, '').replace(/\.\.\..*$/, '').trim();
  if (!name) return { opening: 'Unknown opening', family: 'Unknown opening' };
  const m = name.match(/^(.*?\b(?:Defense|Defence|Game|Opening|Gambit|Attack|System|Declined|Accepted)(?: (?:Declined|Accepted))?)\b/);
  return { opening: name, family: m ? m[1] : name.split(' ').slice(0, 3).join(' ') };
}

const clockSeconds = (s) => s.split(':').reduce((t, x) => t * 60 + Number(x), 0);
export const clocksOf = (pgn) => [...pgn.matchAll(/\[%clk ([\d:.]+)\]/g)].map((m) => clockSeconds(m[1]));

function build(user, pgn, x) {
  const h = headersOf(pgn);
  if (h.SetUp === '1' || h.FEN) return null;
  if (h.Variant && !/^(standard|chess)$/i.test(h.Variant)) return null;
  const u = user.toLowerCase();
  const color = x.white.toLowerCase() === u ? 'white' : x.black.toLowerCase() === u ? 'black' : null;
  if (!color) return null;
  const tc = parseTimeControl(x.tc);
  return {
    id: x.id, url: x.url, color, white: x.white, black: x.black,
    opp: color === 'white' ? x.black : x.white,
    myRating: color === 'white' ? x.wr : x.br, oppRating: color === 'white' ? x.br : x.wr,
    result: x.result(color), how: x.how(color), rated: x.rated,
    base: tc.base, inc: tc.inc, timeClass: x.timeClass || timeClassOf(tc),
    endTime: x.endTime, ...openingFrom(h), pgn,
  };
}

export function fromApi(user, g) {
  if (g.rules !== 'chess' || !g.pgn) return null;
  const code = { white: g.white.result, black: g.black.result };
  return build(user, g.pgn, {
    id: g.url || g.uuid, url: g.url, white: g.white.username, black: g.black.username,
    wr: g.white.rating, br: g.black.rating, tc: g.time_control, timeClass: g.time_class,
    endTime: g.end_time * 1000, rated: g.rated,
    result: (c) => (code[c] === 'win' ? 'win' : DRAWS.has(code[c]) ? 'draw' : 'loss'),
    // The losing side's code describes how the game ended.
    how: (c) => (code[c] === 'win' ? code[c === 'white' ? 'black' : 'white'] : code[c]),
  });
}

export function fromPgnFile(user, text) {
  const parts = text.replace(/\r/g, '').split(/\n(?=\[Event )/).map((s) => s.trim()).filter((s) => s.startsWith('['));
  const games = [];
  for (const pgn of parts) {
    const h = headersOf(pgn);
    if (!h.White || !h.Black || !['1-0', '0-1', '1/2-1/2'].includes(h.Result)) continue;
    const date = (h.UTCDate || h.EndDate || h.Date || '').replace(/\./g, '-');
    const end = Date.parse(`${date}T${h.UTCTime || h.EndTime?.slice(0, 8) || '12:00:00'}Z`) || Date.parse(date) || 0;
    const term = (h.Termination || '').toLowerCase();
    const url = h.Link || (/^https:/.test(h.Site || '') ? h.Site : '');
    const g = build(user, pgn, {
      id: url || `${h.White}|${h.Black}|${end}|${pgn.length}`, url, white: h.White, black: h.Black,
      wr: Number(h.WhiteElo) || null, br: Number(h.BlackElo) || null, tc: h.TimeControl, endTime: end, rated: true,
      result: (c) => (h.Result === '1/2-1/2' ? 'draw' : (h.Result === '1-0') === (c === 'white') ? 'win' : 'loss'),
      how: () => (/time/.test(term) ? 'timeout' : /checkmate/.test(term) ? 'checkmated' : /resign/.test(term) ? 'resigned' : term),
    });
    if (g) games.push(g);
  }
  return games;
}

/** Moves plus the position before each one, and the final position. */
export function replay(pgn) {
  const c = new Chess();
  c.loadPgn(pgn);
  const moves = c.history({ verbose: true });
  const fens = moves.map((m) => m.before);
  fens.push(c.fen());
  const over = c.isCheckmate() ? 'mate' : c.isDraw() ? 'draw' : null;
  return { moves, fens, over };
}
