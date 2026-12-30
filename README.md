# Chess Coach

Imports your chess.com games, checks them with Stockfish on your own device, and builds a four-week training plan from the mistakes that cost you most.

## Use it

Open `dist/chess-coach.html` in a current desktop browser. No install or account. Enter your chess.com username, wait for the analysis, then open **Plan**.

Everything is stored in that browser. Use Settings > Save a backup before clearing browser data or moving the file. The only site contacted is `api.chess.com`.

## Two looks

Settings > Look switches between Calm green (`src/green.js`, `src/green.css`) and Colour cards (`src/cards.js`, `src/style.css`). Calm green can be light, dark or match the device; its colours are named at the top of `src/green.css`. Commit `e9c396c` is the app before the green look was added.

## Online backup

Optional, and off until `src/cloud-config.js` names a Supabase project. To set one up:

1. Run `supabase/setup.sql` in the project's SQL Editor.
2. Add a user under Authentication, with an email and password, and turn off new sign-ups.
3. Put the project URL and publishable key in `src/cloud-config.js`, then run `npm run build`. Never use a secret key.

Each user can only reach their own rows. Changes from two devices are merged (`src/cloud.js`).

## Change it

    npm install
    npm test
    npm run build

- `src/chesscom.js`, `src/games.js`: import from the API or a PGN file
- `src/uci.js`, `src/pool.js`: Stockfish in background workers
- `src/judge.js`: what each move cost, and why
- `src/branch.js`: playing on from any point in a game
- `src/insights.js`: weaknesses, plan, progress, practice schedule
- `src/app.js`, `src/cards.js`, `src/charts.js`, `src/style.css`: the interface

## How it judges

Engine scores become winning chances (0-100). Losing 5, 10 or 15 points in one move is an inaccuracy, mistake or blunder. Weaknesses are ranked by winning chances lost per game. Reasons such as "hanging piece" are rules of thumb and will sometimes be wrong.

## Licence

GPL-3.0, because it bundles Stockfish and chessground. chess.js is BSD-2-Clause and the Host Grotesk font is OFL-1.1.
