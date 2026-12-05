// Mutable state shared between modules. ES module imports are read-only bindings, so a
// variable that more than one module ASSIGNS lives here instead (docs/REFACTOR_PLAN.md
// section 5.1). Always read and write it as state.name -- never destructure it, which
// takes a copy. Group fields by feature, with a comment saying who writes them.

export const state = {
    // TBA sync freshness (api/tba, auto-sync, scouting helpers)
    _tbaGotFreshData: false, // reset per _runTBASyncs cycle
    _tbaLastFreshMs: null, // timestamp of last non-304 TBA response

    // Nexus live status (nexus, event selector, adjustments)
    nexusMatchCache: {}, // matchKey → { status, isQueuing }

    // auto-sync, Statbotics jitter and local EPA timers (event/sync, local EPA)
    _autoSyncTimer: null,
    _autoSyncTick: null,
    _autoSyncCountdown: 0,
    // Statbotics is triggered by TBA non-304s, not a fixed clock.
    // A random 3–5 min per-device jitter spreads load across devices.
    _statboticsJitterTimer: null, // one-shot setTimeout
    _statboticsJitterFireAt: null, // epoch ms when it will fire
    _statboticsLastMs: null, // epoch ms of last completed syncStatboticsLive
    _localEpaLastMs: null, // epoch ms of last completed computeLocalEPA
    _snapshotStale: false, // true when EPA/OPR changed since last prediction recompute
    _archiveCheckTimer: null, // debounce for checkEventArchive

    // home banner (banner, adjustments)
    _bannerMatchTime: null,

    // watch list (watchlist panel, adjustments, draft, local EPA)
    watchListDirty: true,
    watchListCutoff: null, // null = live mode; integer = treat matches > N as unplayed
    wlYourCollapsed: false,
    wlOtherCollapsed: false,
    wlStandingsCollapsed: false,
    wlDetailCache: null,
    wlPreEventCache: null,
    wlComputedAsOf: null, // label shown in banner, e.g. "Q12" or null for pre-event
    // Linear calibration factor: p_cal = 0.5 + wlCalibrationBeta*(p - 0.5).
    // 1.0 = no correction; <1.0 = shrink toward 50% (fixes overconfidence).
    // Set by runBacktest → applyWLCalibration(), resets to 1.0 on page load.
    wlCalibrationBeta: 0.982,
    wlMatchesRenderedFor: null,

    // team detail (team-detail/*, local EPA, route metrics)
    activeTeamNumber: null,
    activeTeamData: null,
    activeTBAData: null,
    lastDetailDataSubTab: 'epa',
    routesRenderedFor: null,

    // route tracks manifest (rtrack/tracks-data, scouting sync, adjustments)
    _tracksManifest: null,

    // navigation (nav, match detail, team detail tabs)
    _activeMatchKey: null,
    lastDetailTab: 'overview',
};
