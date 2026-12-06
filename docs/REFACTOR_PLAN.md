# main.js refactor plan

A working reference for splitting `main.js` into ES modules under `src/`. It is written
so that several agents (or people) can take work packages in parallel without breaking
the app or each other. Read sections 1–4 before touching anything. Section 7 is the
per-package recipe.

- **Started:** December 2026, against commit `824841d` (`main.js` = 17,629 lines).
- **Status board:** section 9. Claim a package there before you start.

---

## 1. Goal and non-goals

**Goal.** Turn one 17.6k-line file into ~50 modules with clear jobs, **without changing
what the app does**. After this, a person or agent can work on one area (the draft board,
route inspection, the 2027 game) by reading a few hundred lines, not the whole file. Pure
calculations become unit-testable.

**Non-goals (do not do these inside a refactor package):**
- No behaviour changes, bug fixes, renames or "while I'm here" cleanups. Moves must be
  mechanical so a reviewer can trust them. If you spot a bug, note it in section 10 and
  fix it on its own branch.
- No new framework, no TypeScript, no bundler changes.
- `index.html` keeps its inline `onclick="foo()"` handlers. Replacing them is optional
  phase 6.
- `robot-tracker/`, `nexus-relay/`, `rtrack-relay/` and `public/rtrack/*.html` are out
  of scope.

---

## 2. Ground rules

1. **`npm run check` passes before every commit** (lint + tests + build). CI runs the
   same on every push to a branch (`.github/workflows/check.yml`, the "Check" run in
   the repo's Actions tab).
2. **One work package = one branch**, named `refactor/<package #>-<area>` (e.g.
   `refactor/2.1-ceiling-opr`) and branched from up-to-date `main`. There are no pull
   requests: a branch is merged into `main` once its Check run is green (section 7,
   step 9). Keep branches small (ideally under ~1,500 moved lines).
   **Every push to `main` deploys the live site**, so only merge a branch that is done.
3. **Move first, change later.** A move branch contains only cut/paste, `export`, `import`,
   and the minimum glue in section 5 (state object, `init()`, chart registry). Anything
   else goes on a follow-up branch.
4. **Never import from `main.js`** (or later `src/main.js`). Dependencies point inward:
   `features → analytics/api → core`. If a module needs something still in `main.js`,
   move that thing first or pass it in as a parameter.
5. **Every `window.foo = …` stays a `window.foo = …`.** `index.html` and generated HTML
   call these by bare name. Move the assignment into the module that owns it, unchanged.
6. **Game knowledge goes in `games/`, not `src/`.** If a package touches a 2026-specific
   item listed in `games/NEW_GAME_CHECKLIST.md` §2, move the code as-is and tick the
   checklist item only on a separate branch that adds the config hook.
7. **Claim before you start; release when merged** (section 9). Two packages may run at
   once only if their source sections don't overlap. The second to merge rebases.
   Conflicts are then confined to the `import` block at the top of `main.js`: keep both
   sides.
8. Don't commit secrets. Don't add runtime dependencies without the owner's approval.

---

## 3. Tooling (built in phase 0)

| Command | What it does |
|---|---|
| `npm run lint` | ESLint, but only correctness rules: `no-undef`, `no-redeclare`, `no-dupe-keys`, `no-import-assign`. **This is the safety net.** `vite build` succeeds even when a moved function lost its import; it only crashes when someone clicks that button. Lint catches it. |
| `npm test` | Vitest via `tools/vitest.mjs`. Always use `npm test`, not bare `npx vitest`: on Windows a lowercase `c:\` working directory makes every test fail with "Cannot read properties of undefined (reading 'config')". The wrapper fixes the drive letter. |
| `npm run check` | lint → test → build. |
| `npm run smoke` | **The test deployment.** Builds, serves `dist/` with `vite preview`, loads 2026necmp1 from its archive in a real browser (Edge/Chrome via `playwright-core`), and walks all 49 steps: every view, tab and sub-tab, computing the watch list, the backtest, local EPA, the route analytics, a team detail, a match and a match prep card. It fails on **new** console errors or exceptions *and* on **any change in the visible page text** at any step, compared with `tests/smoke-baseline.json` (recorded from pre-refactor code). Math.random is seeded and the clock frozen, so runs repeat exactly. Screenshots and text are written to `tools/.smoke/`. External requests are blocked. `--update` re-records the baseline: do that only for an intended visible change, and say so in the commit. |
| `npm run smoke -- --live` | Real network: after loading the event it runs the sync actions (TBA schedule, OPR, match breakdowns; Statbotics) and checks each one stored data. No baseline comparison, since live data changes; it fails only on exceptions or a sync that stored nothing. Use it for any change to `src/api/` or the sync code, and compare with the same run on `main` (Phase 3: identical, including 3 pre-existing console errors). |
| `node tools/decls.mjs list [file]` | Every top-level declaration with its line range, under the file's section banners, plus top-level **statements** (load-time code) marked `stmt`. Use it to plan a package. |
| `node tools/decls.mjs move <from> <to> <names…> [--dry-run]` | Cuts the named declarations (with their comment blocks) into `<to>`, adds `export`, and adds `import { … }` to `<from>` for names it still uses. Warns about `let`s that need the state object, and about load-time statements left behind. Refuses to write if the cut doesn't balance. |
| `node tools/decls.mjs deps <file> [names…]` | For each top-level declaration: the names of `<file>` it **needs** and the declarations it is **used by** (scope-resolved; names already imported from modules are not listed). Run it before planning a move: a group can leave `main.js` only if everything it needs moves with it or already lives in a module. |
| `node tools/to-state.mjs <file> --group "…" <names…>` | Moves top-level `let`s onto `state` in `src/core/state.js`, rewriting only references that resolve to them (eslint-scope), so same-named locals and properties are untouched. Use it when `move` warns that a `let` is still assigned in `main.js`. |

How lint knows about globals: `eslint.config.js` scans the app sources for
`window.name =` and treats each `name` as a global, plus browser globals, `YT`
(YouTube API) and `LZString` (CDN script tag). So a bare call to a `window` handler
lints clean wherever it lives, which is correct, because it is a global at runtime.

Proven in phase 0: moving `computeLocalOPR` etc. out and deleting the import left
`vite build` passing but produced 14 `no-undef` errors.

---

## 4. Baseline facts (measured Dec 2026)

- `main.js`: 17,629 lines; 295 top-level functions, 112 top-level `let`, 111 `const`,
  165 `window.*` handlers. Built bundle 885 KB (gzip 265 KB).
- `index.html`: 134 inline event handlers. `main.js` generates ~133 more in HTML strings.
- **Section banners don't match their contents.** For example, the "Draft" banner also
  holds the team-detail state and tabs, and "SCHEDULE SUB-TABS" holds the watch-list
  state. Use the map in section 6, not the banners.
- **39 top-level `let`s are written from outside their own section.** These are the
  state-object candidates (section 5.1):
  `routesRenderedFor watchListDirty wlPreEventCache wlDetailCache _tbaGotFreshData
  nexusMatchCache wlComputedAsOf wlCalibrationBeta wlMatchesRenderedFor activeTeamData
  activeTBAData lastDetailDataSubTab _tracksManifest _tbaLastFreshMs prepChartInstance
  breakdownRadarChartRed breakdownRadarChartBlue _bannerMatchTime _autoSyncTimer
  _autoSyncTick _autoSyncCountdown _statboticsJitterTimer _statboticsJitterFireAt
  _statboticsLastMs _localEpaLastMs _snapshotStale _archiveCheckTimer teamChartInstance
  dashboardChartInstance tbaChartInstance matchInfluenceChartInstance watchListCutoff
  wlYourCollapsed wlOtherCollapsed wlStandingsCollapsed performanceChart
  matchesChartInstance rpTimelineChart activeTeamNumber`
- **24 top-level statements run at load time.** Their order matters:

  | Where (Dec 2026 line) | Statement | Destination |
  |---|---|---|
  | 9, 13, 21 | `db.version(n).stores(...)` | `core/db.js` (with `db`) |
  | 830–836 | chip long-press `pointerdown/move/up/cancel` + `click` listeners | `ui/team-chips.js` `init()` |
  | 4750 | `displayTeams();` | `features/home/dashboard.js` `init()` |
  | 7762 | `popstate` listener | `core/nav.js` `init()` |
  | 7819 | document `click` listener (nav/menus) | `core/nav.js` `init()` |
  | 10823 | `fullscreenchange` listener | `features/tools/field-drawing.js` `init()` |
  | 14740 | window `message` listener | owner of the YouTube/route-watch code; check before moving |
  | 14828–14830 | `online`/`offline` listeners + offline route `setInterval` | `features/rtrack/offline-routes.js` `init()` |
  | 17590 | `bootApp();` | `src/main.js` |
  | 17600–17623 | `DOMContentLoaded`, initial `switchView`, event key restore, `checkEventArchive`, service worker, `resize`/`orientationchange` | `src/main.js` |

---

## 5. Conventions

### 5.1 Shared mutable state → `src/core/state.js`

An imported `let` is read-only in the importing module (`no-import-assign` catches it).
Every variable that more than one module **assigns** lives on one object:

```js
// src/core/state.js
// Mutable app state shared across modules. Group by feature; one comment per field
// saying who writes it. Read and write as state.x -- never destructure (it copies).
export const state = {
    // team detail (written by team-detail/*, local EPA, route metrics)
    activeTeamNumber: null,
    activeTeamData: null,
    activeTBAData: null,
    lastDetailDataSubTab: null,
    // watch list (written by watchlist/*, adjustments, draft)
    watchListDirty: true,
    // ...
};
```

Migration of one variable: add the field with the **same initial value**, delete the
`let`, and replace every read and write `x` with `state.x`. Use a word-boundary
search-and-replace, then check each hit isn't a property (`foo.x`) or object key
(`{ x: … }`). A variable written by only one module stays a module-level `let` there,
exported read-only if others read it.

### 5.2 Charts → `src/core/charts.js`

```js
const charts = {};
// Destroy whatever chart is registered under `name`, then create the new one.
export function replaceChart(name, canvas, config) {
    charts[name]?.destroy();
    charts[name] = new Chart(canvas, config);
    return charts[name];
}
export const getChart = name => charts[name] ?? null;
export function destroyChart(name) { charts[name]?.destroy(); delete charts[name]; }
```

Each `xChartInstance` global becomes a name (`'team'`, `'prep'`, `'tba'`,
`'performance'`, …). Remember `prepChart` highlighting must call `.update()`, not
`.update('none')` (see `CLAUDE.md`).

### 5.3 Load-time code → `init()`

A module never does work at import time, apart from defining things and assigning
`window.*` handlers. Statements from the table in section 4 go into an exported
`init()` in the owning module. `src/main.js` calls the `init()`s **in the same order the
statements ran before**.

### 5.4 Calls between features

- A feature may import and **call** another feature's exported functions. It must not
  call them while the module is first loading. Circular imports of functions are then
  safe, because function declarations are hoisted and bindings resolve when called.
- **Never** read another module's `const`/`let` during module evaluation. With a cycle
  this throws a "Cannot access before initialization" error.
- Screen-to-screen navigation (open team detail, open match prep, back) goes through
  `core/nav.js` or the existing `window.*` handler, not deep imports.

### 5.5 File header

Each new module starts with a 2–5 line comment: what it owns, what writes its state, and
which `window.*` handlers it defines.

---

## 6. Target layout and declaration map

Section constants (`AR_*`, `ZN_*`, `DF_*`, `INSPECT_*`, `WATCH_*`, …) travel with the
functions that use them. "Banner" refers to the section banner in `main.js` as of
`824841d`. Run `node tools/decls.mjs list` for current line numbers.

```
src/
  main.js                    boot: imports, init() calls in order, bootApp, DOMContentLoaded, SW
  core/
    db.js                    db + db.version(...) blocks                         [banner 1]
    env.js                   TBA_BASE, TBA_KEY, NEXUS_KEY, YT_KEY                [banner 2]
    state.js                 shared mutable state (5.1)                          [new]
    charts.js                chart registry (5.2)                                [new]
    format.js                escapeMobileText, galleryEsc, parseCSV, _fmtAgo, _dfPct
    nav.js                   switchView, currentView, previousView, navLayer*, pushNavState,
                             pushCurrentRightPanel, popRightPanel, matchOrder, cmpMatch,
                             shortKey, setStepNav, attachStepSwipe, stepTo, routeMatchKeys,
                             routeNeighbors, setTeamNav, setMatchNav, updateDetailBackButton,
                             goBack, DEEP_LINKS; init(): popstate + click listeners
    notify.js                fireNotif, updateNotifBtn, initNotifications, toggleNotifications,
                             currentFocusedTeam                                  [NOTIFICATIONS]
    ui-prefs.js              setUIMode, initUIMode, setColorMode, initColorMode,
                             toggleConfigPanel, rerollQuip, toggleQuipsEnabled, getQuipUserSeed,
                             positionMobileTabBars, positionMobileSubTabs
  ui/
    team-chips.js            TIER_BG, TIER_STYLE, tierBadge, OWN_TEAM, ownStar, epaRankTier,
                             mobileTeamChip, CHIP_*, _chipPress*; init(): chip listeners
  api/
    tba.js                   fetchTBA, _tbaCache, fresh-data flags (→ state)
    statbotics.js            STATBOTICS_*, statboticsBases, fetchStatbotics,
                             statboticsSourceLabel/Note, getMatchHistory, _sbDownUntil,
                             lastStatboticsSource
    nexus.js                 NEXUS INTEGRATION + Nexus REST API banners, getNexusEventKey,
                             saveNexusEventKeyOverride
    sheets.js                getScoutingSource, getPitSource, getScoutingColumnOverrides,
                             sheetsInputToCsvUrl
    relay.js                 RELAY_KEY, RELAY_BAKED, relayUrl, _relayIdx, OFFLINE_*,
                             relayTracksIndex, _relayIndex, CONTROL_TOKEN_KEY, AGENT_ID_KEY,
                             controlToken, relayAgents, postControl, waitForAgentReceipt,
                             newNonce, sendAgentCommand, postJob
  analytics/                 pure: no DOM, no db (take data in, return data out). Tests required.
    ceiling.js               fitExponentialGrowth, getBootstrappedCeiling
    opr.js                   computeLocalOPR, gaussianElim
    local-epa.js             computeLocalEPA (separate db reads from the maths if feasible
                             on a FOLLOW-UP branch; first move it as-is)
    match-influence.js       computeMatchInfluences
    watchlist.js             [WATCH LIST ENGINE] getEffectiveThresholds, wl* functions
    calibration.js           btNormalCDF, btP, btChi, btSpiegelhalter, btHosmerLemeshow, btWilson
    tracks/
      geometry.js            _trackFlip, _trackNorm, applyFieldOrientation, autoEndOf,
                             AUTO_END_DEFAULT, _camPoints
      auto-routines.js       [AUTO ROUTINES] all except renderAutoRoutines
      zones.js               [ZONE PRESENCE] + zonePresence, _znShares
      defense.js             [DEFENSE AND INTERACTION] + _dfQuadrant, _dfMemo
      driving.js             [DRIVING]
      inspect.js             INSPECT_*, inspectBudget, _alpha, inspectSeries, inspectSuspects
  features/
    event/
      selector.js            [EVENT SELECTOR], updateAppEventKey, PUBLIC_ARCHIVE_TYPES
      sync.js                syncProjections, syncStatboticsLive, _fetchAndStoreWebcasts,
                             syncSchedule, setSyncTimestamp, processTeamPerformance,
                             syncTBAOPR, syncTBAMatches, [Auto-sync] banner,
                             _updateAutoSyncStatus, toggleAutoSync
      local-epa-ui.js        isLocalEpaEnabled, teamHasSbEventData, localEpaBadge,
                             _capturePreEventEPA, updateLocalEpaUI, toggleLocalEpa
      clear.js               clearCache, _clearTrackCache, _silentClearEvent, clearEvent,
                             clearScouting, runManualAnalysis
    scouting/
      sync.js                [Scouting data sync] minus archive functions; syncPitData,
                             _syncPitDataForEvent, sheet URL handlers
      archive.js             importArchiveBundle, updateOBEStatus, findArchiveUrl,
                             checkEventArchive, loadEventArchive, _recordLocalArchive,
                             _downloadBundle, showArchiveSummaryModal, saveArchiveBundle
      adjustments.js         buildAdjBundle, applyAdjBundle, exportAdjBundle, importAdjFile,
                             shareAdjLink, checkAdjustmentsFromURL
      fusion.js              getScoutingComments, deduplicateTeamRows, getTeamIgnoredKeys,
                             refilteredFusedStats, computeScoutingFusion
      data-tab.js            switchDataTab, toggleDataChart, renderScoutingSection,
                             sortScoutingBy, setScoutingTableView/Format, renderScoutingChart,
                             displayScoutingTeams, switchScoutingSubTab
      curation.js            renderCurationTab
      notes.js               getTeamNotes, getTeamNotesMap, getTeamNote, noteDisplayText,
                             allNoteDisplayLines, _getEventNotes, _saveEventNote,
                             _deleteEventNote, saveTeamNote, renderNotesTab, collapseAllNotes,
                             expandAllNotes, setNotesMode, filterNotes, showNoteEditorModal,
                             _saveNoteFromModal, editNoteRow, deleteNoteRow, NOTE_TA_STYLE,
                             NOTE_BTN, renderNoteSection, overview note editor handlers
    home/
      banner.js              updateBannerTick, updateHomeBanner, openNextOwnMatchPrep,
                             mobileAllianceMarkup, mobileLiveMatchCard, renderLiveEventHome
      team-finder.js         openTeamFinder, renderTeamFinder, openMobileTeamProfile,
                             closeMobileTeamQuickView
      dashboard.js           switchHomeTab, sortGlanceBy, toggleDashboardCondense,
                             renderDashboardChart, renderAtAGlance, displayTeams, sortBy,
                             renderTeamChart, sortTBABy, renderTBAChart, displayTBATeams,
                             switchTBATab, renderMatchInfluenceChart,
                             renderMatchInfluenceTab, setGloballyIgnored; init(): displayTeams()
    schedule/
      schedule.js            displaySchedule, renderMobileScheduleCards,
                             updateScheduleCountdowns, switchScheduleTab, renderStreamsTab,
                             scheduleFilterActive, applyScheduleFilter, toggleScheduleFilter
      bracket.js             [BRACKET TAB] + list/visual/card banners
      match-prep.js          viewMatchPrep, closePrepView, renderPrepChart,
                             openScoutingBreakdown, closeScoutingBreakdown, currentPrepMatch,
                             prep-note handlers (renderPrepNoteSection, togglePrepNote, ...,
                             _updateNoteToggleBtn), highlightTeam, refreshPrepHighlight
      match-detail.js        viewMatchDetail, closeMatchDetail, renderMatchTracks, FLAG_KEY,
                             readFlags, writeFlags, mountFollowupFlags, openLightbox,
                             closeLightbox
      video.js               getYTPlaybackRate, ytSpeedBar, setYTPlaybackRate,
                             applyYTPlaybackRate, loadYTEmbed, loadYTEmbedAtTime,
                             findStreamForMatch, loadYTApi, _ytApi, _YT_ID_RE
    watchlist/
      panel.js               buildWLControlsHTML, showWatchListStale, renderWatchList,
                             saveWatchRPThreshold, resetWatchRPThresholds, setWatchListCutoff,
                             applyWLCalibration, toggleWLSection, computePreEventSnapshot,
                             resetPreEventSnapshot, _setSnapshotStale
      backtest.js            btEventCache, btFetchEventData, runBacktest, toggleAlgoSection
    team-detail/
      index.js               viewTeamDetail, fitDetailLabel, switchDetailTab,
                             switchDetailDataSubTab
      overview.js            renderOverview, fetchAndCacheTeamPhoto, PHOTO_STYLE
      pit.js                 renderPitTab
      matches.js             renderWLMatchesTab, setMatchChartYMode, renderMatchesTab
      scouting.js            renderScoutingTab
      tba.js                 renderTBADetail
      epa.js                 refreshDetailEpaCard, refreshEPADisplays, setIgnoredMatch,
                             setScoutingIgnore, renderChart, getEventColor, eventColorCache,
                             palette
      routes.js              renderTeamRoutesTab, toggleRoutesAllEvents, toggleRoutesAuto,
                             renderZonePresence, _znBar
    picks/
      picklist.js            [Pick List] + sortPickListBy
      draft.js               DRAFT_*, draft* functions, loadTBAAlliances, renderAlliancesTab,
                             renderDraft
    tools/
      tools-tab.js           switchToolsTab
      dev.js                 refreshLocalEPADebug, refreshFusionDebug, renderDevTab,
                             devTestNotif, devApplyStreamSeekTest, devResetStreamSeekTest,
                             applyTimeMachineSnapshot
      field-drawing.js       [Field Drawing Tab]; init(): fullscreenchange
    rtrack/
      tracks-data.js         _TRACK_SHADES, trackColourFor, _fetchRelayTracks,
                             loadMatchTracks, loadTracksManifest, _tracksManifest*
      offline-routes.js      [ROUTES FOR THE LOADED EVENT]; init(): online/offline/interval
      gallery-review.js      [Reviewed appearance gallery queue]
      relay-control.js       agentHealth, resolveEventStream, renderJobLines, cancelRelayJob,
                             _agent*, galleryScopeEvent, agentDetectedSet,
                             refreshAgentDetected, relayLiveParts, RELAY_PANEL_*,
                             startRelayPanelRefresh, renderRelayControl, resetCuration
      tracks-tab.js          _tracksBySpeed, toggleTracksBySpeed, inspectMatchAt, _trkFilter,
                             TRK_*, trkStateMatches, renderTracksTab
      field-render.js        renderFieldRoutes, _trackSizeCanvas
      fullscreen.js          [full-screen routes]
      watch.js               [WATCH] minus video.js items: routeVideo, hasCameraView,
                             renderCameraRoutes, open/closeRouteWatch
      inspector.js           _inspect, open/closeRouteInspector
      route-metrics.js       renderRouteMetricsTab, _rmRender, _rmTable, RM_*, _rmSub,
                             _rmSort, routeQuadrantChart, renderAutoRoutines
```

If a declaration isn't listed, put it with its main caller and add it to this map on
your branch.

---

## 7. Work package recipe

1. **Claim** the package in section 9 (your name/agent id, branch, date). Pull `main`.
2. `node tools/decls.mjs list main.js`. Find the declarations for your package in
   section 6, and note any `stmt` lines that belong to it.
3. Dry-run the move:
   `node tools/decls.mjs move main.js src/<path>.js <names…> --dry-run`.
   Read the warnings:
   - `let … still used in main.js` → move that variable into `state.js` first (5.1), or
     include all its writers in this package.
   - `top-level statement left … uses …` → put that statement into the module's `init()`
     and call it from the boot sequence at the same point (5.3).
4. Run it for real, then `npm run lint`. For each `no-undef` in the new module, add an
   import from where that name now lives. If it still lives in `main.js`, either move it
   in this package or pass it as a parameter. **Never import from main.js.**
5. Add the module's header comment (5.5). Update section 6 if anything differed.
6. `npm run check`, then `npm run smoke`. A move must leave the smoke output identical:
   no new errors and no changed page text. If the smoke test doesn't reach the screens
   your package touches, add steps (record them on the commit *before* your move with
   `--update`, so the baseline comes from unmoved code). The manual list in section 8
   covers anything it can't drive.
7. Analytics packages: add tests in `tests/` using `tests/fixtures.js` (real archives in
   `public/scouting/`). Aim for at least one real-data test per exported function.
8. Commit with the message `refactor(<area>): move <what> to src/<path>`. In the commit
   body, list what moved and the smoke test done. Push the branch and wait for its
   **Check** run to pass (Actions tab). Mark the package "ready" in section 9.
9. **Merge** (one package at a time, since `main` deploys on push):
   ```bash
   git switch main && git pull --ff-only
   git switch <branch> && git rebase main && npm run check
   git switch main && git merge --ff-only <branch>
   git push origin main          # deploys; confirm the "Deploy to GitHub Pages" run passes
   git branch -d <branch> && git push origin --delete <branch>
   ```
   If the rebase conflicts, it will be in `main.js`'s `import` block: keep both sides.
   Then mark the package "done (commit)" in section 9.

---

## 8. Smoke test (manual, ~5 minutes, in `npm run dev`)

Load event `2026necmp1` from the archive (event selector), then check that there are no
errors in the console and:

- [ ] Home: banner, dashboard table + chart, TBA tab, match influence tab
- [ ] Schedule: list, filter, countdowns, bracket (list + visual), streams
- [ ] Match prep card for one match: chart, highlight a team, notes
- [ ] Match detail modal: score breakdown, RP rows, tracks/flags
- [ ] Watch list: render, change a threshold, backtest
- [ ] Team detail for one team: every tab and data sub-tab, ignore a match, routes
- [ ] Data tab: scouting table/chart, curation, notes; Data > Routes sub-tabs
- [ ] Pick list (drag one team) and draft (pick, undo, reset)
- [ ] Tools: dev tab, field drawing, tracks tab, relay control (renders without a relay)
- [ ] Route inspector, full-screen routes, watch-with-video open and close
- [ ] Reload: state persisted, back button / deep link works

You only need the sections your package touches, plus "Reload".

---

## 9. Phases and status board

Status: `todo` → `claimed (who, branch)` → `ready (branch, Check green)` → `done (commit)`.
Packages marked **∥** can run alongside any other ∥ package in the same phase.

### Phase 0 — Safety net
| # | Package | Status |
|---|---|---|
| 0.1 | ESLint (`no-undef` etc.), `npm run lint` | done (branch `refactor/phase-0-safety-net`) |
| 0.2 | Vitest + `tools/vitest.mjs` + tests for `games/` (19 tests) | done (same) |
| 0.3 | `tools/decls.mjs` (list/move), trial-run on `computeLocalOPR` | done (same) |
| 0.4 | CI: `check.yml` on branch pushes; lint+test before deploy; Node 22 | done (same) |
| 0.5 | `package.json` `"type": "module"` | done (same) |
| 0.6 | `npm run smoke`: browser smoke test of the production build, with page-text fingerprints; baseline from pre-refactor code | done (same) |

### Phase 1 — Core (sequential; everything depends on it)
| # | Package | Depends on | Status |
|---|---|---|---|
| 1.1 | `core/db.js` (with its `db.version` statements), `core/env.js`, `core/format.js` | 0 | done (`9d660a0`) |
| 1.2 | `core/state.js`: 29 shared `let`s via `tools/to-state.mjs` (the 10 chart variables went to 1.3) | 1.1 | done (`adae628`) |
| 1.3 | `core/charts.js`: 12 chart globals → `replaceChart` / `getChart` / `destroyChart` | 1.2 | done (`ecd482a`) |
| 1.4 | `core/nav.js`, `core/notify.js`, `core/ui-prefs.js`, `ui/team-chips.js` (+`initTeamChips()`). **Deferred** to the phase that moves the screens they render: `switchView`, `routeMatchKeys`, `routeNeighbors` (→ nav.js), `setUIMode`, `toggleQuipsEnabled` (→ ui-prefs.js) | 1.2 | done (`76b3a28`) |

### Phase 2 — Analytics (pure, with tests)
| # | Package | Status |
|---|---|---|
| 2.1 ∥ | `analytics/ceiling.js`, `analytics/opr.js` | done (`6e9886d`) |
| 2.2 ∥ | `analytics/watchlist.js`, `analytics/calibration.js`, plus `analytics/ignored.js` (`getTeamIgnoredKeys`, a pure accessor the engine needs). Tests: 77. | done (`6e9886d`) |
| 2.3 ∥ | `analytics/match-influence.js` | done (`6e9886d`) |
| 2.4 ∥ | `analytics/tracks/*`: geometry, auto-routines, zones, defense, driving, inspect (84 declarations). `_dfMemo` and `_dfQuadrant` turned out to be UI and stay with the route-metrics screen. | done (`b1210c3`) |
| 2.5 | `analytics/local-epa.js`: `replayLocalEPA()` is the pure replay; `computeLocalEPA` in main.js keeps loading, db writes and UI refresh. A split, not a pure move, verified identical by the smoke test. | done (`739711d`) |

### Phase 3 — API clients
| # | Package | Status |
|---|---|---|
| 3.1 ∥ | `api/tba.js`, `api/statbotics.js`, `api/sheets.js` | done |
| 3.2 ∥ | `api/nexus.js`: URL, enabled flag, live-status fetch, event key. Polling and applying status to the screens are UI → phase 4 (home/schedule); `saveNexusEventKeyOverride` is a form handler → bracket. | done |
| 3.3 ∥ | `api/relay.js` (18 declarations). `sendAgentCommand` re-renders the tracks tab → stays for 4.1. | done |

### Phase 4 — Features (done on one branch, one commit per group)

The screens turned out to be one strongly connected component: nine packages calling
each other in cycles (only the watch list was a leaf). So the package-by-package rule
"never import from main.js" was relaxed *during* the phase: a moved module could import
what it still needed from main.js (a circular import — safe because function
declarations are hoisted and moved modules only define things at load), and main.js
exported those names through one bridge line that `tools/decls.mjs move` maintained and
re-wired as names moved on. At the end no module imports main.js and the bridge is gone.

| # | Package | Status |
|---|---|---|
| 4.1–4.3 | `features/rtrack/`: gallery-review, relay-control, tracks-tab, tracks-data, offline-routes, field-render, inspector, fullscreen, watch, route-metrics | done (`94fc659`) |
| 4.9 | `features/scouting/`: notes, fusion, adjustments, archive, curation, data-tab, sync | done (`5a13f37`) |
| 4.6 | `features/team-detail/`: index, overview, matches, scouting, pit, tba, epa, routes | done (`a413eec`) |
| 4.7 | `features/schedule/`: schedule, bracket, match-prep, match-detail, video, nexus-live (+ `check1768QueueNotifications` → core/notify) | done (`fc27988`) |
| 4.8, 4.10a | `features/home/` (banner, team-finder, dashboard), `features/event/` (selector, sync, local-epa, clear) | done (`8fb6cbe`) |
| 4.4, 4.5, 4.10b | `features/picks/`, `features/watchlist/`, `features/tools/`, and `features/shell.js` (switchView, setUIMode, toggleQuipsEnabled — the router calls every screen, so it sits in the feature layer, not core) | done (`abd4017`) |

Result: main.js 15,153 → 494 lines, all startup code (imports, load-time listeners,
`bootApp`). Caught on the way: two moved modules were imported by nothing, so their
`window.*` handlers never registered — `tests/module-graph.test.js` now guards that.

### Phase 5 — Boot (done)
| # | Package | Status |
|---|---|---|
| 5.1 | Load-time listeners → `initNavigation`, `initConfigPanel`, `initFieldDrawing`, `initTracksTab`, `initOfflineRoutes`, called at the same points. 13 doc comments the phase-4 moves had stranded returned to their code. 219 unused import names pruned (imports whose names were all unused kept as bare imports, so load order is unchanged). Empty banners removed; `main.js` → `src/main.js` (198 lines); `index.html`, lint, tests and tools updated; `CLAUDE.md` architecture rewritten. | done |

Phase 5 follow-ups (found while writing the module headers): **all done** on
`refactor/phase-5-followups`. None changed behaviour: the smoke test was identical at all 55 steps.
- ~~Module headers~~: every module now has one.
- ~~Hidden dependencies~~: 72 screen-to-screen calls that went through `window.*` are now
  imports. The callees became exported named functions that still register on `window`.
  `trackColourFor` (pure) moved to `analytics/tracks/geometry.js`, and its `window` copy
  was dropped. The 10 calls left are from `core/nav.js`, `core/ui-prefs.js` and
  `ui/team-chips.js` up into screens, and they stay on `window` on purpose.
  `tests/module-graph.test.js` now fails on any new feature-to-feature `window.*` call.
- ~~Over-exported `let`s~~: 68 that no other module imports are now module-private.
- ~~Placement~~: `runManualAnalysis` moved to `team-detail/epa.js`. The backtest panel's
  markup is now `buildBacktestPanelHTML` in `watchlist/backtest.js`.
- ~~Readability~~: locals named `state` were renamed: `draft` in `picks/draft.js`, and
  `teamStateRow`/`teamState`/`label`/`rowStatus` in `gallery-review.js`.
- ~~Bare imports~~: 58 removed from `src/main.js`, which drops it from 198 lines to 141.
  The one kept is `features/scouting/sync.js`, which nothing else imports. Removing them
  was safe because no module does order-dependent work at load. A new test enforces that:
  top-level code may only declare, assign `window.*`, or (in `db.js`) define the schema.
  Follow-ups (not bugs) listed under §10 remain open.

### Phase 6 — Optional, each needs owner sign-off
- Lazy-load `features/rtrack/*` and `features/tools/*` with dynamic `import()` behind
  stub `window` handlers. This would clear the 885 KB chunk warning.
- Split the CSS out of `index.html` into `styles/`.
- Replace inline `onclick` with delegated `data-action` handlers.
- Then turn on more lint rules (`no-unused-vars`).

---

## 10. Known hazards and notes

- **Hoisting is per-module.** Inside `main.js`, a function defined at line 15,000 can be
  called at line 100. Across modules it needs an import (lint tells you).
- **Load-time reads across modules.** `const X = someOtherModuleConst * 2` at the top of
  a module can throw a "Cannot access before initialization" error with circular
  imports. Compute it inside a function, or import from a lower layer only.
- **`window.foo` called inside the app as `foo()`.** These still work after a move,
  because they are globals. Don't convert them to imports in a move branch.
- **Chart.js and hidden canvases.** The performance chart renders lazily when its tab
  opens, so keep that behaviour.
- **Line endings.** Files are LF in the working tree and git converts to CRLF on
  Windows. `tools/decls.mjs` preserves whatever the source uses.
- **Don't pick names that already exist in other modules.** Lint's `no-redeclare` only
  sees one file.
- **Pre-existing:** `npm audit` reports 4 high-severity issues in Vite's dev-only
  `postcss`/`nanoid`. Not shipped to users; fix separately with `npm audit fix`.
- Bugs found during the refactor: list them here with file and function, then fix on
  their own branch.
  Found so far (not fixed; each needs its own branch, and fixing it changes the smoke
  baseline on purpose):
  - ~~**Archived teams have no `epa` field.**~~ — fixed in `importArchiveBundle` (only the
    2026necmp1 archive was affected). Live sync stores Statbotics data as
    `team.epa` (`syncProjections` / `syncStatboticsLive`), but the published archives
    (e.g. 2026necmp1) have only `eventEPA`. The watch list engine reads
    `teamsMap[tn].epa.total_points.sd` and `.epa.breakdown[fuelEPAKey]`, so for an
    archive-loaded event every alliance uses the fallback spread and every team counts
    as 0 fuel for threshold RPs. Fix: map `eventEPA` → `epa` in `importArchiveBundle`.
  - ~~**`wlSimulateMatch` tie handling leans red**~~ — fixed: tie when the margin rounds to 0.
  - ~~**`wlComputeImpact` ignores ties**~~ — by design, now documented in the code: ties
    are ~0.4% of outcomes, and a max-over-outcomes metric would let them dominate.
  - ~~**`btChi2P` inaccurate at df 1–2**~~ — fixed: exact closed forms for whole-number df.
  - ~~**`fitExponentialGrowth([])` loops forever**~~ — fixed: returns the fallback.
  - ~~**`computeLocalOPR` checks only `redScore`**~~ — fixed: such matches are skipped.
  - ~~**`computeMatchInfluences` includes playoff matches**~~ — by design, now documented:
    the app's local OPR (recomputed when matches are ignored) includes playoffs too.
  - ~~Flat EPA data misses the ceiling fallback~~ — fixed (k must exceed 1e-9).
    Singular OPR systems: by design, now documented on `gaussianElim` (an unplayed team
    gets 0 while the rest solve normally; returning null would lose that).
  Fixed during phase 2: `computeMatchInfluences` and `core/nav.js` used `db` without
  importing it (it worked through `window.db`). Lint now requires an import for any name
  a module exports, even if it is also mirrored onto `window`.
  Follow-ups (not bugs): pass `wlCalibrationBeta` into the watch list engine instead of
  reading `state`; `refreshLocalEPADebug` duplicates the local EPA replay with logging,
  so make it call `replayLocalEPA` with a logging hook.
