import Dexie from 'dexie';
import Chart from 'chart.js/auto';
import { replaceChart, getChart, destroyChart } from './src/core/charts.js';
import { getGameConfig, resolveColumnMap, aggregateScoutingData, processScoutingData, fuseScoutingWithTBA, indexObservationsByMatch, detectCumulativeReportingMode, allianceRP, resultRP, periodActuals, EVENT_SOURCES as SCOUTING_SOURCES } from './games/registry.js';
import { getTeamQuip, logFractionToTier, QUIP_TIERS } from './teamQuips.js';
import { db } from './src/core/db.js';
import { normaliseArchiveTeam } from './src/core/archive-compat.js';
import { TBA_BASE, TBA_KEY, NEXUS_KEY, YT_KEY } from './src/core/env.js';
import { parseCSV, escapeMobileText, _fmtAgo, galleryEsc, _dfPct } from './src/core/format.js';
import { state } from './src/core/state.js';
import { pushCurrentRightPanel, popRightPanel, pushNavState, cmpMatch, shortKey, setStepNav, attachStepSwipe, stepTo, setTeamNav, setMatchNav, navLayerOpen, navLayerClosed, navLayerBack } from './src/core/nav.js';
import { _firedNotifIds, fireNotif, initNotifications, check1768QueueNotifications } from './src/core/notify.js';
import { initUIMode, getQuipUserSeed, initColorMode, positionMobileTabBars, positionMobileSubTabs } from './src/core/ui-prefs.js';
import { TIER_STYLE, tierBadge, OWN_TEAM, ownStar, epaRankTier, mobileTeamChip, initTeamChips } from './src/ui/team-chips.js';
import { fitExponentialGrowth, getBootstrappedCeiling } from './src/analytics/ceiling.js';
import { computeLocalOPR } from './src/analytics/opr.js';
import { computeMatchInfluences } from './src/analytics/match-influence.js';
import { getTeamIgnoredKeys } from './src/analytics/ignored.js';
import { getEffectiveThresholds, wlStd, wlTeamFusionStats, wlAlliancePredictedScore, wlAllianceSigmaRel, wlCollectResiduals, wlComputeFuelOPR, wlSimulateMatch, wlComputeActualRP, wlSimulateStandings, wlComputeImpact } from './src/analytics/watchlist.js';
import { btNormalCDF, btSpiegelhalter, btHosmerLemeshow, btWilson } from './src/analytics/calibration.js';
import { _trackFlip, applyFieldOrientation, _trackNorm, _camPoints, AUTO_END_DEFAULT, autoEndOf } from './src/analytics/tracks/geometry.js';
import { AR_DT, AR_AUTO_S, AR_MIN_OBS_S, _arMovingCount, autoWindowOf, autoSpanOf, autoRoutines } from './src/analytics/tracks/auto-routines.js';
import { ZN_HUB_LO, ZN_HUB_HI, ZN_LONG_GAP, ZN_BIN_M, ZN_NAMES, ZN_COLOURS, _znOwnLow, _znZone, zonePresence, _znShares } from './src/analytics/tracks/zones.js';
import { DF_TO, DF_NEAR, DF_GOAL_W, DF_GOAL_RANGE, DF_MOMENT_S, defenseTeams } from './src/analytics/tracks/defense.js';
import { DV_MOVING, DV_TRIP_MIN, DV_MIN_SEEN_S, drivingTeams } from './src/analytics/tracks/driving.js';
import { INSPECT_DT, INSPECT_FAST, INSPECT_FIELD_S, INSPECT_FRAME_S, inspectBudget, _alpha, inspectSeries, inspectSuspects } from './src/analytics/tracks/inspect.js';
import { replayLocalEPA } from './src/analytics/local-epa.js';
import { fetchTBA } from './src/api/tba.js';
import { fetchStatbotics, statboticsSourceNote, getMatchHistory } from './src/api/statbotics.js';
import { getScoutingSource, getPitSource, getScoutingColumnOverrides, sheetsInputToCsvUrl } from './src/api/sheets.js';
import { getNexusUrl, isNexusEnabled, fetchNexusLiveStatus, getNexusEventKey } from './src/api/nexus.js';
import { RELAY_KEY, RELAY_BAKED, relayUrl, OFFLINE_MANIFEST, relayTracksIndex, _relayIndex, CONTROL_TOKEN_KEY, AGENT_ID_KEY, controlToken, relayAgents, postControl, waitForAgentReceipt, newNonce, postJob } from './src/api/relay.js';
import { galleryReviewItemsV2, hydrateGalleryAnswersV2, galleryAllianceReviewStats, renderGalleryReviewQueueV2 } from './src/features/rtrack/gallery-review.js';
import { _agentStatusDoc, galleryScopeEvent, agentDetectedSet, refreshAgentDetected, startRelayPanelRefresh, renderRelayControl } from './src/features/rtrack/relay-control.js';
import { renderTracksTab } from './src/features/rtrack/tracks-tab.js';
import { routeVideo } from './src/features/rtrack/watch.js';
import { loadMatchTracks, loadTracksManifest, routeNeighbors } from './src/features/rtrack/tracks-data.js';
import { renderRouteMetricsTab } from './src/features/rtrack/route-metrics.js';
import { _trackSizeCanvas, renderFieldRoutes } from './src/features/rtrack/field-render.js';
import { ROUTE_SYNC_EVERY_MS, _loadedEventKey, syncRoutesForOffline, paintOfflineRoutes } from './src/features/rtrack/offline-routes.js';
import './src/features/rtrack/inspector.js';   // registers its window.* handlers
import './src/features/rtrack/fullscreen.js';   // registers its window.* handlers
import { getTeamNote, noteDisplayText, allNoteDisplayLines, saveTeamNote, NOTE_TA_STYLE, NOTE_BTN, renderNoteSection, renderNotesTab } from './src/features/scouting/notes.js';
import { getScoutingComments, deduplicateTeamRows, refilteredFusedStats } from './src/features/scouting/fusion.js';
import { checkAdjustmentsFromURL } from './src/features/scouting/adjustments.js';
import { importArchiveBundle, updateOBEStatus, findArchiveUrl, checkEventArchive } from './src/features/scouting/archive.js';
import { renderCurationTab } from './src/features/scouting/curation.js';
import { renderScoutingSection, dataChartVisible } from './src/features/scouting/data-tab.js';
import './src/features/scouting/sync.js';   // registers its window.* handlers
import { refreshEPADisplays, renderChart, palette } from './src/features/team-detail/epa.js';
import { renderWLMatchesTab, renderMatchesTab } from './src/features/team-detail/matches.js';
import { renderOverview } from './src/features/team-detail/overview.js';
import { renderPitTab } from './src/features/team-detail/pit.js';
import { renderTeamRoutesTab } from './src/features/team-detail/routes.js';
import { renderScoutingTab } from './src/features/team-detail/scouting.js';
import { renderTBADetail } from './src/features/team-detail/tba.js';
import './src/features/team-detail/index.js';   // registers its window.* handlers
import { maybeAutoActivateNexus, updateNexusUI, _nexusStatusBadge, startNexusDirectPolling, initNexusIntegration } from './src/features/schedule/nexus-live.js';
import './src/features/schedule/bracket.js';   // registers its window.* handlers
import { ytSpeedBar, findStreamForMatch, _YT_ID_RE, loadYTApi } from './src/features/schedule/video.js';
import { mountFollowupFlags } from './src/features/schedule/match-detail.js';
import './src/features/schedule/match-prep.js';   // registers its window.* handlers
import { updateScheduleCountdowns, applyScheduleFilter, renderStreamsTab } from './src/features/schedule/schedule.js';
import { updateBannerTick, updateHomeBanner } from './src/features/home/banner.js';
import './src/features/home/team-finder.js';   // registers its window.* handlers
import { renderAtAGlance } from './src/features/home/dashboard.js';
import { updateAppEventKey, showEventSelector } from './src/features/event/selector.js';
import { _fetchAndStoreWebcasts, _updateSyncDataStatus } from './src/features/event/sync.js';
import { isLocalEpaEnabled, teamHasSbEventData, localEpaBadge, computeLocalEPA, updateLocalEpaUI } from './src/features/event/local-epa.js';
import { _silentClearEvent } from './src/features/event/clear.js';
import { fieldCanvas, initFieldTab, _fSizeCanvas, _fPt } from './src/features/tools/field-drawing.js';
import { renderDevTab } from './src/features/tools/dev.js';
import { currentToolsTab } from './src/features/tools/tools-tab.js';
import { renderPickList } from './src/features/picks/picklist.js';
import { renderAlliancesTab, renderDraft } from './src/features/picks/draft.js';
import './src/features/watchlist/backtest.js';   // registers its window.* handlers
import { _setSnapshotStale, buildWLControlsHTML, showWatchListStale } from './src/features/watchlist/panel.js';
import './src/features/shell.js';   // registers its window.* handlers

// 1. DATABASE SETUP -> src/core/db.js

// 2. CONFIG & API KEYS

// SCOUTING_SOURCES is imported as EVENT_SOURCES from ./games/registry.js above.
// To add events, edit the eventSources field in the appropriate games/ config file.

// ── NOTIFICATIONS ─────────────────────────────────────────────────────────────


// ── NEXUS INTEGRATION ─────────────────────────────────────────────────────────
// Polls a Cloudflare Worker relay (nexus-relay/worker.js) that receives
// POST webhooks from frc.nexus and stores the latest payload in KV.



// ── Nexus REST API ─────────────────────────────────────────────────────────────
// Direct pull (not webhook) — fetches full event status including all matches.

// ── EVENT SELECTOR ─────────────────────────────────────────────────────────────

// 3. UTILITY FUNCTIONS


// ── Scouting data helpers ─────────────────────────────────────────────────────




initTeamChips();   // long-press listeners (src/ui/team-chips.js)


// ── MATCH COUNTDOWN BANNER (team 1768) ────────────────────────────────────────





// ── Note editor (match prep cards) ──────────────────────────────────────────











// ── STATBOTICS WITH MIRRORS ──────────────────────────────────────────────────



// ── Auto-sync ─────────────────────────────────────────────────────────────



// ── Local EPA Engine ──────────────────────────────────────────────────────────
// Replaces live Statbotics sync with client-side EPA computation when enabled.
// Uses Statbotics' Kalman update: per match, each team on the alliance gets
// Δ = K × (actual − predicted_alliance) / 3  where K decays as matches played.






// ── Scouting data sync ────────────────────────────────────────────────────────


// ── Adjustments bundle (ignored matches, ceilings, notes) ────────────────────







// 7. UI HOOKS











// And add this at the very bottom of main.js to load on startup
displayTeams();




// ─── OPR COMPUTATION ────────────────────────────────────────────────────────

// ─── TBA OPR SYNC ────────────────────────────────────────────────────────────



// ─── TBA CHART & TABLE ───────────────────────────────────────────────────────



// ─── HOME: AT A GLANCE ───────────────────────────────────────────────────────



// ─── TBA MATCH INFLUENCE TAB ────────────────────────────────────────────────



// ── SCHEDULE SUB-TABS ────────────────────────────────────────────────────────


// ── BRACKET TAB ──────────────────────────────────────────────────────────────

// ── List mode ────────────────────────────────────────────────────────────────

// ── Visual bracket mode ───────────────────────────────────────────────────────

// ── Shared card renderer ──────────────────────────────────────────────────────

// ── WATCH LIST ENGINE ────────────────────────────────────────────────────────

// ── PRE-EVENT BASELINE SNAPSHOT ──────────────────────────────────────────────

// ── WATCH LIST CONTROLS (also rendered in Dev tab) ───────────────────────────

// ── WATCH LIST RENDERER ──────────────────────────────────────────────────────

// --- Backtest event data fetcher ---

// --- Statistical helpers for backtest calibration ---


// ── PREVIOUS / NEXT in the team, match and route headers ─────────────────────





// Native back gesture/button: close the topmost visible overlay
window.addEventListener('popstate', () => {
    if (navLayerBack()) return;
    if (document.getElementById('scoutingBreakdownModal').style.display !== 'none') {
        window.closeScoutingBreakdown();
    } else if (document.getElementById('photoLightbox').style.display !== 'none') {
        window.closeLightbox();
    } else if (document.getElementById('matchDetailView').style.display !== 'none') {
        window.closeMatchDetail();
    } else if (document.getElementById('teamDetailView').style.display !== 'none') {
        window.goBack();
    } else if (window.currentView === 'matchPrepView') {
        window.switchView('scheduleView');
    }
});

document.addEventListener('click', e => {
    const panel = document.getElementById('config-panel');
    const btn   = document.getElementById('configBtn');
    if (panel?.classList.contains('open') && !panel.contains(e.target) && !btn?.contains(e.target)) {
        panel.classList.remove('open');
    }
});



// ─── SCOUTING DATA TAB ────────────────────────────────────────────────────────


// ─── SCOUTING SUB-TABS ──────────────────────────────────────────────────────


// ─── NOTES TAB ────────────────────────────────────────────────────────────────


// ─── TOOLS TAB ──────────────────────────────────────────────────────────────


// ── Robot tracking work queue ────────────────────────────────────────────────
//
// One place to see what the tracker has done and what still needs a human, so nobody
// has to type a relay URL or a match key. Every action here is a deep link that carries
// the relay address and the match id, because the person doing the work is usually on a
// phone in a venue and typing a workers.dev URL on a phone is its own small punishment.
//
// State comes from two independent places and they mean different things:
//   public/tracks/index.json  what has been EXPORTED (finished, routes viewable)
//   the relay's /index        what is IN FLIGHT (bundle waiting, answer returned)
// A match can be in either, both, or neither.



// ── Reviewed appearance gallery queue --------------------------------------

// ── RELAY CONTROL: arming the home machine from the app ──────────────────────





// ── Field Drawing Tab ────────────────────────────────────────────────────────
// Strokes: { pts: [{x,y}…] normalized to IMAGE rect (0–1), color }
//
// Key design: _fPt() reads img.getBoundingClientRect() live on every touch/mouse
// event. The canvas fills the wrapper via CSS (inset:0 100%/100%) and its buffer
// is sized to the image rendered dimensions. Coordinate mapping is always fresh —
// no timing-sensitive JS positioning that can fail mid-fullscreen-transition.


// Resize after fullscreen transitions — retry a few times for Android layout settling.
document.addEventListener('fullscreenchange', () => {
    if (!fieldCanvas) return;
    [60, 200, 450].forEach(ms => setTimeout(() => _fSizeCanvas(), ms));
});



// ── Robot position tracks (rtrack-tracks v1) ─────────────────────────────────
//
// Produced offline by robot-tracker/ and published as public/tracks/<matchKey>.json.
// Most matches will never have one, so every path here treats "absent" as normal and
// silent — not an error state.
//
// The renderer deliberately mirrors the Field Drawing tab above: same canvas-over-image
// composition, same normalized 0-1 coordinate space keyed to the image's LIVE bounding
// rect (see _fPt), same sizing dance around the img load/complete race (see
// _fSizeCanvas). That tab already solved the fullscreen and resize edge cases; this
// reuses the shape rather than rediscovering them.




// Size a track canvas against its backing image. Same guards as _fSizeCanvas: the rect
// can be zero while hidden, and the image may or may not have loaded yet.
// ── full-screen routes ─────────────────────────────────────────────────────────


// ── WATCH: the match video beside its routes ─────────────────────────────────





/**
 * The video beside its routes. opts: { t: match time to open at (null = just before
 * auto), teams: Set of teams to show }.
 */

// ── ROUTE INSPECTION ─────────────────────────────────────────────────────────


/**
 * Draw routes onto a canvas overlaying a field image.
 * opts: { teams:Set|null (null = all), tNow:number|null, trailOnly:bool, dots:bool }
 */


// ── Pick List ────────────────────────────────────────────────────────────────

// ── Draft ────────────────────────────────────────────────────────────────










/**
 * What tracks exist, from public/tracks/index.json.
 *
 * This exists because the app has no other way to find them. `db.matches` holds
 * QUALIFICATION MATCHES ONLY (main.js ~4173 skips comp_level !== 'qm'), so every
 * playoff match is invisible to the schedule and to viewMatchDetail. The two matches
 * published so far are finals, so without the manifest there is no route into them at
 * all. The manifest also carries each match's team list, so this can filter by team
 * before downloading anything.
 */

// The curator's Back closes its tab and tells this one; the Tracks list may now be stale.
window.addEventListener('message', e => {
    if (e.origin !== location.origin || e.data?.type !== 'rtrack-curator-back') return;
    if (document.getElementById('tools-tab-tracks')) renderTracksTab();
});

// ── ROUTES FOR THE LOADED EVENT ──────────────────────────────────────────────


window.addEventListener('online', () => { paintOfflineRoutes(); syncRoutesForOffline(); });
window.addEventListener('offline', () => paintOfflineRoutes());
setInterval(() => { if (document.visibilityState === 'visible') syncRoutesForOffline(); },
            ROUTE_SYNC_EVERY_MS);

// Small-multiples: this team's route in every tracked match.
// ── AUTO ROUTINES ────────────────────────────────────────────────────────────





// ── ZONE PRESENCE ────────────────────────────────────────────────────────────

// ── DEFENSE AND INTERACTION (Data > Routes) ──────────────────────────────────

// ── DRIVING (Data > Routes > Driving) ────────────────────────────────────────

// ── Data > Routes: three sub-tabs over one computation ───────────────────────






// Bottom of main.js - The App Bootloader
const bootApp = async () => {

    // At the top of bootApp
    const savedKey = localStorage.getItem('lastEventKey');
    if (savedKey) {
        document.getElementById('eventKeyInput').value = savedKey;
        updateAppEventKey(savedKey);
    } else {
        showEventSelector();
    }

    renderScoutingSection();

    // Re-render scouting section and check for public archive whenever the event key changes
    document.getElementById('eventKeyInput')?.addEventListener('input', () => {
        renderScoutingSection();
        const eventKey = document.getElementById('eventKeyInput').value.trim().toLowerCase();
        updateAppEventKey(eventKey || null);
        clearTimeout(state._archiveCheckTimer);
        document.getElementById('archiveHint').innerHTML = '';
        state._archiveCheckTimer = setTimeout(() => checkEventArchive(eventKey), 500);
    });

    // Restore sync timestamps and OBE indicators
    for (const key of ['statboticsLive', 'tbaOPR', 'tbaMatches']) {
        const saved = localStorage.getItem(`lastSync_${key}`);
        const el = document.getElementById(`ts-${key}`);
        if (saved && el) el.textContent = `Last sync: ${saved}`;
    }
    updateOBEStatus(localStorage.getItem('lastEventKey'));

    // 1. Set the initial view (Home)
    initUIMode();
    initColorMode();
    initNotifications();
    initNexusIntegration();
    updateLocalEpaUI();
    setInterval(updateBannerTick, 1000);
    window.switchView('homeView');

    // 2. Load the cached data into the tables immediately
    // This ensures that when you click 'Statbotics' or 'Schedule', 
    // the data is already waiting for you.
    try {
        await displayTeams();        // Loads Statbotics cache
        await displaySchedule();     // Loads TBA Schedule cache
        await updateHomeBanner();
        await displayTBATeams();     // Loads TBA OPR cache
        await renderAtAGlance();     // Loads at-a-glance overview
        console.log("Local cache successfully loaded into UI.");
    } catch (err) {
        console.warn("No cached data found to load yet.");
    }

    await checkAdjustmentsFromURL();
    // After the UI is up, so a slow download never delays the first paint. See
    // syncRoutesForOffline.
    setTimeout(() => { syncRoutesForOffline(); }, 4000);
};

bootApp();

// Automatically set the view to 'homeView' when the script finishes loading.
// A #view/tab deep link overrides that -- the curator's Back button uses #tools/tracks
// to return to the queue it was launched from. This has to happen HERE rather than in
// bootApp, because this handler unconditionally switches to homeView and would
// otherwise undo it.
const DEEP_LINKS = {
    '#tools/tracks': () => { switchView('toolsView'); switchToolsTab('tracks'); },
};
document.addEventListener('DOMContentLoaded', () => {
    const deep = DEEP_LINKS[location.hash];
    if (deep) {
        history.replaceState(null, '', location.pathname + location.search);
        deep();
        return;
    }
    const homeBtn = document.querySelector('.nav-btn'); // Grabs the first button (Home)
    switchView('homeView', homeBtn);
});

// Initialize the view once the script is ready
const homeBtn = document.querySelector('.nav-btn');
window.switchView('homeView', homeBtn);

document.getElementById('eventKeyInput').value = localStorage.getItem('lastEventKey') || '';
checkEventArchive(document.getElementById('eventKeyInput').value.trim().toLowerCase());

if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register(import.meta.env.BASE_URL + 'sw.js').catch(() => { });
}

window.addEventListener('resize', positionMobileSubTabs);
window.addEventListener('orientationchange', () => setTimeout(positionMobileSubTabs, 100));
