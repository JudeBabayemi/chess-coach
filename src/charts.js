const W = 720;
const path = (pts) => pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('');

/** One-series line chart. points: [{ v, tip }]. Hover or tap shows the nearest value. */
export function lineChart({ points, min, max, ticks, label, height = 200, fmt = (v) => v, ref, area, wide = W, endLabel = true, id }) {
  const L = 36, R = endLabel ? 48 : 10, T = 12, B = 12, h = height;
  const x = (i) => L + (points.length < 2 ? 0 : (i / (points.length - 1)) * (wide - L - R));
  const y = (v) => T + (1 - (v - min) / (max - min)) * (h - T - B);
  const pts = points.map((p, i) => [x(i), y(p.v)]);
  const end = pts.at(-1);
  return `<div class="chart" data-chart="${id}" data-l="${L}" data-r="${R}" data-w="${wide}">
  <svg viewBox="0 0 ${wide} ${h}" role="img" aria-label="${label}">
    ${ticks.map((t) => `<line class="grid" x1="${L}" x2="${wide - R}" y1="${y(t)}" y2="${y(t)}"/><text class="tick" x="${L - 8}" y="${y(t) + 4}" text-anchor="end">${fmt(t)}</text>`).join('')}
    ${ref !== undefined ? `<line class="ref" x1="${L}" x2="${wide - R}" y1="${y(ref)}" y2="${y(ref)}"/>` : ''}
    ${area ? `<path class="wash" d="${path(pts)}L${end[0]} ${y(min)}L${pts[0][0]} ${y(min)}Z"/>` : ''}
    <path class="line" d="${path(pts)}"/>
    <line class="cross" y1="${T}" y2="${h - B}" x1="-9" x2="-9"/>
    <circle class="dot" r="4.5" cx="${end[0]}" cy="${end[1]}"/>
    ${endLabel ? `<text class="end" x="${end[0] + 9}" y="${end[1] + 4}">${fmt(points.at(-1).v)}</text>` : ''}
  </svg><div class="tip" hidden></div></div>`;
}

const live = {};
export function bindChart(root, id, points, onPick) {
  const el = root.querySelector(`[data-chart="${id}"]`);
  if (!el) return;
  live[id] = points;
  const { l, r, w } = Object.fromEntries(Object.entries(el.dataset).map(([k, v]) => [k, Number(v)]));
  const tip = el.querySelector('.tip'), cross = el.querySelector('.cross');
  const at = (e) => {
    const b = el.getBoundingClientRect();
    const px = ((e.clientX - b.left) / b.width) * w;
    return Math.max(0, Math.min(points.length - 1, Math.round(((px - l) / (w - l - r)) * (points.length - 1))));
  };
  el.onpointermove = (e) => {
    const i = at(e), px = l + (points.length < 2 ? 0 : (i / (points.length - 1)) * (w - l - r));
    cross.setAttribute('x1', px); cross.setAttribute('x2', px); cross.classList.add('on');
    tip.hidden = false; tip.textContent = points[i].tip;
    const pct = (px / w) * 100;
    tip.style.left = `${pct}%`; tip.style.transform = `translateX(${pct > 70 ? '-100%' : pct < 30 ? '0' : '-50%'})`;
  };
  el.onpointerleave = () => { tip.hidden = true; cross.classList.remove('on'); };
  if (onPick) { el.classList.add('pick'); el.onclick = (e) => onPick(at(e)); }
}
