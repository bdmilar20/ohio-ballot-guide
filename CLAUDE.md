# Ohio Ballot Guide

Public, nonpartisan static site with no build step. Visitors enter an Ohio city or ZIP code to inspect upcoming election dates, statewide contests, county coverage, and official source links.

## Commands

- `npm run lint` — ESLint across the repo (offline).
- `npm run check` — validates election data, candidate facts, and refresh config (offline).
- `npm test` — Node unit tests via `node --test` (offline; ignores `e2e/*.spec.mjs`).
- `npm run test:e2e` — Playwright browser tests at 1280px desktop and 390px phone via `e2e/static-server.mjs` (offline; blocks external hosts).
- `npm run check:all` — runs `lint`, `check`, `test`, and `test:e2e`.
- Live scripts (`check:links`, `survey:vtrapp`, `survey:contests`, `ingest:vtrapp`, `refresh:vtrapp`, `generate:statewide-issues`) talk to government sites and are manual only; never run them from CI.

## Rules that matter

- **Nonpartisan:** neutral party chips, moss-green accent (no red or blue), factual wording only.
- **Official citations:** every election claim, office description, and contest links an official HTTPS source with `last_verified`; candidate-authored material is labeled separately.
- **Offline gate:** `lint`, `check`, `test`, and `test:e2e` never touch live services.
- **Never publish unverified data:** county records require a `coverage` object, generated artifacts are not hand-edited, and ballot data requires passing `gate:vtrapp` before publication.
- **Honest UI:** render every published contest without collapsing, keep the coverage count above contest cards, keep office notes collapsed by default, use `replaceState` for search URLs so Back stays one step, ignore a `county` query param outside the matched location, and keep `font-size` in `rem` (12px floor).
- **Code rules:** no inline ESLint disables; no code comments in any JavaScript file, except the ones `FILES_AWAITING_COMMENT_CLEANUP` lists in `eslint.config.mjs` (remove a file from that list once it is clean); outside `scripts/` and `test/`, call `setTimeout`/`setInterval` only in `src/timer.mjs`. Preserve rationale in tests, clear names, or docs.

## Where things live

- `index.html`, `styles.css`, `app.js`, `favicon.svg` — static site published from repo root by `.github/workflows/pages.yml` (fresh checkout, no `node_modules`).
- `src/` — browser/shared lookup, ballot validation, candidate-fact validation, and `timer.mjs`.
- `data/` — election records, generated `locations.json`, curated `offices.json` and `county-boards.json`, coverage/stamp logs.
- `config/` — durable refresh decisions and generated refresh manifest.
- `scripts/` — offline validators and manual live ingestion/refresh tools.
- `test/` — `node --test` unit tests and captured HTML fixtures.
- `e2e/` — Playwright specs (`*.spec.mjs`) and local static server.
- `eslint/`, `eslint.config.mjs`, `playwright.config.mjs` — lint and browser-test configuration.
- `docs/` — design standard (`DESIGN.md`), ingestion, exact-ballot, candidate-facts, and date rules.
