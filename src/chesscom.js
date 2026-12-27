// chess.com's public, read-only API. No login or key. Requests are sent one at a time, as they ask.
import { fromApi } from './games.js';
const API = 'https://api.chess.com/pub/player/';

async function get(url, tries = 3) {
  let r;
  try { r = await fetch(url); } catch { throw Object.assign(new Error('Could not get games from chess.com. You may be offline, or chess.com may be blocking the request. Try again, or add a downloaded game file.'), { blocked: true }); }
  if (r.status === 429 && tries > 1) {
    await new Promise((ok) => setTimeout(ok, 5000));
    return get(url, tries - 1);
  }
  if (r.status === 404 || r.status === 410) throw new Error('Chess.com has no player with that username. Check the spelling.');
  if (!r.ok) throw new Error(`Chess.com returned an error (${r.status}). Try again in a minute.`);
  return r.json();
}

/** Links that download a month of games as a PGN file, for when the API refuses the app. */
export function monthLinks(user, n = 3, now = new Date()) {
  return Array.from({ length: n }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    return { date: d, url: `${API}${encodeURIComponent(user.toLowerCase())}/games/${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/pgn` };
  });
}

/**
 * Newest months first, until `enough` games are collected.
 * Pass `older` to go further back than what is already imported.
 * months: { [archiveUrl]: true } marks complete months already imported.
 */
export async function importGames(user, { months = {}, enough = 300, older = false, onProgress = () => {} } = {}) {
  const { archives } = await get(`${API}${encodeURIComponent(user.toLowerCase())}/games/archives`);
  const found = [];
  const done = { ...months };
  const list = [...archives].reverse();
  const fetched = new Set();
  let partial = false;
  for (let i = 0; i < list.length && found.length < enough; i++) {
    // A normal sync only needs what is newer than the last finished month.
    if (months[list[i]]) { if (older) continue; break; }
    let games;
    try { ({ games } = await get(list[i])); } catch (e) {
      if (!found.length) throw e;
      partial = true; break; // keep what we have; the rest can be fetched later
    }
    fetched.add(list[i]);
    for (const g of games) { const r = fromApi(user, g); if (r) found.push(r); }
    // A month is only complete once a full day has passed since it ended (time zones).
    const [y, m] = list[i].split('/').slice(-2).map(Number);
    if (Date.now() > Date.UTC(y, m, 1) + 864e5) done[list[i]] = true;
    onProgress(found.length);
  }
  return { games: found, months: done, partial, more: list.some((a) => !done[a] && !fetched.has(a)) };
}
