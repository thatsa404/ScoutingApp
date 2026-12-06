# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Development

```bash
npm run dev      # Start Vite dev server (hot-reload)
npm run lint     # ESLint, correctness only (no-undef etc.) -- catches missing imports
npm test         # Vitest (tests/); always via npm, see tools/vitest.mjs for why
npm run check    # lint + test + build: run before every commit; CI runs it on every branch push
npm run build    # Production build into dist/
```

`npm run smoke` is the test deployment: it builds, drives the production build in Edge/Chrome through every screen for 2026necmp1 and fails on new errors or any change in page text or chart pixels vs `tests/smoke-baseline.json`. Re-record (`--update`) only for an intended visible change, and say so in the commit. `npm run smoke -- --live` runs the real syncs over the network. Do both for any change to `src/api/` or sync code.

The old single-file `main.js` was split into modules (Dec 2026); `docs/REFACTOR_PLAN.md` records how, and `tools/decls.mjs` (`list`, `deps`, `move`) remains the way to move code between modules.

Pushing to `main` deploys: `.github/workflows/deploy.yml` runs `npm run build` and publishes `dist/` to GitHub Pages. `vite.config.js` `base` must match the repo name.

Keys live in `.env` (`VITE_TBA_KEY`, `VITE_YOUTUBE_KEY`, `VITE_NEXUS_KEY`, `VITE_RTRACK_*`) and are read via `import.meta.env`; CI gets them from repo secrets. Never hardcode them.

Static assets (images, `sw.js`, `manifest.json`, scouting archives, tracks) live in `public/` only. Don't add copies at the repo root.

## Architecture

The web app is `index.html` (markup + most CSS), `mobile-workflow.css`, the ES modules under `src/`, `teamQuips.js`, and `games/` (per-season game configs). There is no component framework.

`src/` is layered; imports point downward only (features → analytics/api → core):

- `src/main.js` -- entry point: imports what startup needs, then runs startup in a fixed order (`init*()` calls, `bootApp`). Module load order doesn't matter: at load, modules only declare things and register `window.*` handlers (a test enforces it). Real startup work goes in an `init*()` called from `src/main.js`.
- `src/core/` -- `db` (Dexie), `env` (keys), `state` (mutable state shared between modules: read/write `state.x`, never destructure), `charts` (`replaceChart`/`getChart`/`destroyChart`), `format`, `nav`, `notify`, `ui-prefs`; `src/ui/team-chips.js`.
- `src/api/` -- TBA (`fetchTBA`), Statbotics (mirrors), Sheets, Nexus, rtrack relay clients.
- `src/analytics/` -- pure calculations (ceiling, OPR, local EPA replay, watch-list engine, backtest stats, `tracks/` route analysis). Unit-tested in `tests/`.
- `src/features/<screen>/` -- screens: home, schedule, team-detail, scouting, event, watchlist, picks, tools, rtrack; `features/shell.js` is the view router (`switchView`).

Buttons in `index.html` call `window.*` handlers that modules register at load. A module is only loaded if something imports it, so `tests/module-graph.test.js` fails if a handler-registering module is unreachable from `src/main.js`. Lint (`no-undef`) catches missing imports; the build does not. Screens call each other by import, never through `window.*` (also tested); only `core/`, `ui/` and `analytics/` reach up into a screen, through `window.*`, because they can't import features.

Alongside the web app:

- `games/registry.js` + `games/<year>_<name>.js` -- everything season-specific (sheet columns, scoring, fusion, RP rules, COPR mapping). **Game knowledge belongs here, not in `src/`.** Configs are picked by the event/match key's year via `getGameConfig()`. Adding a season: follow `games/NEW_GAME_CHECKLIST.md`.
- `public/rtrack/*.html` -- standalone curator/calibrator pages (deliberately not bundled).
- `nexus-relay/`, `rtrack-relay/` -- Cloudflare Workers.
- `robot-tracker/` -- offline Python CV pipeline (see its README) that publishes `public/tracks/`.

### Data flow

1. **Sync buttons** on the Home tab call fetch functions that hit external APIs and write to IndexedDB via Dexie.
2. **Display functions** read from IndexedDB and render into existing DOM elements.
3. On boot, `bootApp()` calls all display functions to hydrate the UI from cache — so the app works offline after first sync.

### Storage (Dexie / IndexedDB) — `ScoutingAppDB` v3

| Table | Key | Contents |
|---|---|---|
| `teams` | `teamNumber` | Statbotics EPA data, match history, ceiling analysis |
| `matches` | `key` | TBA qual match records; `redBreakdown`/`blueBreakdown` populated after "Sync TBA Matches" |
| `tbaTeams` | `teamNumber` | TBA OPR/DPR/CCWM + component OPRs from COPRs endpoint |
| `matchTracks` | `key` | Robot position tracks from `public/tracks/<matchKey>.json` |

When adding a new table, increment `db.version()` and include **all** tables in the new version block.

### External APIs

| API | Base | Auth | Used for |
|---|---|---|---|
| Statbotics v3 | `https://api.statbotics.io/v3` | None | Team EPA, match history |
| The Blue Alliance v3 | `https://www.thebluealliance.com/api/v3` | `X-TBA-Auth-Key` header via `fetchTBA()` | Schedule, OPR, COPRs, full match data |

TBA is always called through the `fetchTBA(endpoint)` helper which handles the auth header.

The COPRs endpoint (`/event/{key}/coprs`) returns `{ componentName: { frcXXXX: value } }`. Component names are game-specific and are listed per period in the game config's `coprComponents` (summed). Always log `Object.keys(coprData)` when setting up a new season. COPR names are **not** match-breakdown field names (e.g. 2026's COPR `Hub Endgame Fuel Count` is `hubScore.endgamePoints` in a breakdown).

**Ranking points** are computed only through `allianceRP(match, color)` in `games/registry.js`: TBA's per-alliance `rp` when present, otherwise `resultRP` (win/tie/loss, from the config) plus one per `matchBreakdown.bonusRPFields` flag. Never re-derive RPs inline.

### Views

Navigation is handled by `switchView(viewId)` which shows/hides `<div class="app-view">` containers. `teamDetailView` is a fixed full-screen overlay managed separately from the main nav. It has its own tab system (`switchDetailTab`).

The match detail modal (`matchDetailView`) is a separate overlay triggered from the schedule result cells. It shows score breakdowns from `match.redBreakdown`/`match.blueBreakdown` — only populated after "Sync TBA Matches".

### Key algorithmic pieces

- **Ceiling projection** (`fitExponentialGrowth`): fits `y = A - B·e^(-kx)` to a team's EPA timeline, with 100-sample bootstrap for 90% confidence intervals.
- **Local OPR** (`computeLocalOPR`, `gaussianElim`): least-squares solve over played matches, used where TBA's OPR/COPRs aren't available or a custom score component is needed.
- **Local EPA** (`computeLocalEPA`): Statbotics-style per-match update; auto/endgame actuals come from the game config's `periodActuals(breakdown)`.
- **Team highlighting** (`highlightTeam`, `refreshPrepHighlight`): toggling a focused team updates schedule cells, match prep cards, and the Chart.js prep chart simultaneously. Chart colors must be updated via `getChart('prep').update()` (not `update('none')`) to force full element re-resolution.

### Chart instances

Long-lived Chart.js charts are registered by name in `src/core/charts.js`: create with `replaceChart(name, canvas, config)` (it destroys the previous chart of that name), read with `getChart(name)`. The performance chart is rendered lazily — only when the EPA/OPR detail tab is opened — because Chart.js cannot size itself against a hidden canvas.

# Compact Instructions

When compacting, always preserve:
- All modified file paths with line numbers
- Current test results (pass/fail with file names)
- The active task plan and remaining TODO items
- Error messages and stack traces from the current debug session
- Architecture decisions with their reasoning