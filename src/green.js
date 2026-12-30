// The calm green look: its own frame and Overview. Other pages share markup and are restyled by green.css.
import { attr } from './cards.js';
import { clocksOf } from './games.js';

const I = (d) => `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
export const ICON = {
  overview: I('<path d="M4 11l8-7 8 7v9h-5v-6H9v6H4z"/>'),
  plan: I('<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 3h6v3H9zM8.5 12l2.2 2.2L15.5 10M9 17.5h6"/>'),
  practice: I('<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r=".8"/>'),
  games: I('<path d="M9 21h6M8 21c0-3 2-4 2-8h4c0 4 2 5 2 8zM8.5 13h7"/><circle cx="12" cy="8" r="3.6"/>'),
  settings: I('<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>'),
  user: I('<circle cx="12" cy="8" r="4"/><path d="M4.5 20.5c1-4 4-5.5 7.5-5.5s6.500 1.500 7.500 5.500"/>'),
  leak: I('<path d="M12 3.500c4 5 6 7.500 6 11a6 6 0 01-12 0c0-3.500 2-6 6-11z"/>'),
  clock: I('<circle cx="12" cy="13" r="7.500"/><path d="M12 9v4l2.500 2M9.500 2.500h5"/>'),
  score: I('<path d="M5 20v-7M12 20V4M19 20v-11"/>'),
  cup: I('<path d="M7 4h10v6a5 5 0 01-10 0zM7 6H4c0 3 1 4.500 3 5M17 6h3c0 3-1 4.500-3 5M12 15v5M8.500 20h7"/>'),
};
export const SHADES = [1, 2, 3, 4].map((n) => `var(--s${n})`);

/** Pie of parts: [{ name, v }], largest first, starting at twelve o'clock. */
export function pie(parts) {
  const total = parts.reduce((a, p) => a + p.v, 0) || 1;
  let a = -Math.PI / 2;
  const at = (t) => `${(100 + 96 * Math.cos(t)).toFixed(2)} ${(100 + 96 * Math.sin(t)).toFixed(2)}`;
  return `<svg class="pie" viewBox="0 0 200 200" role="img" aria-label="${attr(parts.map((p) => `${p.name} ${Math.round((p.v / total) * 100)}%`).join(', '))}">${parts.map((p, i) => {
    const s = a, share = p.v / total; a += share * 2 * Math.PI;
    const tip = `data-tip="${attr(`${p.name}: ${p.v} (${Math.round(share * 100)}%)`)}"`;
    return share > 0.999 ? `<circle ${tip} cx="100" cy="100" r="96" style="fill:${SHADES[i]}"/>` : `<path ${tip} style="fill:${SHADES[i]}" d="M100 100L${at(s)}A96 96 0 ${share > 0.5 ? 1 : 0} 1 ${at(a)}Z"/>`;
  }).join('')}</svg>`;
}

/** Bubbles with area in proportion to value, packed largest first. items: [{ name, v, text }] */
export function bubbles(items) {
  const k = 74 / Math.sqrt(items[0].v), done = [];
  for (const it of items) {
    const r = k * Math.sqrt(it.v);
    let best = done.length ? null : { x: 0, y: 0, d: 0 };
    for (const o of done) for (let t = 0; t < 72; t++) {
      const an = (t / 72) * 2 * Math.PI, x = o.x + (o.r + r + 3) * Math.cos(an), y = o.y + (o.r + r + 3) * Math.sin(an);
      if (done.some((q) => Math.hypot(q.x - x, q.y - y) < q.r + r + 2.9)) continue;
      const cx = done.reduce((s, q) => s + q.x * q.r, 0) / done.reduce((s, q) => s + q.r, 0), cy = done.reduce((s, q) => s + q.y * q.r, 0) / done.reduce((s, q) => s + q.r, 0);
      const d = Math.hypot(x - cx, y - cy);
      if (!best || d < best.d) best = { x, y, d };
    }
    done.push({ ...it, r, x: best.x, y: best.y });
  }
  const x0 = Math.min(...done.map((c) => c.x - c.r)) - 2, x1 = Math.max(...done.map((c) => c.x + c.r)) + 2, y0 = Math.min(...done.map((c) => c.y - c.r)) - 2, y1 = Math.max(...done.map((c) => c.y + c.r)) + 2;
  return `<svg class="bubbles" viewBox="${x0.toFixed(1)} ${y0.toFixed(1)} ${(x1 - x0).toFixed(1)} ${(y1 - y0).toFixed(1)}" role="img" aria-label="${attr(done.map((c) => `${c.name} ${c.text}`).join(', '))}">${done.map((c, i) => `<g data-tip="${attr(`${c.name}: ${c.text} points per game`)}"><circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="${c.r.toFixed(1)}" style="fill:${SHADES[i]}"/><text x="${c.x.toFixed(1)}" y="${(c.y + c.r * 0.14).toFixed(1)}" font-size="${(c.r * 0.42).toFixed(1)}" style="fill:var(--t${i + 1})">${c.text}</text></g>`).join('')}</svg>`;
}

/** Paired bars against a 0-100% axis. groups: [{ name, a, b, tipA, tipB }] */
export function paired(groups) {
  return `<div class="paired"><div class="axis" aria-hidden="true">${[100, 75, 50, 25, 0].map((v) => `<span>${v}%</span>`).join('')}</div>${groups.map((g) => `<div class="pg"><div>${[[g.a, g.tipA, 'a'], [g.b, g.tipB, 'b']].map(([v, tip, c]) => `<i class="${c}" style="height:${Math.max(3, v)}%" data-tip="${attr(tip)}" tabindex="0" role="img" aria-label="${attr(tip)}"></i>`).join('')}</div><span>${g.name}</span></div>`).join('')}</div>`;
}

const median = (a) => a.sort((x, y) => x - y)[a.length >> 1];
const cache = new WeakMap();
/** Typical share of the starting clock left for both sides, at several points in the game. */
export function clockCurve(games, at = [5, 10, 15, 20, 25, 30]) {
  const rows = games.filter((g) => g.base && g.timeClass !== 'daily').map((g) => {
    if (!cache.has(g)) {
      const c = clocksOf(g.pgn), me = g.color === 'white' ? 0 : 1;
      cache.set(g, at.map((m) => { const i = (m - 1) * 2; return c[i + 1] === undefined ? null : [c[i + me] / g.base, c[i + 1 - me] / g.base]; }));
    }
    return cache.get(g);
  });
  return at.map((move, i) => { const p = rows.map((r) => r[i]).filter(Boolean); return { move, n: p.length, mine: p.length ? Math.min(1, median(p.map((x) => x[0]))) * 100 : 0, theirs: p.length ? Math.min(1, median(p.map((x) => x[1]))) * 100 : 0 }; }).filter((x) => x.n >= 10);
}

/** A measure over the last 30 days against the 30 before; null when either is too thin. `clear` means more than chance would explain. */
export function change(games, pick, now = Date.now(), min = 20) {
  const span = 30 * 864e5, cut = (a, b) => games.filter((g) => g.endTime > now - a * span && g.endTime <= now - b * span);
  const x = pick(cut(1, 0)), y = pick(cut(2, 1));
  return x.n >= min && y.n >= min ? { now: x.v, was: y.v, diff: x.v - y.v, clear: Math.abs(x.v - y.v) > 100 * Math.sqrt(1 / x.n + 1 / y.n) } : null;
}

const LOSS = { timeout: 'Out of time', resigned: 'Resigned', checkmated: 'Checkmated' };
export function lossParts(games) {
  const t = {};
  for (const g of games) if (g.result === 'loss') { const k = LOSS[g.how] || 'Other'; t[k] = (t[k] || 0) + 1; }
  return Object.entries(t).map(([name, v]) => ({ name, v })).sort((a, b) => b.v - a.v);
}
