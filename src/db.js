// Everything is kept in this browser's IndexedDB.
const wrap = (r) => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
let opening;
const db = () => (opening ||= new Promise((ok, no) => {
  const r = indexedDB.open('chess-coach', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('games', { keyPath: 'id' }); r.result.createObjectStore('kv'); };
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
}));
const store = async (s, mode) => (await db()).transaction(s, mode).objectStore(s);
export const allGames = async () => wrap((await store('games', 'readonly')).getAll());
export async function putGames(list) {
  const s = await store('games', 'readwrite');
  for (const g of list) s.put(g);
  return new Promise((ok, no) => { s.transaction.oncomplete = ok; s.transaction.onerror = s.transaction.onabort = () => no(s.transaction.error); });
}
export const get = async (k) => wrap((await store('kv', 'readonly')).get(k));
export const set = async (k, v) => wrap((await store('kv', 'readwrite')).put(v, k));
export async function clear() { await wrap((await store('games', 'readwrite')).clear()); await wrap((await store('kv', 'readwrite')).clear()); }
