// Small chart pieces for the dashboard cards. Each returns markup and carries its values as text or tooltips.
const pt = (cx, cy, r, a) => `${(cx + r * Math.cos(a)).toFixed(2)} ${(cy + r * Math.sin(a)).toFixed(2)}`;
export const attr = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** Concentric rings, one per item, each a share of 100. */
export function rings(items, centre) {
  const step = 15, R = 92;
  return `<svg class="rings" viewBox="0 0 200 200" role="img" aria-label="${attr(items.map((i) => `${i.name} ${Math.round(i.v)}%`).join(', '))}">
    ${items.map((it, k) => { const r = R - k * step, c = 2 * Math.PI * r; return `<g data-tip="${attr(`${it.name}: ${it.v.toFixed(1)}%`)}"><circle class="ring-bg" cx="100" cy="100" r="${r}"/><circle class="ring s${k}" cx="100" cy="100" r="${r}" stroke-dasharray="${(c * it.v / 100).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 100 100)"/></g>`; }).join('')}
    <text class="mid" x="100" y="109" text-anchor="middle">${centre}</text></svg>`;
}
/** Single thick donut. */
export function donut(v, label) {
  const r = 82, c = 2 * Math.PI * r;
  return `<svg class="donut" viewBox="0 0 200 200" role="img" aria-label="${attr(label)}" data-tip="${attr(label)}"><circle class="ring-bg" cx="100" cy="100" r="${r}"/><circle class="ring" cx="100" cy="100" r="${r}" stroke-dasharray="${(c * v / 100).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 100 100)"/><text class="mid" x="100" y="115" text-anchor="middle">${Math.round(v)}%</text></svg>`;
}
/** Half-circle of ticks. */
export function gauge(v, label, text = `${Math.round(v)}%`) {
  const n = 45, on = Math.round((v / 100) * n);
  return `<svg class="gauge" viewBox="0 0 240 128" role="img" aria-label="${attr(label)}" data-tip="${attr(label)}">${Array.from({ length: n }, (_, i) => {
    const a = Math.PI + (i / (n - 1)) * Math.PI;
    return `<path class="${i < on ? 'on' : 'off'}" d="M${pt(120, 120, 82, a)}L${pt(120, 120, 112, a)}"/>`;
  }).join('')}<text class="mid" x="120" y="118" text-anchor="middle">${text}</text></svg>`;
}
/** Dot columns; each dot is a fifth. days: [{ v: 0-1, label, tip }] */
export function dots(days) {
  return `<div class="dots" style="--n:${days.length}">${days.map((d) => { const on = Math.round(d.v * 5); return `<div class="dotcol" data-tip="${attr(d.tip)}" tabindex="0" aria-label="${attr(d.tip)}">${[4, 3, 2, 1, 0].map((i) => `<i class="${i < on ? 'on' : ''}"></i>`).join('')}<span>${d.label}</span></div>`; }).join('')}</div>`;
}
/** Vertical pill bars in tracks. groups: [{ name, bars: [{ v: 0-100, tip, cls }] }] */
export function pills(groups) {
  return `<div class="pills">${groups.map((g) => `<div class="pgroup"><div class="pbars">${g.bars.map((b) => `<div class="pbar" data-tip="${attr(b.tip)}" tabindex="0" aria-label="${attr(b.tip)}"><b>${Math.round(b.v)}%</b><div class="ptrack"><div class="pfill ${b.cls || ''}" style="height:${Math.max(4, b.v)}%"></div></div></div>`).join('')}</div><span>${g.name}</span></div>`).join('')}</div>`;
}
/** Thin bars, one per game. */
export function sticks(items) {
  return `<div class="sticks">${items.map((i) => `<i class="${i.cls || ''}" style="height:${Math.max(3, i.v)}%" data-tip="${attr(i.tip)}"></i>`).join('')}</div>`;
}
/** Bare line for a value over time. */
export function spark(vals, label, h = 56) {
  const n = 60, step = Math.max(1, vals.length / n), v = vals.length > n ? Array.from({ length: n }, (_, i) => vals[Math.min(vals.length - 1, Math.floor((i + 1) * step) - 1)]) : vals;
  if (v.length < 2) return '';
  const lo = Math.min(...v), hi = Math.max(...v), W = 260;
  const p = v.map((y, i) => [6 + (i / (v.length - 1)) * (W - 12), 7 + (1 - (y - lo) / (hi - lo || 1)) * (h - 14)]);
  return `<svg class="spark" viewBox="0 0 ${W} ${h}" role="img" aria-label="${attr(label)}" data-tip="${attr(label)}"><path d="${p.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('')}"/><circle r="5" cx="${p.at(-1)[0]}" cy="${p.at(-1)[1]}"/></svg>`;
}

/** One tooltip for every [data-tip], by pointer or keyboard. */
export function bindTips() {
  const tip = document.createElement('div'); tip.className = 'float'; tip.hidden = true; document.body.append(tip);
  const show = (e) => {
    const t = e.target.closest?.('[data-tip]');
    if (!t) { tip.hidden = true; return; }
    tip.textContent = t.dataset.tip; tip.hidden = false;
    const b = t.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
    tip.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, b.left + b.width / 2 - w / 2))}px`;
    tip.style.top = `${b.top - h - 8 > 0 ? b.top - h - 8 : b.bottom + 8}px`;
  };
  document.addEventListener('pointerover', show); document.addEventListener('focusin', show);
  document.addEventListener('focusout', () => { tip.hidden = true; });
  addEventListener('scroll', () => { tip.hidden = true; }, { passive: true }); addEventListener('hashchange', () => { tip.hidden = true; });
}
