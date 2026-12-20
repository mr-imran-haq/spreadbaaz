# Spreadbaaz – 4-player online card game

Spreadbaaz is a real-time, four-player trick-taking card game for friends. Create a room, share the room code, and play together from a phone, tablet, or computer. No account or login is required.

## Run locally

Requirements: Node.js 18 or newer.

```bash
npm install
npm start          # http://localhost:3000
npm test           # rule tests + full bot match
```

To let friends on the same Wi-Fi network join, share `http://<your-pc-ip>:3000`.

## Deploy online

Spreadbaaz uses a Node.js HTTP server and WebSockets. It cannot run as a static-only site on GitHub Pages or Netlify.

For Render (Web Service):
- Runtime: Node
- Build command: `npm install`
- Start command: `npm start`
- Health check path: `/healthz`
- Environment variable: `PUBLIC_URL=https://your-domain.com` (use your actual public URL)
- Keep one server instance unless room state is moved to shared storage.

The current game rooms are stored in server memory. A server restart or redeploy clears active rooms and matches. Multiple instances do not share room state, so use one instance for this version.

## Branding and social preview

- Website title, description, Open Graph, Twitter metadata, and Schema.org JSON-LD are in `public/index.html`.
- `public/logo.svg` is the standalone brand logo.
- `public/favicon.svg` is the browser/app icon.
- `public/og.png` is the 1200×630 social sharing preview image.
- `public/manifest.webmanifest` contains the installed-app name and theme colors.
- The server generates `/sitemap.xml` and `/robots.txt` automatically.

After connecting a custom domain, set `PUBLIC_URL` to that exact HTTPS origin and redeploy. Then add the domain to Google Search Console and submit `/sitemap.xml`.

## Rules (as implemented)

- Round 1: no calls; the player who shuffles becomes dealer. Each trick is worth one point (can be disabled in the lobby).
- Round 2+: minimum call is 2; total calls from all four players must be at least 13. Dealer rotates clockwise.
- Reshuffle option: four Aces, no Trump, or no honour cards (A, K, Q, J). A player with no card in a suit gets a “Sideout” notice.
- First lead is the player to the dealer's right; after that, the trick winner leads. Trump cannot be led until it has been played (unless only Trump cards remain).
- Players must follow the led suit and play a higher card when possible. If unable to follow suit, they must play Trump when they have one (following the overtrump rule). If they have no Trump, they may play any card.
- Score: make the call = `+call`; miss it = `−call`; exceed the call by two or more = `−call` (this can be disabled in the lobby). Target score defaults to 29 and can be changed by the host.
- With five or more people, extra people spectate and chat. If a seated player leaves, the first spectator takes their seat with their cards, call, and score.
- After a match, the room remains open for a new game or players to leave. Room and match data are held in memory and are lost when the server restarts or the room becomes empty.

## Project files

- `game.js` – game rules engine
- `server.js` – HTTP server and WebSocket multiplayer server
- `public/` – browser UI, assets, and SEO files
- `test/` – game rule and bot tests
