// Packs the app, the board and Stockfish into one HTML file that opens without a server.
import { build } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
const sf = 'node_modules/stockfish/bin/stockfish-19-lite-single';
const wasm = readFileSync(`${sf}.wasm`).toString('base64');
const worker = `const __w=Uint8Array.from(atob("${wasm}"),c=>c.charCodeAt(0));self.fetch=async()=>new Response(__w,{headers:{"Content-Type":"application/wasm"}});\n${readFileSync(`${sf}.js`, 'utf8')}`;
const out = await build({
  entryPoints: ['src/app.js'], bundle: true, minify: true, write: false, format: 'iife', target: 'es2022', charset: 'utf8',
  define: { 'process.env.CLOUD_URL': JSON.stringify(process.env.CLOUD_URL || ''), 'process.env.CLOUD_KEY': JSON.stringify(process.env.CLOUD_KEY || '') },
  plugins: [{ name: 'stockfish', setup(b) {
    b.onResolve({ filter: /^virtual:stockfish-worker$/ }, (a) => ({ path: a.path, namespace: 'sf' }));
    b.onLoad({ filter: /.*/, namespace: 'sf' }, () => ({ contents: worker, loader: 'text' }));
  } }],
});
const cg = 'node_modules/@lichess-org/chessground/assets/chessground.';
const embed = (name, file) => `@font-face{font-family:"${name}";font-weight:100 900;font-display:block;src:url(data:font/woff2;base64,${readFileSync(`node_modules/@fontsource-variable/${file}-latin-wght-normal.woff2`).toString('base64')}) format("woff2")}`;
const face = embed('Host Grotesk', 'host-grotesk/files/host-grotesk') + embed('Inter', 'inter/files/inter');
const css = face + ['base', 'brown', 'cburnett'].map((n) => readFileSync(`${cg}${n}.css`, 'utf8')).join('\n') + readFileSync('src/style.css', 'utf8') + readFileSync('src/green.css', 'utf8');
mkdirSync('dist', { recursive: true });
const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Chess Coach</title>
<!-- GPL-3.0. Includes Stockfish.js, chessground (GPL-3.0) and chess.js (BSD-2-Clause), Host Grotesk and Inter (OFL-1.1). Source: see the chess-coach project. -->
<script>(()=>{let s=['green','device'];try{s=(localStorage.getItem('chess-coach-look')||'green device').split(' ')}catch{}const d=document.documentElement.dataset;d.look=s[0];d.mode=s[0]!=='green'||s[1]==='dark'||(s[1]==='device'&&matchMedia('(prefers-color-scheme: dark)').matches)?'dark':'light'})()</script>
<style>${css}</style></head><body><div id="app"></div><noscript>Chess Coach needs JavaScript.</noscript>
<script>${out.outputFiles[0].text}</script></body></html>`;
const file = process.env.OUT || 'dist/chess-coach.html';
writeFileSync(file, html);
console.log(`${file} ${(html.length / 1e6).toFixed(1)} MB`);
