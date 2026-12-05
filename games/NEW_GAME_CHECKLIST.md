# New game checklist

What has to change to support a new FRC season. Written in December 2026 against the
2026 (REBUILT) code, for the 2027 game. Code locations are given by **function or
constant name**, not line number: `main.js` is due to be split into modules, and line
numbers would go stale.

Tick items off as they land. When a whole section is done, record what the new season
actually needed in the "Notes for next year" section at the bottom.

The rule that makes this list shorter every year: **game knowledge lives in
`games/<year>_<name>.js`, never in `main.js`.** If you find yourself writing a 2027
field name in `main.js`, add a config hook instead.

---

## 1. Game config (`games/`)

- [ ] Copy `games/2026_rebuilt.js` to `games/2027_<name>.js`; set `year` and `name`.
- [ ] Register it in `games/registry.js` under `'2027'`. Configs are chosen from the
      event/match key's year by `getGameConfig()`, so nothing else needs registering.

### Scouting sheet
- [ ] `defaultColumns`: canonical field → sheet column header, for the new scouting form.
- [ ] `processRow(row, colMap)`: one sheet row → one observation.
- [ ] `aggregateTeam(rows)`: per-team averages and rates.
- [ ] `eventSources`: sheet URL, pit URL, any `columnOverrides` / `rowAdapter` for each event.

### TBA match data (needs the first published breakdowns, from week 0 or week 1)
- [ ] Pull one played match from TBA and record the breakdown's field names.
- [ ] `matchBreakdown.scoreRows(rbd, bbd)`: rows for the match detail modal.
- [ ] `matchBreakdown.bonusRPFields`: the boolean bonus-RP flags (`{ label, field }`).
- [ ] `resultRP`: win/tie/loss RP. It has been both 2/1/0 and 3/1/0. `allianceRP()` uses
      TBA's own `rp` when present, so this only matters as a fallback, but get it right.
- [ ] `periodActuals(bd)`: `{ auto, endgame }` actual points. **Endgame must be defined
      the same way as the endgame EPA/OPR** (in 2026 this was tower + endgame-window fuel).
      A mismatch here quietly biases the local EPA, which is the bug fixed in Dec 2026.
- [ ] Check: `allianceRP()` fallback agrees with TBA's `rp` on every played qual.

### TBA COPRs (needs an event with enough played matches)
- [ ] Sync TBA OPR once and copy the logged `[TBA COPRs] Available components`.
- [ ] `coprComponents: { auto, teleop, endgame }`: COPR names summed per period.
      COPR names are **not** breakdown field names. In 2026 the COPR
      `Hub Endgame Fuel Count` corresponded to `hubScore.endgamePoints` in a breakdown.

### Statbotics
- [ ] Check Statbotics v3's EPA breakdown keys for the new year. `main.js` reads the
      generic `auto_points` / `teleop_points` / `endgame_points` / `total_points`. Any
      game-specific key (2026: `total_fuel`) belongs in the config.

### Predictions and RP thresholds
- [ ] `rpThresholds`: `{ label, rpField, scoreComponent, threshold, fuelEPAKey }` per
      threshold RP (use `threshold: null` for binary RPs).
- [ ] `componentScores(bd)`: the alliance totals that `rpThresholds[].scoreComponent` names.

### Scouting × TBA fusion
- [ ] Decide which fusion each counted stat needs: `autoFuseStats`, `teleopFuseStats`,
      `splitFuseStats`, `robotFuseStats` (per-robot fields such as climbs), or a
      `fuseCustom` hook with `customFuseKeys` (and `enrichAggregateWithTBA` if needed).
- [ ] If a stat may be reported cumulatively, set `maxPerAlliance` so
      `detectCumulativeReportingMode()` can tell.

### EPA and display
- [ ] `computeEPABreakdown`, `computeFusedEPABreakdown`, `scoringWeights`,
      `computeMatchEPA`, `deriveFusedTotals`.
- [ ] `displayFields`, `functionalColumns`, `matchBreakdownColumns`.
- [ ] `renderScoutingDetail(...)` and `curationSection(...)`: the team-detail scouting
      panel and the data-curation section.

---

## 2. 2026 knowledge still in `main.js`

Move each of these into a config hook rather than editing in a 2027 version beside it.

- [ ] **Fused scouting table** in `renderScoutingTab()`: the "Auto/Tele/Endgame/Total
      Fuel" columns and `autoFuelFused` / `teleFuelFused` / `endgameFuelFused` keys,
      plus the section colour map keyed by `'Auto Coral'`, `'Teleop Algae'` and so on
      (2025 names).
- [ ] **Scouting breakdown radar** in `openScoutingBreakdown()`: auto EPA built from
      `autoFuelFused + autoClimbPts`.
- [ ] **Field zones**: `ZN_HUB_LO` / `ZN_HUB_HI` (2026 hub lines, x = 4.626 / 11.915 m)
      used by `zoneMatch()`, `_znZone`, `zonePresence()` and `renderAutoRoutines()`.
- [ ] **Defense score** (`defenseMatch()`, `defenseTeams()`): measures and thresholds
      were tuned on 2026gal "Defender?" calls. Re-validate before trusting it in 2027.
- [ ] **Field size fallback** `[16.541, 8.069]` in `_arResample()`, `_znOwnLow()`,
      `zoneMatch()` and `defenseMatch()`. That's actually the 2025 field, while the robot
      tracker uses 16.4592 × 8.2296 for 2026. Make it come from the config or the track file.
- [ ] **Default year** `'2026'` in `initFieldTab()`.
- [ ] **Field image**: add `public/field/2027-field.png` (referenced as
      `field/<year>-field.png`). Note `renderFieldRoutes()` tunes its shading to the 2026
      image's brightness.

Quick sweep to find stragglers:

```bash
grep -nE "2026|[Ff]uel|[Hh]ub|[Tt]ower|[Cc]oral|[Aa]lgae|energized|supercharged|traversal" main.js
```

---

## 3. Robot tracker (`robot-tracker/`)

- [ ] `src/rtrack/config.py`: `YEAR`, `FIELD_PNG`, `FIELD_LENGTH_M`, `FIELD_WIDTH_M`,
      `FIELD_CONVENTION`.
- [ ] `src/rtrack/autocal.py`: `LAYOUT`, the new WPILib AprilTag layout JSON.
- [ ] `src/rtrack/scoreboard.py`: re-measure the OCR region and period timing against the
      new broadcast overlay (it changes every year).
- [ ] `src/rtrack/export.py`: check for game-specific field features.
- [ ] Per-event camera calibration in `calib/`, and a new appearance gallery for the season.
- [ ] Re-check detector quality on the new robots and field before trusting routes.

---

## 4. Before the first event

- [ ] Week 0 data end to end: schedule, Statbotics/TBA sync, OPR + COPRs, match modal,
      RP table, pick list, draft, watch list predictions.
- [ ] Scouting sheet sync, fusion coverage and the scouting tab on a real sheet.
- [ ] `npm run build` passes, and a deploy to Pages loads.
- [ ] Update the game section of `CLAUDE.md` (COPR names, RP rules).
- [ ] Keys still valid: TBA, YouTube, Nexus, relay tokens (repo secrets for CI).

---

## Notes for next year

_Record here what the 2027 integration actually needed that this list missed._
