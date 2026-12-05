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
import { loadMatchTracks, loadTracksManifest } from './src/features/rtrack/tracks-data.js';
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

function updateAppEventKey(eventKey) {
    const subtitle = document.getElementById('headerSubtitle');
    const selectBtn = document.getElementById('selectEventBtn');
    if (eventKey) {
        if (subtitle) subtitle.textContent = eventKey;
        document.title = `Nashoba Robotics — ${eventKey}`;
        if (selectBtn) selectBtn.textContent = 'Switch Event';
        // The event's routes come with the event. Deferred so callers that set the key
        // and then the input field have both done by the time it reads them.
        setTimeout(() => { try { syncRoutesForOffline(String(eventKey).trim().toLowerCase()); } catch {} }, 0);
    } else {
        if (subtitle) subtitle.textContent = 'Event Hub';
        document.title = 'Nashoba Robotics — Event Hub';
        if (selectBtn) selectBtn.textContent = 'Select Event';
    }
    if (document.getElementById('home-tab-live')?.style.display !== 'none') renderLiveEventHome();
    if (document.getElementById('teamFinderView')?.style.display !== 'none') renderTeamFinder(document.getElementById('teamFinderSearch')?.value || '');
}

// ── EVENT SELECTOR ─────────────────────────────────────────────────────────────

const PUBLIC_ARCHIVE_TYPES = 'publicArchiveTypes';   // { eventKey: 'full'|'config'|'plain' }

function showEventSelector() {
    const overlay = document.getElementById('event-selector-overlay');
    if (!overlay) return;

    const localReg = JSON.parse(localStorage.getItem('localArchiveRegistry') || '{}');

    const archiveBadge = type => type === 'config'
        ? `<span style="color:#f59e0b;font-size:0.72em;font-weight:700;margin-top:2px;">Config archive</span>`
        : type === 'full'
        ? `<span style="color:#60a5fa;font-size:0.72em;font-weight:700;margin-top:2px;">Full archive</span>`
        : `<span style="color:#94a3b8;font-size:0.72em;margin-top:2px;">Archive</span>`;

    // An archive published under public/scouting/ counts as much as one saved on this
    // device -- without this the badge only appeared after loading the event once. The
    // last probe result is remembered so the badges also show offline.
    const pubReg = JSON.parse(localStorage.getItem(PUBLIC_ARCHIVE_TYPES) || '{}');
    const typeOf = key => localReg[key]?.archiveType || pubReg[key] || null;

    const makeCard = (key, sublabel, archiveType) => `
        <button class="event-preset-card" data-event-key="${key}" onclick="window.selectPresetEvent('${key}')">
            <span class="preset-key">${key}</span>
            ${sublabel ? `<span class="preset-sublabel">${sublabel}</span>` : ''}
            <span class="preset-archive">${archiveType ? archiveBadge(archiveType) : ''}</span>
        </button>`;

    // Build preset cards grouped by year, newest first
    const byYear = {};
    for (const [key, src] of Object.entries(SCOUTING_SOURCES)) {
        const year = key.slice(0, 4);
        if (!byYear[year]) byYear[year] = [];
        byYear[year].push({ key, src });
    }
    const years = Object.keys(byYear).sort((a, b) => b - a);

    // Registry-only events: saved/loaded archives not in SCOUTING_SOURCES
    const registryOnlyKeys = Object.keys(localReg).filter(k => !SCOUTING_SOURCES[k]);

    const makeSection = (label, cards, isOpen) =>
        `<details class="event-year-section"${isOpen ? ' open' : ''}>
            <summary class="event-selector-year-label"><span>${label}</span><span class="year-arrow">▾</span></summary>
            <div class="year-cards">${cards}</div>
        </details>`;

    const presetsEl = document.getElementById('event-selector-presets');
    if (presetsEl) {
        const sourceSections = years.map((year, i) => {
            const cards = byYear[year].map(({ key, src }) => {
                const gameConfig = getGameConfig(key);
                const sublabel = [src.label, gameConfig ? `${gameConfig.name} ${year}` : null]
                    .filter(Boolean).join(' · ');
                return makeCard(key, sublabel, typeOf(key));
            }).join('');
            return makeSection(year, cards, i === 0);
        }).join('');

        const archiveSection = registryOnlyKeys.length ? (() => {
            const cards = registryOnlyKeys.map(key => {
                const gameConfig = getGameConfig(key);
                const sublabel = gameConfig ? `${gameConfig.name} ${gameConfig.year}` : null;
                return makeCard(key, sublabel, typeOf(key));
            }).join('');
            return makeSection('My Archives', cards, true);
        })() : '';

        presetsEl.innerHTML = archiveSection + sourceSections;

        // Refresh the published-archive badges in the background.
        if (navigator.onLine) {
            const keys = Object.keys(SCOUTING_SOURCES).filter(k => !localReg[k]?.archiveType);
            Promise.all(keys.map(async k => {
                const url = await findArchiveUrl(k);
                return [k, url ? (/_full_archive\.json$/.test(url) ? 'full'
                    : /_config_archive\.json$/.test(url) ? 'config' : 'plain') : null];
            })).then(found => {
                const next = {};
                for (const [k, t] of found) if (t) next[k] = t;
                localStorage.setItem(PUBLIC_ARCHIVE_TYPES, JSON.stringify(next));
                for (const [k, t] of found) {
                    const slot = presetsEl.querySelector(`[data-event-key="${k}"] .preset-archive`);
                    if (slot) slot.innerHTML = t ? archiveBadge(t) : '';
                }
            }).catch(() => {});
        }
    }

    // Show "Continue with [key]" if a key is already saved
    const savedKey = localStorage.getItem('lastEventKey');
    const continueDiv = document.getElementById('event-selector-continue');
    const continueBtn = document.getElementById('event-selector-continue-btn');
    if (savedKey && continueDiv && continueBtn) {
        continueBtn.textContent = `Continue with ${savedKey}`;
        continueDiv.style.display = 'block';
    } else if (continueDiv) {
        continueDiv.style.display = 'none';
    }

    overlay.style.display = 'flex';
}

window.closeEventSelector = function () {
    const overlay = document.getElementById('event-selector-overlay');
    if (overlay) overlay.style.display = 'none';
};

window.selectPresetEvent = async function (key) {
    const input = document.getElementById('eventKeyInput');
    const existingKey = input?.value.trim().toLowerCase();
    if (existingKey && existingKey !== key) {
        await _silentClearEvent(existingKey);
        state.nexusMatchCache = {};
    }

    if (input) input.value = key;
    localStorage.setItem('lastEventKey', key);
    updateAppEventKey(key);
    updateOBEStatus(key);
    renderScoutingSection();
    window.closeEventSelector();

    // Auto-load archive if one exists for this event
    const hint = document.getElementById('archiveHint');
    if (hint) hint.innerHTML = `<span style="color:#64748b;font-size:0.82em;">Checking for archive…</span>`;
    await window.loadEventArchive(key);
};

window.selectCustomEvent = function () {
    const input = document.getElementById('event-selector-custom-input');
    const key = input?.value.trim().toLowerCase();
    if (!key) return;
    window.selectPresetEvent(key);
};

window.openEventSelector = function () { showEventSelector(); };

// 3. UTILITY FUNCTIONS


// ── Scouting data helpers ─────────────────────────────────────────────────────




initTeamChips();   // long-press listeners (src/ui/team-chips.js)


// ── MATCH COUNTDOWN BANNER (team 1768) ────────────────────────────────────────
let _bannerMatchNum  = null;
let _bannerAlliance  = null; // 'red' | 'blue'

function updateBannerTick() {
    const textEl = document.getElementById('match-countdown-text');
    const banner = document.getElementById('match-countdown-banner');
    if (!textEl || !state._bannerMatchTime) return;

    const now = Math.floor(Date.now() / 1000);
    const remaining = state._bannerMatchTime - now;

    if (remaining < 0) {
        // Predicted time passed — clear and advance to the next future match
        state._bannerMatchTime = null;
        updateHomeBanner();
        return;
    }

    let countdown;
    if (remaining >= 3600) {
        const h = Math.floor(remaining / 3600);
        const m = Math.floor((remaining % 3600) / 60);
        countdown = `${h}h ${m}m`;
    } else {
        const m = Math.floor(remaining / 60);
        const s = String(remaining % 60).padStart(2, '0');
        countdown = m > 0 ? `${m}m ${s}s` : `${s}s`;
    }

    textEl.textContent = `QM ${_bannerMatchNum}  ·  ${countdown}`;
    banner.style.display = 'flex';
}

async function updateHomeBanner() {
    const banner = document.getElementById('match-countdown-banner');
    const allianceEl = document.getElementById('match-countdown-alliance');
    if (!banner) return;

    const now = Math.floor(Date.now() / 1000);
    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    const matches = (await db.matches.orderBy('matchNumber').toArray())
        .filter(m => !eventKey || m.eventKey === eventKey);
    const active = matches.find(m =>
        (m.redScore ?? -1) < 0 && (m.red?.includes(OWN_TEAM) || m.blue?.includes(OWN_TEAM)) &&
        ['on field', 'on deck', 'now queuing'].includes(String(state.nexusMatchCache[m.key]?.status || '').toLowerCase())
    );
    const next = matches.find(m =>
        m.redScore <= -1 &&
        m.predictedTime &&
        m.predictedTime > now &&
        (m.red?.includes('1768') || m.blue?.includes('1768'))
    );

    const selected = active || next;
    if (!selected) {
        banner.style.display = 'none';
        state._bannerMatchTime = null;
        return;
    }

    _bannerMatchNum  = selected.matchNumber;
    state._bannerMatchTime = active ? null : selected.predictedTime;
    _bannerAlliance  = selected.red?.includes(OWN_TEAM) ? 'red' : 'blue';

    if (allianceEl) {
        allianceEl.textContent = _bannerAlliance === 'red' ? 'Red' : 'Blue';
        allianceEl.style.color      = _bannerAlliance === 'red' ? '#fca5a5' : '#93c5fd';
        allianceEl.style.background = _bannerAlliance === 'red' ? '#7f1d1d55' : '#1e3a5f55';
    }

    if (active) {
        document.getElementById('match-countdown-text').textContent = `QM ${_bannerMatchNum} · ${state.nexusMatchCache[selected.key]?.status}`;
        banner.style.display = 'flex';
    } else {
        updateBannerTick();
    }
}

window.openNextOwnMatchPrep = async function () {
    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    const now = Math.floor(Date.now() / 1000);
    const matches = (await db.matches.orderBy('matchNumber').toArray())
        .filter(m => (!eventKey || m.eventKey === eventKey) && (m.red?.includes(OWN_TEAM) || m.blue?.includes(OWN_TEAM)))
        .sort((a, b) => a.matchNumber - b.matchNumber);
    const active = matches.find(m => (m.redScore ?? -1) < 0 && ['on field', 'on deck', 'now queuing'].includes(String(state.nexusMatchCache[m.key]?.status || '').toLowerCase()));
    const next = active || matches.find(m => (m.redScore ?? -1) < 0 && m.predictedTime && m.predictedTime > now)
        || matches.find(m => (m.redScore ?? -1) < 0);
    if (next) await window.viewMatchPrep(next.key);
    else window.switchView('scheduleView');
};

function mobileAllianceMarkup(teams, alliance) {
    const label = alliance === 'red' ? 'RED' : 'BLUE';
    const color = alliance === 'red' ? '#fca5a5' : '#93c5fd';
    return `<div class="mobile-alliance-row"><span class="mobile-alliance-label" style="color:${color};">${label}</span>
        <div class="mobile-team-chips">${(teams || []).map(team => mobileTeamChip(team, alliance)).join('')}</div></div>`;
}

function mobileLiveMatchCard(match, label, highlightOwn = false) {
    if (!match) return '';
    const key = encodeURIComponent(String(match.key));
    const hasScore = Number(match.redScore) >= 0 && Number(match.blueScore) >= 0;
    const status = state.nexusMatchCache[match.key]?.status || 'Upcoming';
    const summary = hasScore
        ? `<span class="mobile-match-score">${Number(match.redScore)} – ${Number(match.blueScore)}</span>`
        : `<span class="mobile-match-state">${escapeMobileText(status)}</span>`;
    return `<section class="live-match-card">
        <div class="mobile-match-topline" style="padding:0 0 8px;background:transparent;">
            <div><div class="live-event-eyebrow">${escapeMobileText(label)}</div><h3>QM ${Number(match.matchNumber)}</h3></div>
            ${match.predictedTime && !hasScore ? `<span class="mobile-match-time" data-predicted-time="${Number(match.predictedTime)}"></span>` : summary}
        </div>
        ${mobileAllianceMarkup(match.red, 'red')}
        ${mobileAllianceMarkup(match.blue, 'blue')}
        <div class="mobile-match-bottom">
            ${hasScore ? summary : `<span class="mobile-match-state">${highlightOwn ? 'Next match for 1768' : escapeMobileText(status)}</span>`}
            <button onclick="viewMatchPrep(decodeURIComponent('${key}'))">Match prep</button>
        </div>
    </section>`;
}

window.renderLiveEventHome = async function () {
    const content = document.getElementById('liveEventContent');
    if (!content) return;
    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase() || '';
    const title = document.getElementById('liveEventTitle');
    const freshness = document.getElementById('liveScheduleFreshness');
    if (title) title.textContent = eventKey ? eventKey.toUpperCase() : 'No event selected';
    const eventSync = eventKey ? (localStorage.getItem(`lastSync_schedule_${eventKey}`) || localStorage.getItem(`lastSync_tbaMatches_${eventKey}`)) : null;
    if (freshness) freshness.textContent = eventSync ? `Schedule synced ${eventSync}` : 'Schedule sync time unavailable';

    if (!eventKey) {
        content.innerHTML = `<div class="live-empty-state">Select an event to see its schedule, the next 1768 match, and team details.</div>`;
        return;
    }

    const matches = (await db.matches.where('eventKey').equals(eventKey).toArray())
        .filter(match => !match.compLevel || match.compLevel === 'qm')
        .sort((a, b) => a.matchNumber - b.matchNumber);
    const now = Math.floor(Date.now() / 1000);
    const unplayed = match => Number(match.redScore ?? -1) < 0 || Number(match.blueScore ?? -1) < 0;
    const onField = matches.find(match =>
        unplayed(match) && String(state.nexusMatchCache[match.key]?.status || '').toLowerCase() === 'on field'
    );
    const ownMatches = matches.filter(match =>
        (match.red || []).map(String).includes(OWN_TEAM) || (match.blue || []).map(String).includes(OWN_TEAM)
    );
    const ownUnplayed = ownMatches.filter(unplayed);
    const nextOwn = ownUnplayed.find(match => Number(match.predictedTime) > now) || ownUnplayed[0] || null;
    const latestOwnResult = [...ownMatches].reverse().find(match => !unplayed(match)) || null;
    const totalPlayed = matches.filter(match => !unplayed(match)).length;

    if (!matches.length) {
        content.innerHTML = `<div class="live-empty-state">No matches are cached for ${escapeMobileText(eventKey)} yet. Open Event Setup and sync the schedule.</div>`;
        return;
    }

    const currentBlock = onField && onField.key !== nextOwn?.key
        ? mobileLiveMatchCard(onField, 'On field now') : '';
    const nextBlock = nextOwn
        ? mobileLiveMatchCard(nextOwn, 'Next for 1768', true)
        : `<div class="live-empty-state">1768 has no unplayed qualification matches in the cached schedule.</div>`;
    const latestBlock = latestOwnResult
        ? `<div class="live-latest-result"><strong>Latest 1768 result:</strong> QM ${Number(latestOwnResult.matchNumber)} · ${Number(latestOwnResult.redScore)}–${Number(latestOwnResult.blueScore)}
            <button class="secondary-action" style="margin-left:8px;min-height:38px;" onclick="viewMatchDetail('${encodeURIComponent(String(latestOwnResult.key))}')">Details</button></div>`
        : '';
    content.innerHTML = `${currentBlock}${nextBlock}<div class="live-latest-result">${totalPlayed} of ${matches.length} qualification matches have results.</div>${latestBlock}`;
};

window.openTeamFinder = function () {
    window.switchView('teamFinderView');
};

window.renderTeamFinder = async function (query = '') {
    const host = document.getElementById('teamFinderResults');
    if (!host) return;
    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase() || '';
    const needle = String(query).trim().toLowerCase();
    const [eventTeams, tbaTeams, matches] = await Promise.all([
        eventKey ? db.teams.where('eventKey').equals(eventKey).toArray() : db.teams.toArray(),
        eventKey ? db.tbaTeams.where('eventKey').equals(eventKey).toArray() : db.tbaTeams.toArray(),
        eventKey ? db.matches.where('eventKey').equals(eventKey).toArray() : db.matches.toArray(),
    ]);
    const teamMap = new Map(eventTeams.map(team => [String(team.teamNumber), { ...team }]));
    const tbaMap = new Map(tbaTeams.map(team => [String(team.teamNumber), team]));
    for (const match of matches) {
        for (const number of [...(match.red || []), ...(match.blue || [])].map(String)) {
            if (!teamMap.has(number)) teamMap.set(number, { teamNumber: Number(number), eventKey });
        }
    }
    const rows = [...teamMap.values()].map(team => {
        const number = String(team.teamNumber);
        const tba = tbaMap.get(number);
        const name = team.teamName || tba?.teamName || '';
        const appearances = matches.reduce((count, match) => count + ((match.red || []).map(String).includes(number) || (match.blue || []).map(String).includes(number) ? 1 : 0), 0);
        return { number, name, epa: team.currentEPA, opr: tba?.opr, appearances };
    }).filter(team => !needle || team.number.includes(needle) || team.name.toLowerCase().includes(needle))
      .sort((a, b) => Number(b.appearances > 0) - Number(a.appearances > 0) || Number(b.epa ?? b.opr ?? -1) - Number(a.epa ?? a.opr ?? -1) || Number(a.number) - Number(b.number))
      .slice(0, 50);

    if (!rows.length) {
        host.innerHTML = needle
            ? `<div class="mobile-empty-state">No teams match “${escapeMobileText(query)}”. Try the team number.</div>`
            : `<div class="mobile-empty-state">No event teams are available yet. Sync the schedule or team data first.</div>`;
        return;
    }
    host.innerHTML = rows.map(team => {
        const metric = team.epa != null ? `EPA ${Number(team.epa).toFixed(1)}` : team.opr != null ? `OPR ${Number(team.opr).toFixed(1)}` : `${team.appearances} matches`;
        return `<button class="team-finder-row" onclick="openMobileTeamProfile('${encodeURIComponent(team.number)}')">
            <span class="team-finder-number">${escapeMobileText(team.number)}${team.number === OWN_TEAM ? ' ★' : ''}</span>
            <span class="team-finder-name">${escapeMobileText(team.name || 'Team profile')}</span>
            <span class="team-finder-metric">${escapeMobileText(metric)}</span>
        </button>`;
    }).join('');
};

window.openMobileTeamProfile = async function (encodedTeamNumber) {
    const teamNumber = decodeURIComponent(String(encodedTeamNumber));
    const team = await db.teams.get(parseInt(teamNumber, 10));
    if (team) {
        await window.viewTeamDetail(parseInt(teamNumber, 10), 'overview');
        return;
    }
    const [tba, matches] = await Promise.all([
        db.tbaTeams.get(parseInt(teamNumber, 10)),
        (document.getElementById('eventKeyInput')?.value.trim().toLowerCase()
            ? db.matches.where('eventKey').equals(document.getElementById('eventKeyInput').value.trim().toLowerCase()).toArray()
            : db.matches.toArray()),
    ]);
    const relevant = matches.filter(match => [...(match.red || []), ...(match.blue || [])].map(String).includes(teamNumber))
        .sort((a, b) => b.matchNumber - a.matchNumber).slice(0, 5);
    const host = document.getElementById('mobileTeamQuickContent');
    const overlay = document.getElementById('mobileTeamQuickView');
    if (!host || !overlay) return;
    const stats = [
        ['Event OPR', tba?.opr], ['Auto', tba?.autoOPR], ['Teleop', tba?.teleopOPR], ['Endgame', tba?.endgameOPR],
    ].filter(([, value]) => value != null).map(([label, value]) => `<div class="mobile-quick-stat"><span>${label}</span><strong>${Number(value).toFixed(1)}</strong></div>`).join('');
    const history = relevant.map(match => {
        const alliance = (match.red || []).map(String).includes(teamNumber) ? 'Red' : 'Blue';
        const score = Number(match.redScore) >= 0 && Number(match.blueScore) >= 0 ? `${Number(match.redScore)}–${Number(match.blueScore)}` : 'Not played';
        return `<button class="mobile-quick-match" onclick="closeMobileTeamQuickView();viewMatchPrep('${encodeURIComponent(String(match.key))}')">QM ${Number(match.matchNumber)} · ${alliance} · ${score}</button>`;
    }).join('');
    host.innerHTML = `<h2 id="mobileTeamQuickTitle">Team ${escapeMobileText(teamNumber)}</h2>
        <p style="color:#94a3b8;margin:4px 0 14px;">${escapeMobileText(tba?.teamName || 'No synced team profile yet')}</p>
        ${stats ? `<div class="mobile-quick-stats">${stats}</div>` : '<p style="color:#94a3b8;">No performance data is cached for this team yet.</p>'}
        <h3 style="margin:18px 0 8px;">Recent matches</h3>${history || '<p style="color:#94a3b8;">No matches for this team are cached.</p>'}
        <a href="https://www.thebluealliance.com/team/${encodeURIComponent(teamNumber)}" target="_blank" rel="noopener" style="display:inline-flex;margin-top:14px;color:#93c5fd;">Team details on TBA ↗</a>`;
    overlay.style.display = 'flex';
};

window.closeMobileTeamQuickView = function () {
    const overlay = document.getElementById('mobileTeamQuickView');
    if (overlay) overlay.style.display = 'none';
};





// ── Note editor (match prep cards) ──────────────────────────────────────────











// ── STATBOTICS WITH MIRRORS ──────────────────────────────────────────────────


// teamEventData: the full record from team_events?event= (passed in from syncProjections).
// Keeps component EPAs event-specific without an extra per-team network call.
async function processTeamPerformance(teamNumber, eventKey, force = false, teamEventData = null) {
    const year = eventKey.slice(0, 4);

    // 1. Check local DB
    const cachedTeam = await db.teams.get(teamNumber);

    const nameResp = await fetchStatbotics(`/v3/team/${teamNumber}`);
    const nameData = await nameResp.json();
    const teamName = nameData.name || "Unknown Team";

    // 2. Handshake (team_year) — used for match count and as fallback for EPA values
    const summaryResp = await fetchStatbotics(`/v3/team_year/${teamNumber}/${year}`);
    const summary = await summaryResp.json();
    // v3 reports the match count at record.count; top-level `count` is a v2 leftover that
    // v3 does not return, so this read 0 for every team. That silently broke the freshness
    // test below (`cachedTeam.matchCount !== apiMatchCount` compared against 0), and only
    // surfaced once working mirrors made the response readable again.
    const apiMatchCount = summary.record?.count ?? summary.count ?? summary.data?.count ?? 0;

    console.log(`Team ${teamNumber}: Local Count ${cachedTeam?.matchCount || 0}, API Count ${apiMatchCount}`);

    // Event-specific EPA from the bulk team_events record; falls back to season-level team_year.
    const evEPA       = teamEventData?.epa ?? null;
    const bd          = evEPA?.breakdown ?? null;
    const autoEPA     = bd?.auto_points    ?? summary.epa?.breakdown?.auto_points    ?? 0;
    const teleopEPA   = bd?.teleop_points  ?? summary.epa?.breakdown?.teleop_points  ?? 0;
    const endgameEPA  = bd?.endgame_points ?? summary.epa?.breakdown?.endgame_points ?? 0;
    // v3's current EPA is epa.total_points.mean; `end` is a v2 field and was always
    // undefined here, so this fell back to the last match's post-EPA every time.
    const eventEpaEnd = evEPA?.total_points?.mean ?? evEPA?.end ?? null;

    // 3. Only skip deep dive if cache is fresh
    const needsUpdate = force || !cachedTeam || cachedTeam.matchCount !== apiMatchCount;

    if (!needsUpdate) {
        await db.teams.update(teamNumber, {
            ...(eventEpaEnd != null ? { currentEPA: eventEpaEnd } : {}),
            autoEPA,
            teleopEPA,
            endgameEPA,
            epa: evEPA ?? summary.epa ?? null,
        });
        console.log(`-> Skipping deep dive for ${teamNumber}, but updated summary stats.`);
        return null;
    }

    // 4. Deep dive — full match history for EPA timeline and ceiling analysis
    console.log(`-> Fetching full matches for ${teamNumber}...`);
    const fullMatchData = await getMatchHistory(teamNumber, year);

    // Empty history is normal when the event predates the team, and the record is still
    // written: the roster came from TBA, so bailing here would drop the team from the
    // team list entirely rather than showing it with no EPA.
    if (!fullMatchData.length) console.warn(`-> No match data found for ${teamNumber}`);

    const playedMatches = fullMatchData.filter(m => m.status === 'Completed' && m.epa?.post);
    const currentEPA = eventEpaEnd
        ?? (playedMatches.length > 0 ? playedMatches[playedMatches.length - 1].epa.post : 0);

    await db.teams.put({
        teamNumber,
        teamName,
        eventKey,
        matchCount: apiMatchCount,
        currentEPA,
        autoEPA,
        teleopEPA,
        endgameEPA,
        epa: evEPA ?? summary.epa ?? null,
        rawStatboticsData: fullMatchData,
        analysis:    cachedTeam?.analysis    ?? null,
        lastUpdated: Date.now(),
        // Preserve local EPA fields — put() is a full replace, these would otherwise be wiped,
        // causing computeLocalEPA to re-seed from currentEPA instead of the original baseline.
        preEventEPA:        cachedTeam?.preEventEPA        ?? null,
        preEventAutoEPA:    cachedTeam?.preEventAutoEPA    ?? null,
        preEventTeleopEPA:  cachedTeam?.preEventTeleopEPA  ?? null,
        preEventEndgameEPA: cachedTeam?.preEventEndgameEPA ?? null,
        localEPATimeline:   cachedTeam?.localEPATimeline   ?? [],
    });

    return null;
}


function setSyncTimestamp(key) {
    const str = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    localStorage.setItem(`lastSync_${key}`, str);
    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    if (eventKey && key === 'tbaMatches') localStorage.setItem(`lastSync_tbaMatches_${eventKey}`, str);
    const el = document.getElementById(`ts-${key}`);
    if (el) el.textContent = `Last sync: ${str}`;
}

window.syncProjections = async function () {
    const input = document.getElementById('eventKeyInput');
    const eventKey = input ? input.value.trim().toLowerCase() : "";
    if (!eventKey) { alert("Please enter a valid Event Key first!"); return; }

    localStorage.setItem('lastEventKey', eventKey);

    const statusDiv = document.getElementById('status');
    const progressContainer = document.getElementById('progressContainer');
    const progressBar = document.getElementById('progressBar');

    // 1. Get team list from TBA (primary source — always available)
    statusDiv.innerText = `Fetching team list for ${eventKey} from TBA…`;
    let tbaTeams = [];
    try {
        const resp = await fetchTBA(`/event/${eventKey}/teams`);
        tbaTeams = Array.isArray(resp) ? resp : [];
    } catch (e) {
        statusDiv.innerText = `❌ Failed to reach TBA. Check your event key and network connection.`;
        return;
    }
    if (!tbaTeams.length) {
        statusDiv.innerText = `❌ No teams found for ${eventKey} on TBA. Check the event key.`;
        return;
    }

    // Build a name map from TBA data
    const tbaNameMap = {};
    for (const t of tbaTeams) tbaNameMap[t.team_number] = t.nickname || `Team ${t.team_number}`;

    // 2. Try Statbotics event bulk endpoint to get event-specific EPA breakdowns (optional)
    //    This only returns data if the event is hosted on Statbotics; if not, we still
    //    fetch per-team history via processTeamPerformance using year-level data.
    statusDiv.innerText = `Fetching Statbotics event data for ${eventKey}…`;
    const sbMap = {};
    try {
        const sbResp = await fetchStatbotics(`/v3/team_events?event=${eventKey}&limit=100`);
        if (sbResp.ok) {
            const sbJson = await sbResp.json();
            const sbList = sbJson.data || sbJson.results || sbJson;
            if (Array.isArray(sbList)) {
                for (const te of sbList) sbMap[te.team] = te;
            }
        }
    } catch (e) {
        console.warn('Statbotics event endpoint unreachable — will use year-level data per team');
    }

    // 3. Progress bar setup
    progressContainer.style.display = 'block';
    progressBar.style.width = '0%';
    const totalTeams = tbaTeams.length;
    let sbFailed = 0;

    // 4. Sync loop — always try processTeamPerformance (works without event-specific data);
    //    only fall back to a TBA stub if Statbotics is completely unreachable for that team.
    for (let i = 0; i < totalTeams; i++) {
        const tn = tbaTeams[i].team_number;
        statusDiv.innerText = `Syncing Team ${tn} (${i + 1}/${totalTeams})…`;

        try {
            // Pass event-specific data if available; processTeamPerformance handles null gracefully
            await processTeamPerformance(tn, eventKey, false, sbMap[tn] ?? null);
        } catch (e) {
            // Statbotics unreachable for this team — write a minimal TBA-only record
            console.warn(`Statbotics unavailable for team ${tn}: ${e.message}`);
            sbFailed++;
            const existing = await db.teams.get(tn);
            if (!existing) {
                await db.teams.put({
                    teamNumber:  tn,
                    teamName:    tbaNameMap[tn],
                    eventKey,
                    currentEPA:  null,
                    autoEPA:     null,
                    teleopEPA:   null,
                    endgameEPA:  null,
                    epa:         null,
                    rawStatboticsData: [],
                    lastUpdated: Date.now(),
                });
            } else if (tbaNameMap[tn] && tbaNameMap[tn] !== `Team ${tn}`) {
                await db.teams.update(tn, { teamName: tbaNameMap[tn] });
            }
        }

        progressBar.style.width = `${((i + 1) / totalTeams) * 100}%`;
        displayTeams();
    }

    // 5. Wrap up
    const sbNote = sbFailed > 0 ? ` (${sbFailed} team${sbFailed > 1 ? 's' : ''} missing Statbotics data)` : '';
    statusDiv.innerText = `✅ Sync complete! Loaded ${totalTeams} teams${sbNote}${statboticsSourceNote()}.`;
    setSyncTimestamp('statboticsProjections');
    progressBar.style.background = '#10b981';
    setTimeout(() => {
        progressContainer.style.display = 'none';
        progressBar.style.background = '#3b82f6';
    }, 2000);

    displayTeams();
}

window.syncStatboticsLive = async function () {
    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    if (!eventKey) { alert('Enter an Event Key first.'); return; }

    const statusDiv = document.getElementById('status');
    statusDiv.textContent = 'Fetching live Statbotics match data…';

    // Two parallel calls: match-by-match EPA for timeline, and event-level for component EPAs
    const [matchResp, teamEvResp] = await Promise.all([
        fetchStatbotics(`/v3/team_matches?event=${eventKey}&limit=1000`),
        fetchStatbotics(`/v3/team_events?event=${eventKey}&limit=100`),
    ]);
    const json = await matchResp.json();
    const eventMatches = json.data || json.results || json;

    if (!Array.isArray(eventMatches) || !eventMatches.length) {
        statusDiv.textContent = 'No Statbotics match data returned for this event.';
        return;
    }

    // Build team_event map for component EPA lookup
    const teamEvMap = {};
    if (teamEvResp.ok) {
        const teJson = await teamEvResp.json();
        const teList = teJson.data || teJson.results || teJson;
        if (Array.isArray(teList)) {
            for (const te of teList) teamEvMap[te.team] = te;
        }
    }

    // Group match records by team
    const byTeam = {};
    for (const m of eventMatches) {
        const tn = m.team;
        if (!byTeam[tn]) byTeam[tn] = [];
        byTeam[tn].push(m);
    }
    for (const tn of Object.keys(byTeam)) {
        byTeam[tn].sort((a, b) => (a.time || 0) - (b.time || 0));
    }

    const allTeams = await db.teams.toArray();
    let updated = 0;

    // Create records for teams not yet in db — allows live-only sync without history sync
    const existingNums = new Set(allTeams.map(t => t.teamNumber));
    const toCreate = [];
    for (const [tnStr, matches] of Object.entries(byTeam)) {
        const tn = parseInt(tnStr);
        if (existingNums.has(tn)) continue;
        const teData = teamEvMap[tn];
        const evEPA  = teData?.epa ?? null;
        const teBd   = evEPA?.breakdown ?? null;
        const played = matches.filter(m => m.status === 'Completed' && m.epa?.post != null);
        const latestEPA = played.length ? played[played.length - 1].epa.post
                        : (evEPA?.total_points?.mean ?? null);
        toCreate.push({
            teamNumber:  tn,
            teamName:    `Team ${tn}`,
            eventKey,
            currentEPA:  latestEPA,
            autoEPA:     teBd?.auto_points    ?? null,
            teleopEPA:   teBd?.teleop_points  ?? null,
            endgameEPA:  teBd?.endgame_points ?? null,
            epa:         evEPA,
            rawStatboticsData: matches,
            lastUpdated: Date.now(),
        });
        updated++;
    }
    if (toCreate.length) await db.teams.bulkPut(toCreate);

    for (const team of allTeams) {
        const tn = team.teamNumber;
        const newMatches = byTeam[tn];
        if (!newMatches) continue;

        const played = newMatches.filter(m => m.status === 'Completed' && m.epa?.post != null);
        if (!played.length) continue;

        const latestEPA = played[played.length - 1].epa.post;

        // Merge event matches into existing history (replace same match keys, keep the rest)
        const eventKeys = new Set(newMatches.map(m => m.match));
        const baseHistory = (team.rawStatboticsData || []).filter(m => !eventKeys.has(m.match));
        const merged = [...baseHistory, ...newMatches].sort((a, b) => (a.time || 0) - (b.time || 0));

        const teData = teamEvMap[tn];
        const evEPA  = teData?.epa ?? null;
        const teBd   = evEPA?.breakdown ?? null;

        await db.teams.update(tn, {
            currentEPA: latestEPA,
            rawStatboticsData: merged,
            ...(evEPA ? {
                autoEPA:    teBd?.auto_points    ?? team.autoEPA,
                teleopEPA:  teBd?.teleop_points  ?? team.teleopEPA,
                endgameEPA: teBd?.endgame_points ?? team.endgameEPA,
                epa:        evEPA,
            } : {}),
        });
        updated++;
    }

    displayTeams();
    await renderAtAGlance();
    setSyncTimestamp('statboticsLive');
    statusDiv.textContent = `✅ Live Statbotics sync complete — ${updated} team${updated !== 1 ? 's' : ''} updated${statboticsSourceNote()}.`;
};

async function _fetchAndStoreWebcasts(eventKey) {
    const evData = await fetchTBA(`/event/${eventKey}`);
    const webcasts = (evData.webcasts || []).filter(w => w.type === 'youtube');
    if (YT_KEY && webcasts.length > 0) {
        const ids = webcasts.map(w => w.channel).join(',');
        const ytData = await fetch(
            `https://www.googleapis.com/youtube/v3/videos?id=${ids}&part=liveStreamingDetails&key=${YT_KEY}`
        ).then(r => r.json());
        for (const item of (ytData.items || [])) {
            const wc = webcasts.find(w => w.channel === item.id);
            const startStr = item.liveStreamingDetails?.actualStartTime;
            if (wc && startStr) wc.startTimestamp = Math.floor(new Date(startStr).getTime() / 1000);
        }
    }
    localStorage.setItem(`webcasts_${eventKey}`, JSON.stringify(webcasts));
}

window.syncSchedule = async function () {
    const eventKey = document.getElementById('eventKeyInput').value.trim().toLowerCase();
    if (!eventKey) return alert("Please enter an Event Key.");

    const statusDiv = document.getElementById('status');
    statusDiv.innerText = "Fetching Schedule from TBA...";

    try {
        // TBA_API_KEY should be defined at the top of your file
        const response = await fetch(`https://www.thebluealliance.com/api/v3/event/${eventKey}/matches/simple`, {
            headers: { 'X-TBA-Auth-Key': TBA_KEY }
        });

        if (!response.ok) throw new Error("TBA Key invalid or Event not found.");

        const matches = await response.json();
        const qualMatches = matches
            .filter(m => m.comp_level === 'qm')
            .sort((a, b) => a.match_number - b.match_number);

        await db.matches.bulkPut(qualMatches.map(m => ({
            key: m.key,
            eventKey: eventKey,
            matchNumber: m.match_number,
            red: m.alliances.red.team_keys.map(t => t.replace('frc', '')),
            blue: m.alliances.blue.team_keys.map(t => t.replace('frc', '')),
            redScore: m.alliances.red.score,
            blueScore: m.alliances.blue.score,
            predictedTime: m.predicted_time || null,
            actualTime: m.actual_time || null,
            videos: (m.videos || []).filter(v => v.type === 'youtube').map(v => v.key),
        })));

        // Fetch webcasts from event metadata, then enrich with YouTube stream start times
        try { await _fetchAndStoreWebcasts(eventKey); } catch (e) { console.warn('Could not fetch webcasts:', e); }

        localStorage.setItem(`lastSync_schedule_${eventKey}`, new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));

        statusDiv.innerText = "✅ Schedule Sync Complete!";
        displaySchedule();
        if (document.getElementById('home-tab-live')?.style.display !== 'none') renderLiveEventHome();
        maybeAutoActivateNexus();
        startNexusDirectPolling();
    } catch (err) {
        console.error(err);
        statusDiv.innerText = "❌ TBA Schedule Sync Failed.";
    }

    localStorage.setItem('lastEventKey', eventKey);
};

// ── Auto-sync ─────────────────────────────────────────────────────────────



function _scheduleJitteredStatbotics() {
    if (state._statboticsJitterTimer) return; // already pending
    const delayMs = 180_000 + Math.random() * 120_000; // 3–5 min
    state._statboticsJitterFireAt = Date.now() + delayMs;
    _updateSyncDataStatus();
    state._statboticsJitterTimer = setTimeout(async () => {
        state._statboticsJitterTimer  = null;
        state._statboticsJitterFireAt = null;
        await window.syncStatboticsLive();
        state._statboticsLastMs = Date.now();
        _updateSyncDataStatus();
    }, delayMs);
}

function _updateSyncDataStatus() {
    const el = document.getElementById('sync-data-status');
    if (!el) return;
    const now = Date.now();
    const parts = [];

    if (state._tbaLastFreshMs) {
        parts.push(`TBA update: ${_fmtAgo(now - state._tbaLastFreshMs)}`);
    }

    if (isLocalEpaEnabled()) {
        if (state._localEpaLastMs) parts.push(`Local EPA: ${_fmtAgo(now - state._localEpaLastMs)}`);
    } else {
        if (state._statboticsJitterFireAt) {
            const inMin = Math.ceil(Math.max(0, state._statboticsJitterFireAt - now) / 60_000);
            parts.push(`Statbotics: updating in ~${inMin}m`);
        } else if (state._statboticsLastMs) {
            parts.push(`Statbotics: ${_fmtAgo(now - state._statboticsLastMs)}`);
        }
    }

    el.textContent = parts.join('  ·  ');
}

async function _runTBASyncs() {
    state._tbaGotFreshData = false;
    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    const hasSchedule = eventKey
        ? (await db.matches.where('eventKey').equals(eventKey).count()) > 0
        : false;

    if (!hasSchedule) {
        // No schedule yet — try to fetch it first
        await window.syncTBAMatches();
        const nowHasSchedule = eventKey
            ? (await db.matches.where('eventKey').equals(eventKey).count()) > 0
            : false;
        if (!nowHasSchedule) return;
        // Schedule just loaded with fresh data — run OPR and EPA immediately
        // (don't re-call syncTBAMatches; it would 304 and suppress the EPA run)
        await window.syncTBAOPR();
        if (isLocalEpaEnabled()) await computeLocalEPA();
        else _scheduleJitteredStatbotics();
        return;
    }

    await window.syncTBAOPR();
    await window.syncTBAMatches();
    if (state._tbaGotFreshData) {
        if (isLocalEpaEnabled()) await computeLocalEPA();
        else _scheduleJitteredStatbotics();
    }
}

// ── Local EPA Engine ──────────────────────────────────────────────────────────
// Replaces live Statbotics sync with client-side EPA computation when enabled.
// Uses Statbotics' Kalman update: per match, each team on the alliance gets
// Δ = K × (actual − predicted_alliance) / 3  where K decays as matches played.

function isLocalEpaEnabled() { return localStorage.getItem('localEpaEnabled') === 'true'; }

function teamHasSbEventData(team) {
    const ek = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    if (!ek || !team) return false;
    return (team.rawStatboticsData || []).some(m => m.event === ek && m.epa?.post);
}

function localEpaBadge(team = null) {
    if (!isLocalEpaEnabled()) return '';
    if (team && teamHasSbEventData(team)) return '';
    return `<span style="color:#60a5fa;font-size:0.65em;font-weight:600;margin-left:3px;">EST</span>`;
}

async function _capturePreEventEPA(teams) {
    const updates = teams
        .filter(t => t.preEventEPA == null && t.currentEPA != null)
        .map(t => db.teams.update(t.teamNumber, {
            preEventEPA:        t.currentEPA,
            preEventAutoEPA:    t.autoEPA    ?? null,
            preEventTeleopEPA:  t.teleopEPA  ?? null,
            preEventEndgameEPA: t.endgameEPA ?? null,
        }));
    await Promise.all(updates);
}

async function computeLocalEPA() {
    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    const [teams, matches, tbaTeams] = await Promise.all([
        db.teams.toArray(), db.matches.toArray(), db.tbaTeams.toArray(),
    ]);
    if (!teams.length) return;

    // Capture pre-event baseline for any teams added after local EPA was first enabled
    // (e.g. via syncStatboticsLive bulkPut). Without this, their seed falls back to
    // currentEPA which may already reflect mid-event Statbotics values.
    await _capturePreEventEPA(teams);

    // The replay itself is pure: src/analytics/local-epa.js.
    const { sbRestores, hasLocalTeams, updates } = replayLocalEPA({ eventKey, teams, matches, tbaTeams });

    // Restore statbotics values for teams that have current-event data, clearing any local overrides
    if (sbRestores.length > 0) {
        await Promise.all(sbRestores.map(r => db.teams.update(r.teamNumber, {
            currentEPA:       r.currentEPA,
            localEPATimeline: [],
        })));
    }

    if (!hasLocalTeams) {
        state._localEpaLastMs = Date.now();
        _updateSyncDataStatus();
        if (state.activeTeamNumber) {
            const refreshed = await db.teams.get(state.activeTeamNumber);
            if (refreshed) state.activeTeamData = refreshed;
        }
        await refreshEPADisplays(state.activeTeamNumber);
        if (state.activeTeamData && state.lastDetailDataSubTab === 'epa') renderChart(state.activeTeamData);
        return;
    }

    await Promise.all(updates.map(u => db.teams.update(u.teamNumber, u.fields)));

    state._localEpaLastMs = Date.now();
    _updateSyncDataStatus();

    // Refresh in-memory active team so renderOverview + chart use fresh EPA values
    if (state.activeTeamNumber) {
        const refreshed = await db.teams.get(state.activeTeamNumber);
        if (refreshed) state.activeTeamData = refreshed;
    }
    await refreshEPADisplays(state.activeTeamNumber);

    // Re-render chart if the EPA sub-tab is currently visible
    if (state.activeTeamData && state.lastDetailDataSubTab === 'epa') {
        renderChart(state.activeTeamData);
    }

    _setSnapshotStale(true);
}

function updateLocalEpaUI() {
    const btn   = document.getElementById('localEpaBtn');
    const label = document.getElementById('localEpaLabel');
    const enabled = isLocalEpaEnabled();
    if (btn)   btn.textContent   = enabled ? '✅' : '⬜';
    if (label) label.textContent = enabled ? 'On' : 'Off';
}

window.toggleLocalEpa = async function () {
    const enabling = !isLocalEpaEnabled();
    localStorage.setItem('localEpaEnabled', String(enabling));
    updateLocalEpaUI();
    _updateSyncDataStatus();

    if (enabling) {
        const teams = await db.teams.toArray();
        await _capturePreEventEPA(teams);
        await computeLocalEPA();
    } else {
        // Restore pre-event Statbotics baseline
        const teams = await db.teams.toArray();
        const ek = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
        await Promise.all(teams
            .filter(t => t.preEventEPA != null && !(ek && (t.rawStatboticsData || []).some(m => m.event === ek && m.epa?.post)))
            .map(t => db.teams.update(t.teamNumber, {
                currentEPA:       t.preEventEPA,
                autoEPA:          t.preEventAutoEPA    ?? t.autoEPA,
                teleopEPA:        t.preEventTeleopEPA  ?? t.teleopEPA,
                endgameEPA:       t.preEventEndgameEPA ?? t.endgameEPA,
                localEPATimeline: [],
            })));
        if (state.activeTeamNumber) {
            const refreshed = await db.teams.get(state.activeTeamNumber);
            if (refreshed) state.activeTeamData = refreshed;
        }
        await refreshEPADisplays(state.activeTeamNumber);
        if (state.activeTeamData && state.lastDetailDataSubTab === 'epa') {
            renderChart(state.activeTeamData);
        }
    }
};

function _updateAutoSyncStatus() {
    const el = document.getElementById('autoSyncStatus');
    if (!el) return;
    const m = Math.floor(state._autoSyncCountdown / 60);
    const s = String(state._autoSyncCountdown % 60).padStart(2, '0');
    el.textContent = `Next sync in ${m}:${s}`;
}

window.toggleAutoSync = function () {
    if (state._autoSyncTimer) {
        clearInterval(state._autoSyncTimer);
        clearInterval(state._autoSyncTick);
        clearTimeout(state._statboticsJitterTimer);
        state._autoSyncTimer         = null;
        state._autoSyncTick          = null;
        state._statboticsJitterTimer  = null;
        state._statboticsJitterFireAt = null;
        const btn = document.getElementById('autoSyncBtn');
        const sel = document.getElementById('autoSyncInterval');
        if (btn) { btn.textContent = 'Start Auto-Sync'; btn.style.background = '#059669'; }
        if (sel) sel.disabled = false;
        const status = document.getElementById('autoSyncStatus');
        if (status) status.textContent = '';
        _updateSyncDataStatus();
    } else {
        const minutes = parseInt(document.getElementById('autoSyncInterval')?.value || '5', 10);
        const totalSeconds = minutes * 60;
        state._autoSyncCountdown = totalSeconds;

        // TBA immediately; if fresh data comes back, triggers local EPA or jittered Statbotics
        _runTBASyncs();
        // Statbotics baseline — skipped when local EPA mode is active
        if (!isLocalEpaEnabled()) {
            window.syncStatboticsLive().then(() => {
                state._statboticsLastMs = Date.now();
                _updateSyncDataStatus();
            });
        }

        state._autoSyncTimer = setInterval(() => {
            state._autoSyncCountdown = totalSeconds;
            _runTBASyncs();
        }, totalSeconds * 1000);

        state._autoSyncTick = setInterval(() => {
            state._autoSyncCountdown = Math.max(0, state._autoSyncCountdown - 1);
            _updateAutoSyncStatus();
            _updateSyncDataStatus();
        }, 1000);

        const btn = document.getElementById('autoSyncBtn');
        const sel = document.getElementById('autoSyncInterval');
        if (btn) { btn.textContent = 'Stop Auto-Sync'; btn.style.background = '#ef4444'; }
        if (sel) sel.disabled = true;
        _updateAutoSyncStatus();
    }
};






// ── Scouting data sync ────────────────────────────────────────────────────────


// ── Adjustments bundle (ignored matches, ceilings, notes) ────────────────────

window.clearCache = async function () {
    if (!confirm("Clear all API data (Statbotics + TBA)? This cannot be undone.")) {
        return;
    }

    try {
        await db.teams.clear();
        await db.tbaTeams.clear();
        await db.matches.clear();
        await _clearTrackCache();

        // Clear persisted sync state
        localStorage.removeItem('lastEventKey');
        updateAppEventKey(null);
        localStorage.removeItem('pickListOrder');
        localStorage.removeItem('mockDraftState');
        localStorage.removeItem('realDraftState');
        localStorage.removeItem('draftState');
        for (const key of ['statboticsLive', 'tbaOPR', 'tbaMatches']) {
            localStorage.removeItem(`lastSync_${key}`);
            const el = document.getElementById(`ts-${key}`);
            if (el) el.textContent = '';
        }
        Object.keys(localStorage).filter(k => k.startsWith('archiveCoverage_')).forEach(k => localStorage.removeItem(k));
        updateOBEStatus(null);

        // Clear the event key input
        const input = document.getElementById('eventKeyInput');
        if (input) input.value = '';

        const statusDiv = document.getElementById('status');
        if (statusDiv) statusDiv.innerText = 'Cache cleared.';

        displayTeams();
        displaySchedule();

        console.log("Database cache cleared.");
    } catch (err) {
        console.error("Error clearing cache:", err);
        alert("Failed to clear cache. Check console for details.");
    }
};

// Track data is cached in THREE places and clearing one without the others is worse than
// clearing none: the Dexie rows, the in-memory manifest, and the Routes tab's memo. Leave
// the memo set and the tab keeps painting the old event's routes from a stale closure;
// leave the manifest and the next render re-populates Dexie from it immediately.
async function _clearTrackCache() {
    try { await db.matchTracks.clear(); } catch { /* table absent on a stale schema */ }
    state._tracksManifest = null;
    state.routesRenderedFor = null;
}

async function _silentClearEvent(eventKey) {
    await db.teams.clear();
    await db.tbaTeams.clear();
    await db.matches.clear();
    // Cleared wholesale like the tables above, not filtered to eventKey, so that "clear
    // the event" means the same thing for every table. Losing another event's cached
    // routes costs one re-fetch from public/tracks/, which is the cheapest thing here.
    await _clearTrackCache();

    for (const key of ['statboticsLive', 'tbaOPR', 'tbaMatches', 'statboticsProjections']) {
        localStorage.removeItem(`lastSync_${key}`);
        const el = document.getElementById(`ts-${key}`);
        if (el) el.textContent = '';
    }
    localStorage.removeItem(`archiveCoverage_${eventKey}`);
    localStorage.removeItem(`scoutingData_${eventKey}`);
    localStorage.removeItem(`scoutingFusedStats_${eventKey}`);
    localStorage.removeItem('lastSync_scoutingData');
    localStorage.removeItem(`pitData_${eventKey}`);
    localStorage.removeItem('lastSync_pitData');
    localStorage.removeItem(`tbaAlliances_${eventKey}`);
    localStorage.removeItem('mockDraftState');
    localStorage.removeItem('realDraftState');
    localStorage.removeItem(`rpThresholds_${eventKey}`);
    localStorage.removeItem(`wlCalibrationBeta_${eventKey}`);
    localStorage.removeItem(`wlPreEventSnapshot_${eventKey}`);
    localStorage.removeItem(`webcasts_${eventKey}`);
    localStorage.removeItem(`eventNotes_${eventKey}`);

    localStorage.setItem('nexusEnabled', 'false');
    localStorage.removeItem('nexusEventKeyOverride');

    state._bannerMatchTime = null;
    const _cb = document.getElementById('match-countdown-banner');
    if (_cb) _cb.style.display = 'none';
    state.wlDetailCache = null;
    state.wlPreEventCache = null;
    state.wlComputedAsOf = null;
    state.wlCalibrationBeta = 0.982;
    state.watchListDirty = true;

    destroyChart('team');
    destroyChart('tba');
    destroyChart('matchInfluence');
    destroyChart('dashboard');
}

window.clearEvent = async function () {
    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    if (!eventKey) { alert('No event key set — enter one first.'); return; }
    if (!confirm(`Clear all data for ${eventKey} (API cache, scouting, and pit data)? This cannot be undone.`)) return;

    try {
        state.nexusMatchCache = {};
        await _silentClearEvent(eventKey);
        updateOBEStatus(eventKey);

        await displayTeams();
        await displayTBATeams();
        await displaySchedule();
        await renderAtAGlance();
        await renderPickList();
        renderScoutingSection();
        displayScoutingTeams();

        localStorage.removeItem('lastEventKey');
        const keyInput = document.getElementById('eventKeyInput');
        if (keyInput) keyInput.value = '';
        updateAppEventKey(null);

        const nexusKeyInput = document.getElementById('nexusEventKeyOverride');
        if (nexusKeyInput) nexusKeyInput.value = '';
        updateNexusUI();
    } catch (err) {
        console.error('Error clearing event:', err);
        alert('Failed to clear event data. Check console for details.');
    }
};

window.clearScouting = function () {
    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    if (!eventKey) return;
    if (!confirm(`Clear all scouting data (match + pit) for ${eventKey}? This cannot be undone.`)) return;
    localStorage.removeItem(`scoutingData_${eventKey}`);
    localStorage.removeItem(`scoutingFusedStats_${eventKey}`);
    localStorage.removeItem('lastSync_scoutingData');
    localStorage.removeItem(`pitData_${eventKey}`);
    localStorage.removeItem('lastSync_pitData');
    renderScoutingSection();
    displayScoutingTeams();
};




window.runManualAnalysis = async function () {
    if (!state.activeTeamNumber) {
        console.error("No active team selected.");
        return;
    }

    // --- FIX: The Bulletproof Fetch ---
    // Try it exactly as stored first, then fallback to Integer just in case
    let team = await db.teams.get(state.activeTeamNumber);
    if (!team) {
        team = await db.teams.get(parseInt(state.activeTeamNumber));
    }

    if (!team) {
        alert("Error: Could not load team data from database.");
        return;
    }

    const startInput = parseInt(document.getElementById('mathStart').value);
    const endInput = parseInt(document.getElementById('mathEnd').value);

    // Get only the completed matches with EPA
    const playedMatches = team.rawStatboticsData.filter(m => m.epa?.post);

    // Slice based on match index (1-based for user friendliness)
    const selection = playedMatches.slice(startInput - 1, endInput);
    const epaTimeline = selection.map(m => m.epa.post);

    if (epaTimeline.length < 5) {
        document.getElementById('analysisFeedback').innerText = "❌ Need at least 5 matches in range.";
        return;
    }

    document.getElementById('analysisFeedback').innerText = "Calculating...";

    // Run the Math
    const fitParams = fitExponentialGrowth(epaTimeline);
    const analysis = getBootstrappedCeiling(epaTimeline);

    // Temporarily store it on the object so the chart can see it
    team.analysis = analysis;
    team.analysis.rawParams = fitParams;
    team.analysis.startIndex = startInput - 1; // Used for chart alignment

    // Update UI Stats
    document.getElementById('detailStats').innerHTML = `
        <div style="background:#333; padding:15px; border-radius:8px;">
            <label style="color:#888; font-size:0.8em;">RANGE CURRENT</label>
            <div style="font-size:1.5em; font-weight:bold;">${epaTimeline[epaTimeline.length - 1]}</div>
        </div>
        <div style="background:#333; padding:15px; border-radius:8px;">
            <label style="color:#888; font-size:0.8em;">PROJECTED CEILING</label>
            <div style="font-size:1.5em; font-weight:bold; color:#4ade80;">${analysis.ceiling}</div>
        </div>
        <div style="background:#333; padding:15px; border-radius:8px;">
            <label style="color:#888; font-size:0.8em;">CONFIDENCE</label>
            <div>${analysis.lowerBound} - ${analysis.upperBound}</div>
        </div>
    `;

    // SAVE THE ANALYSIS: This makes the result show up in the main table permanently
    await db.teams.update(team.teamNumber, {
        analysis: team.analysis
    });

    refreshEPADisplays();

    document.getElementById('analysisFeedback').innerText = `✅ Analysis complete for matches ${startInput} to ${Math.min(endInput, playedMatches.length)}.`;

    // Re-draw the chart with the new trendline
    renderChart(team);
};




// 7. UI HOOKS


let currentSortOrder = 1; // 1 for descending, -1 for ascending
let currentSortColumn = 'ceiling'; // Add this line

window.sortBy = function (column) {
    if (currentSortColumn === column) {
        // If clicking the same column, flip the direction
        currentSortOrder *= -1;
    } else {
        // If clicking a new column, set it as active and default to Highest First
        currentSortColumn = column;
        currentSortOrder = 1;

        // Exception: Team Numbers usually make more sense sorted Lowest First
        if (column === 'teamNumber') currentSortOrder = -1;
    }
    displayTeams(); // Redraw the table with the new sorting rules
};





function renderTeamChart(sortedTeams) {
    const ctx = document.getElementById('teamComparisonChart').getContext('2d');
    destroyChart('team');

    const isMobile = document.body.classList.contains('mobile-ui');
    // Prepare labels (Team Numbers)
    const labels = sortedTeams.map(t => t.teamNumber.toString());

    replaceChart('team', ctx, {
        type: 'bar',
        data: {
            labels: labels,
            datasets: [
                {
                    label: 'Auto',
                    data: sortedTeams.map(t => t.autoEPA || 0),
                    backgroundColor: '#fbbf24',
                    stack: 'EPA',
                    order: 10,
                },
                {
                    label: 'Teleop',
                    data: sortedTeams.map(t => t.teleopEPA || 0),
                    backgroundColor: '#3b82f6',
                    stack: 'EPA',
                    order: 10,
                },
                {
                    label: 'Endgame',
                    data: sortedTeams.map(t => t.endgameEPA || 0),
                    backgroundColor: '#10b981',
                    stack: 'EPA',
                    order: 10,
                },
                {
                    type: 'scatter',
                    label: 'EPA',
                    data: sortedTeams.map(t => t.currentEPA || 0),
                    backgroundColor: sortedTeams.map(t => {
                        const c = t.analysis?.ceiling;
                        return (c != null && c !== '—' && c !== 'N/A') ? 'rgba(0,0,0,0)' : '#ffffff';
                    }),
                    borderColor: '#ffffff',
                    borderWidth: 2,
                    pointStyle: 'circle',
                    pointRadius: isMobile ? 2.5 : 5,
                    pointHoverRadius: isMobile ? 4 : 7,
                    order: 1,
                },
                {
                    type: 'line',
                    label: 'Ceiling',
                    data: sortedTeams.map(t => {
                        const c = t.analysis?.ceiling;
                        return (c != null && c !== '—' && c !== 'N/A') ? parseFloat(c) : null;
                    }),
                    borderColor: '#4ade80',
                    borderDash: [5, 5],
                    borderWidth: 1.5,
                    pointBackgroundColor: '#ffffff',
                    pointBorderColor: '#ffffff',
                    pointStyle: 'circle',
                    pointRadius: isMobile ? 3 : 6,
                    pointHoverRadius: isMobile ? 4 : 8,
                    spanGaps: false,
                    fill: false,
                    order: 2,
                }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            scales: {
                x: {
                    stacked: true,
                    grid: { display: false },
                    ticks: { color: '#94a3b8', font: { size: 10 } }
                },
                y: {
                    beginAtZero: true,
                    grid: { color: '#334155' },
                    ticks: { color: '#94a3b8' },
                    title: { display: true, text: 'Expected Points Added (EPA)', color: '#94a3b8' }
                }
            },
            plugins: {
                legend: {
                    position: 'top',
                    labels: { color: '#f8fafc', usePointStyle: true }
                },
                tooltip: {
                    mode: 'index',
                    intersect: false
                }
            }
        }
    });
}




window.displayTeams = async function () {
    const allTeams = await db.teams.toArray();
    const tableBody = document.getElementById('teamBody');
    //const searchVal = document.getElementById('teamSearch')?.value || '';
    const table = document.getElementById('teamTable');

    if (allTeams.length === 0) {
        table.style.display = 'none';
        return;
    }
    table.style.display = 'table';

    // Compute tier by ceiling EPA rank across all teams
    const sortedForTier = [...allTeams].sort((a, b) =>
        (b.analysis?.ceiling || b.currentEPA || 0) - (a.analysis?.ceiling || a.currentEPA || 0));
    const teamTierMap = new Map(sortedForTier.map((t, i) => [
        t.teamNumber, i < 8 ? 'S' : i < 20 ? 'A' : i < 32 ? 'B' : 'C'
    ]));

    // 2. Sort logic (Maintains your preferred order)
    allTeams.sort((a, b) => {
        let valA, valB;

        switch (currentSortColumn) {
            case 'teamNumber':
                valA = a.teamNumber;
                valB = b.teamNumber;
                break;
            case 'autoEPA':
                valA = a.autoEPA || 0;
                valB = b.autoEPA || 0;
                break;
            case 'teleopEPA':
                valA = a.teleopEPA || 0;
                valB = b.teleopEPA || 0;
                break;
            case 'endgameEPA':
                valA = a.endgameEPA || 0;
                valB = b.endgameEPA || 0;
                break;
            case 'currentEPA':
                valA = a.currentEPA || 0;
                valB = b.currentEPA || 0;
                break;
            case 'ceiling':
            default:
                valA = a.analysis?.ceiling || a.currentEPA || 0;
                valB = b.analysis?.ceiling || b.currentEPA || 0;
                break;
        }

        // parseFloat ensures we are doing math on numbers, not strings
        return (parseFloat(valB) - parseFloat(valA)) * currentSortOrder;
    });

    // 2. Render the Chart with the current list
    renderTeamChart(allTeams);

    tableBody.innerHTML = '';

    allTeams.forEach(team => {
        const analysis = team.analysis || { ceiling: "—", lowerBound: "—", upperBound: "—" };
        const { ceiling, lowerBound, upperBound } = analysis;

        const tier = teamTierMap.get(team.teamNumber) || 'C';
        const row = document.createElement('tr');
        row.style.backgroundColor = TIER_STYLE[tier].bg;
        row.style.borderLeft = `6px solid ${TIER_STYLE[tier].color}`;

        // --- THE FIX ---
        // 1. Change the mouse to a pointer so it feels like a button
        row.style.cursor = 'pointer';

        // 2. Attach the click event to the entire row safely
        row.onclick = () => viewTeamDetail(team.teamNumber, 'epa-opr');

        // Notice we removed the onclick="" from the <td> string
        const _eb = localEpaBadge(team);
        row.innerHTML = `
            <td>${tierBadge(tier)}</td>
            <td style="white-space:nowrap;"><strong>${team.teamNumber}</strong>${ownStar(team.teamNumber)}</td>
            <td>${team.currentEPA ? team.currentEPA.toFixed(1) : 'N/A'}${_eb}</td>
            <td class="ceiling-cell"><strong>${ceiling}</strong></td>
            <td style="color:#aaa;">${team.autoEPA ? team.autoEPA.toFixed(1) + _eb : '-'}</td>
            <td style="color:#aaa;">${team.teleopEPA ? team.teleopEPA.toFixed(1) + _eb : '-'}</td>
            <td style="color:#aaa;">${team.endgameEPA ? team.endgameEPA.toFixed(1) + _eb : '-'}</td>
        `;

        tableBody.appendChild(row);
    });
}


// And add this at the very bottom of main.js to load on startup
displayTeams();




// ─── OPR COMPUTATION ────────────────────────────────────────────────────────

// ─── TBA OPR SYNC ────────────────────────────────────────────────────────────

window.syncTBAOPR = async function () {
    const eventKey = document.getElementById('eventKeyInput').value.trim().toLowerCase();
    if (!eventKey) return alert("Please enter an Event Key.");
    const statusDiv = document.getElementById('status');
    statusDiv.innerText = "Fetching TBA OPR & COPR data...";
    try {
        const [oprData, coprData] = await Promise.all([
            fetchTBA(`/event/${eventKey}/oprs`),
            fetchTBA(`/event/${eventKey}/coprs`)
        ]);
        if (!oprData?.oprs) throw new Error("No OPR data found. Event may not have played yet.");

        // Detect component fields from COPRs response
        let autoMap = null, teleopMap = null, endgameMap = null;
        if (coprData && typeof coprData === 'object' && !coprData.Errors) {
            const keys = Object.keys(coprData);
            console.log('[TBA COPRs] Available components:', keys.join(', '));
            // Which COPR components make up each period is game knowledge: see
            // coprComponents in games/<year>.js. Without one, guess the common names.
            const comps = getGameConfig(eventKey)?.coprComponents ?? {
                auto:    [['totalAutoPoints', 'autoPoints'].find(k => keys.includes(k))],
                teleop:  [['totalTeleopPoints', 'teleopPoints'].find(k => keys.includes(k))],
                endgame: [],
            };
            // Sum the listed components per team; null when none of them is present.
            const sumCopr = fields => {
                const maps = (fields || []).map(f => f && coprData[f]).filter(Boolean);
                if (!maps.length) return null;
                const teamKeys = new Set(maps.flatMap(mp => Object.keys(mp)));
                return Object.fromEntries([...teamKeys].map(k => [k, maps.reduce((s, mp) => s + (mp[k] || 0), 0)]));
            };
            autoMap = sumCopr(comps.auto);
            teleopMap = sumCopr(comps.teleop);
            endgameMap = sumCopr(comps.endgame);
        }

        const teamKeys = Object.keys(oprData.oprs).sort();
        const records = teamKeys.map(key => ({
            teamNumber: parseInt(key.replace('frc', '')),
            teamKey: key,
            eventKey,
            opr: +(oprData.oprs[key] || 0).toFixed(2),
            dpr: +(oprData.dprs[key] || 0).toFixed(2),
            ccwm: +(oprData.ccwms[key] || 0).toFixed(2),
            autoOPR: autoMap ? +(autoMap[key] || 0).toFixed(2) : null,
            teleopOPR: teleopMap ? +(teleopMap[key] || 0).toFixed(2) : null,
            endgameOPR: endgameMap ? +(endgameMap[key] || 0).toFixed(2) : null,
            lastUpdated: Date.now()
        }));
        await db.tbaTeams.bulkPut(records);
        setSyncTimestamp('tbaOPR');
        statusDiv.innerText = `✅ TBA OPR synced for ${records.length} teams.`;
        await displayTBATeams();
        _setSnapshotStale(true);
    } catch (err) {
        console.error(err);
        statusDiv.innerText = `❌ TBA OPR Sync Failed: ${err.message}`;
    }
};

window.syncTBAMatches = async function () {
    const eventKey = document.getElementById('eventKeyInput').value.trim().toLowerCase();
    if (!eventKey) return alert("Please enter an Event Key.");
    const statusDiv = document.getElementById('status');
    statusDiv.innerText = "Fetching full match data from TBA...";
    try {
        const matches = await fetchTBA(`/event/${eventKey}/matches`);
        if (!Array.isArray(matches)) throw new Error("Invalid match data from TBA.");

        // Snapshot already-scored matches before overwriting, for new-score notifications
        const scoredBefore = new Set(
            (await db.matches.where('eventKey').equals(eventKey).toArray())
                .filter(m => m.redScore > -1).map(m => m.key)
        );

        const records = matches.map(m => ({
            key: m.key,
            eventKey,
            compLevel: m.comp_level,
            matchNumber: m.match_number,
            setNumber: m.set_number ?? null,
            red: (m.alliances?.red?.team_keys || []).map(k => k.replace('frc', '')),
            blue: (m.alliances?.blue?.team_keys || []).map(k => k.replace('frc', '')),
            redScore: m.alliances?.red?.score ?? -1,
            blueScore: m.alliances?.blue?.score ?? -1,
            redBreakdown: m.score_breakdown?.red || null,
            blueBreakdown: m.score_breakdown?.blue || null,
            predictedTime: m.predicted_time || null,
            actualTime: m.actual_time || null,
            videos: (m.videos || []).filter(v => v.type === 'youtube').map(v => v.key),
        }));
        await db.matches.bulkPut(records);

        // Notify for each newly posted score that involves the focused team
        const focused = window.currentFocusedTeam;
        if (focused) {
            for (const r of records) {
                if (r.redScore > -1 && !scoredBefore.has(r.key)) {
                    const allTeams = [...(r.red || []), ...(r.blue || [])];
                    if (allTeams.includes(focused)) {
                        const notifId = `score-${r.key}`;
                        if (!_firedNotifIds.has(notifId)) {
                            _firedNotifIds.add(notifId);
                            const redWon = r.redScore > r.blueScore;
                            const result = redWon ? 'Red wins' : r.blueScore > r.redScore ? 'Blue wins' : 'Tie';
                            fireNotif(
                                `QM ${r.matchNumber} scored — ${result}`,
                                `${r.redScore}–${r.blueScore} · Red: ${(r.red||[]).join(', ')} · Blue: ${(r.blue||[]).join(', ')}`,
                                notifId
                            );
                        }
                    }
                }
            }
        }

        setSyncTimestamp('tbaMatches');
        state.watchListDirty = true;
        const qualCount = records.filter(r => r.compLevel === 'qm').length;
        const playoffCount = records.length - qualCount;
        statusDiv.innerText = `✅ TBA Matches synced (${qualCount} qual${playoffCount ? `, ${playoffCount} playoff` : ''}).`;
        displaySchedule();
        maybeAutoActivateNexus();
        startNexusDirectPolling();
        check1768QueueNotifications();

        // Auto-fetch webcasts if they haven't been stored yet for this event
        if (!JSON.parse(localStorage.getItem(`webcasts_${eventKey}`) || '[]').length) {
            _fetchAndStoreWebcasts(eventKey).catch(e => console.warn('Could not fetch webcasts:', e));
        }
    } catch (err) {
        console.error(err);
        statusDiv.innerText = `❌ TBA Matches Sync Failed: ${err.message}`;
    }
};



// ─── TBA CHART & TABLE ───────────────────────────────────────────────────────

let tbaSortColumn = 'opr';
let tbaSortOrder = 1;
let currentTBATab = 'teams';

window.sortTBABy = function (column) {
    if (tbaSortColumn === column) {
        tbaSortOrder *= -1;
    } else {
        tbaSortColumn = column;
        tbaSortOrder = column === 'teamNumber' ? -1 : 1;
    }
    displayTBATeams();
};

function renderTBAChart(teams, effOPR) {
    const ctx = document.getElementById('tbaComparisonChart').getContext('2d');
    destroyChart('tba');
    const isMobile = document.body.classList.contains('mobile-ui');
    const hasComponents = teams.some(t => t.autoOPR != null);
    const labels = teams.map(t => t.teamNumber.toString());
    const getOPR = effOPR || (t => t.opr || 0);
    const datasets = hasComponents ? [
        { label: 'Auto OPR', data: teams.map(t => t.autoOPR || 0), backgroundColor: '#fbbf24', stack: 'OPR', order: 10 },
        { label: 'Teleop OPR', data: teams.map(t => t.teleopOPR || 0), backgroundColor: '#3b82f6', stack: 'OPR', order: 10 },
        { label: 'Endgame OPR', data: teams.map(t => t.endgameOPR || 0), backgroundColor: '#10b981', stack: 'OPR', order: 10 }
    ] : [
        { label: 'OPR', data: teams.map(t => t.opr || 0), backgroundColor: '#3b82f6', stack: 'OPR', order: 10 }
    ];
    datasets.push({
        type: 'scatter',
        label: 'OPR',
        data: teams.map(getOPR),
        backgroundColor: '#ffffff',
        borderColor: '#ffffff',
        borderWidth: 2,
        pointStyle: 'circle',
        pointRadius: isMobile ? 2.5 : 5,
        pointHoverRadius: isMobile ? 4 : 7,
        order: 1,
    });
    replaceChart('tba', ctx, {
        type: 'bar',
        data: { labels, datasets },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            scales: {
                x: { stacked: true, grid: { display: false }, ticks: { color: '#94a3b8', font: { size: 10 } } },
                y: {
                    beginAtZero: true, stacked: true, grid: { color: '#334155' }, ticks: { color: '#94a3b8' },
                    title: { display: true, text: 'OPR', color: '#94a3b8' }
                }
            },
            plugins: {
                legend: { position: 'top', labels: { color: '#f8fafc', usePointStyle: true } },
                tooltip: { mode: 'index', intersect: false }
            }
        }
    });
}

window.displayTBATeams = async function () {
    const allTeams = await db.tbaTeams.toArray();
    const allMatches = await db.matches.toArray();
    const tableBody = document.getElementById('tbaBody');
    const table = document.getElementById('tbaTable');
    const globalIgnoreNote = document.getElementById('tbaGlobalIgnoreNote');
    if (allTeams.length === 0) { table.style.display = 'none'; return; }

    // Recompute OPR excluding any globally ignored matches.
    const globalIgnored = new Set(allMatches.filter(m => m.globallyIgnored).map(m => m.key));
    let globalOPRMap = null;
    if (globalIgnored.size > 0) {
        const teamNums = allTeams.map(t => t.teamNumber);
        const activePlayed = allMatches.filter(m =>
            (m.redScore ?? -1) >= 0 && (m.blueScore ?? -1) >= 0 && !globalIgnored.has(m.key)
        );
        const recomputed = computeLocalOPR(activePlayed, teamNums);
        if (recomputed) {
            globalOPRMap = Object.fromEntries(teamNums.map((num, i) => [num, recomputed[i]]));
        }
    }
    if (globalIgnoreNote) {
        if (globalIgnored.size > 0) {
            globalIgnoreNote.textContent = `OPRs recomputed excluding ${globalIgnored.size} globally ignored match${globalIgnored.size > 1 ? 'es' : ''}.`;
            globalIgnoreNote.style.display = 'block';
        } else {
            globalIgnoreNote.style.display = 'none';
        }
    }

    // Use individually-ignored LOO, then globally-recomputed OPR, then raw TBA OPR.
    const effOPR = t => {
        const keys = getTeamIgnoredKeys(t);
        if (keys.length > 0 && t.adjustedOPR != null && keys.some(k => !globalIgnored.has(k)))
            return t.adjustedOPR;
        if (globalOPRMap) return globalOPRMap[t.teamNumber] ?? (t.opr || 0);
        return t.opr || 0;
    };

    allTeams.sort((a, b) => {
        let valA, valB;
        switch (tbaSortColumn) {
            case 'teamNumber': valA = a.teamNumber; valB = b.teamNumber; break;
            case 'dpr': valA = a.dpr || 0; valB = b.dpr || 0; break;
            case 'ccwm': valA = a.ccwm || 0; valB = b.ccwm || 0; break;
            case 'autoOPR': valA = a.autoOPR ?? 0; valB = b.autoOPR ?? 0; break;
            case 'teleopOPR': valA = a.teleopOPR ?? 0; valB = b.teleopOPR ?? 0; break;
            case 'endgameOPR': valA = a.endgameOPR ?? 0; valB = b.endgameOPR ?? 0; break;
            default: valA = effOPR(a); valB = effOPR(b);
        }
        return (parseFloat(valB) - parseFloat(valA)) * tbaSortOrder;
    });
    const tbaForTier = [...allTeams].sort((a, b) => effOPR(b) - effOPR(a));
    const tbaTierMap = new Map(tbaForTier.map((t, i) => [
        t.teamNumber, i < 8 ? 'S' : i < 20 ? 'A' : i < 32 ? 'B' : 'C'
    ]));
    renderTBAChart(allTeams, effOPR);
    table.style.display = 'table';
    tableBody.innerHTML = '';
    const hasComponents = allTeams.some(t => t.autoOPR != null);
    allTeams.forEach(team => {
        const eff = effOPR(team);
        const tier = tbaTierMap.get(team.teamNumber) || 'C';
        const row = document.createElement('tr');
        row.style.backgroundColor = TIER_STYLE[tier].bg;
        row.style.borderLeft = `6px solid ${TIER_STYLE[tier].color}`;
        row.style.cursor = 'pointer';
        row.onclick = () => viewTeamDetail(team.teamNumber, 'epa-opr');
        const oprCell = getTeamIgnoredKeys(team).some(k => !globalIgnored.has(k))
            ? `${eff.toFixed(1)}&thinsp;<span style="color:#fbbf24; font-size:0.7em; font-weight:600;">ADJ</span>`
            : eff.toFixed(1);
        row.innerHTML = `
            <td>${tierBadge(tier)}</td>
            <td style="white-space:nowrap;"><strong>${team.teamNumber}</strong>${ownStar(team.teamNumber)}</td>
            <td>${oprCell}</td>
            <td style="color:${team.ccwm >= 0 ? '#4ade80' : '#f87171'}">${team.ccwm.toFixed(1)}</td>
            <td style="color:#aaa;">${hasComponents && team.autoOPR != null ? team.autoOPR.toFixed(1) : '—'}</td>
            <td style="color:#aaa;">${hasComponents && team.teleopOPR != null ? team.teleopOPR.toFixed(1) : '—'}</td>
            <td style="color:#aaa;">${hasComponents && team.endgameOPR != null ? team.endgameOPR.toFixed(1) : '—'}</td>
        `;
        tableBody.appendChild(row);
    });
};


// ─── HOME: AT A GLANCE ───────────────────────────────────────────────────────

let glanceSortColumn = 'rp';
let glanceSortOrder = 1; // 1 = descending

window.switchHomeTab = function (tab) {
    ['live', 'setup', 'overview', 'stream'].forEach(t => {
        const display = t === tab ? (t === 'setup' || t === 'live' ? 'grid' : 'block') : 'none';
        document.getElementById(`home-tab-${t}`).style.display = display;
    });
    document.querySelectorAll('#homeTabs .detail-tab-btn').forEach((btn, i) => {
        btn.classList.toggle('active', ['live', 'setup', 'overview', 'stream'][i] === tab);
    });
    if (tab === 'live') renderLiveEventHome();
    if (tab === 'overview') renderAtAGlance();
    if (tab === 'stream')   renderStreamsTab();
};

window.sortGlanceBy = function (col) {
    if (glanceSortColumn === col) {
        glanceSortOrder *= -1;
    } else {
        glanceSortColumn = col;
        glanceSortOrder = 1;
    }
    renderAtAGlance();
};

let dashboardChartCondensed = true;
let lastDashboardRows       = null;

window.toggleDashboardCondense = function () {
    dashboardChartCondensed = !dashboardChartCondensed;
    const btn = document.getElementById('dashboardCondenseBtn');
    if (btn) btn.textContent = dashboardChartCondensed ? 'Expand' : 'Condense';
    if (lastDashboardRows) renderDashboardChart(lastDashboardRows);
};

function renderDashboardChart(rows) {
    lastDashboardRows = rows;
    const canvas = document.getElementById('dashboardComparisonChart');
    if (!canvas) return;
    destroyChart('dashboard');

    const labels  = rows.map(r => String(r.team.teamNumber));
    const epas    = rows.map(r => r.epaVal   ?? null);
    const oprs    = rows.map(r => r.opr      ?? null);
    const scouts  = rows.map(r => r.scoutEPA ?? null);
    const hasOPR   = oprs.some(v => v != null);
    const hasScout = scouts.some(v => v != null);

    const datasets = [
        { label: 'Statbotics EPA', data: epas,   backgroundColor: '#f59e0baa', borderColor: '#f59e0b', borderWidth: 1 },
        ...(hasOPR   ? [{ label: 'TBA OPR',   data: oprs,   backgroundColor: '#60a5faaa', borderColor: '#60a5fa', borderWidth: 1 }] : []),
        ...(hasScout ? [{ label: 'Scout EPA',  data: scouts, backgroundColor: '#4ade80aa', borderColor: '#4ade80', borderWidth: 1 }] : []),
    ];

    // Per-team column width: condensed aims to fit ~800px; expanded gives comfortable spacing.
    const perTeam = dashboardChartCondensed
        ? Math.max(14, Math.floor(800 / Math.max(rows.length, 1)))
        : 52;
    const w = Math.max(640, rows.length * perTeam);
    canvas.width  = w;  canvas.style.width  = w + 'px';
    canvas.height = 240; canvas.style.height = '240px';

    // Subtle tier-colored background band behind each team's bar group.
    const TIER_RGBA = { S: 'rgba(245,158,11,0.13)', A: 'rgba(74,222,128,0.10)',
                        B: 'rgba(168,85,247,0.09)',  C: 'rgba(100,116,139,0.05)' };
    const tierColors = rows.map(r => TIER_RGBA[r.tier] ?? TIER_RGBA.C);

    const tierBgPlugin = {
        id: 'dashboardTierBg',
        beforeDraw(chart) {
            const { ctx, chartArea, scales } = chart;
            if (!chartArea) return;
            const step = scales.x.width / Math.max(labels.length, 1);
            const half = step / 2;
            ctx.save();
            tierColors.forEach((color, i) => {
                const cx = scales.x.getPixelForValue(i);
                ctx.fillStyle = color;
                ctx.fillRect(cx - half, chartArea.top, step, chartArea.bottom - chartArea.top);
            });
            ctx.restore();
        },
    };

    const condensed = dashboardChartCondensed;
    replaceChart('dashboard', canvas.getContext('2d'), {
        type: 'bar',
        data: { labels, datasets },
        plugins: [tierBgPlugin],
        options: {
            responsive: false,
            maintainAspectRatio: false,
            animation: false,
            plugins: {
                legend: { labels: { color: '#94a3b8', font: { size: 11 } } },
                tooltip: { callbacks: { title: ctx => 'Team ' + ctx[0].label } },
            },
            scales: {
                x: {
                    ticks: {
                        color: '#94a3b8',
                        font: { size: condensed ? 8 : 10 },
                        maxRotation: condensed ? 90 : 0,
                        minRotation: condensed ? 90 : 0,
                    },
                    grid: { color: '#1e293b' },
                },
                y: { ticks: { color: '#94a3b8', font: { size: 10 } }, grid: { color: '#334155' }, beginAtZero: true },
            },
        },
    });
}

async function renderAtAGlance() {
    const statusEl = document.getElementById('atAGlanceStatus');
    const table = document.getElementById('atAGlanceTable');
    const tbody = document.getElementById('atAGlanceBody');
    if (!statusEl || !table || !tbody) return;

    const eventKey   = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    const tbaLink    = document.getElementById('dashboardTBALink');
    const statLink   = document.getElementById('dashboardStatboticsLink');
    const linksRow   = document.getElementById('dashboardEventLinks');
    if (eventKey && tbaLink && statLink && linksRow) {
        tbaLink.href  = `https://www.thebluealliance.com/event/${eventKey}`;
        statLink.href = `https://www.statbotics.io/event/${eventKey}`;
        linksRow.style.display = 'flex';
    } else if (linksRow) {
        linksRow.style.display = 'none';
    }

    const [allTeams, allTBATeams, allMatches] = await Promise.all([
        db.teams.toArray(), db.tbaTeams.toArray(), db.matches.toArray()
    ]);

    if (!allTeams.length) {
        statusEl.textContent = 'No team data — sync team list/history or Statbotics Live first.';
        table.style.display = 'none';
        if (tbody) tbody.innerHTML = '';
        return;
    }

    // ── Effective OPR (mirrors displayTBATeams) ──────────────────────────────
    const globalIgnored = new Set(allMatches.filter(m => m.globallyIgnored).map(m => m.key));
    const tbaTeamMap = Object.fromEntries(allTBATeams.map(t => [t.teamNumber, t]));

    let globalOPRMap = null;
    if (globalIgnored.size > 0) {
        const teamNums = allTBATeams.map(t => t.teamNumber);
        const activePlayed = allMatches.filter(m =>
            (m.redScore ?? -1) >= 0 && (m.blueScore ?? -1) >= 0 && !globalIgnored.has(m.key)
        );
        const recomputed = computeLocalOPR(activePlayed, teamNums);
        if (recomputed) globalOPRMap = Object.fromEntries(teamNums.map((n, i) => [n, recomputed[i]]));
    }

    const effOPR = tba => {
        if (!tba) return null;
        const keys = getTeamIgnoredKeys(tba);
        if (keys.length > 0 && tba.adjustedOPR != null && keys.some(k => !globalIgnored.has(k)))
            return tba.adjustedOPR;
        if (globalOPRMap) return globalOPRMap[tba.teamNumber] ?? tba.opr ?? null;
        return tba.opr ?? null;
    };

    // ── Ranking points from match history ────────────────────────────────────
    const rpMap = {};
    const playedMatches = allMatches.filter(m => (m.redScore ?? -1) >= 0 && (!m.compLevel || m.compLevel === 'qm'));
    let hasBreakdown = false;

    for (const m of playedMatches) {
        const redWon = m.redScore > m.blueScore;
        const blueWon = m.blueScore > m.redScore;
        const tie = m.redScore === m.blueScore;

        const redRP = allianceRP(m, 'red');
        const blueRP = allianceRP(m, 'blue');
        if (m.redBreakdown != null) hasBreakdown = true;

        for (const team of (m.red || [])) {
            if (!rpMap[team]) rpMap[team] = { rp: 0, played: 0, wins: 0, ties: 0, losses: 0, totalScore: 0 };
            rpMap[team].rp += redRP; rpMap[team].played++; rpMap[team].totalScore += m.redScore;
            if (redWon) rpMap[team].wins++; else if (tie) rpMap[team].ties++; else rpMap[team].losses++;
        }
        for (const team of (m.blue || [])) {
            if (!rpMap[team]) rpMap[team] = { rp: 0, played: 0, wins: 0, ties: 0, losses: 0, totalScore: 0 };
            rpMap[team].rp += blueRP; rpMap[team].played++; rpMap[team].totalScore += m.blueScore;
            if (blueWon) rpMap[team].wins++; else if (tie) rpMap[team].ties++; else rpMap[team].losses++;
        }
    }

    // ── Scouting EPA ─────────────────────────────────────────────────────────
    const scoutEPAMap = {};
    if (eventKey) {
        const rawStr = localStorage.getItem(`scoutingData_${eventKey}`);
        if (rawStr) {
            const fusedCache = (() => { try { return JSON.parse(localStorage.getItem(`scoutingFusedStats_${eventKey}`)); } catch { return null; } })();
            const processed = processScoutingData(eventKey, JSON.parse(rawStr), getScoutingColumnOverrides(eventKey));
            if (processed?.config?.computeEPABreakdown) {
                const { config, byTeam } = processed;
                for (const [tn, rawRows] of Object.entries(byTeam)) {
                    const tbaEntry = tbaTeamMap[parseInt(tn)];
                    const scoutIgnoreKeys = tbaEntry?.scoutingIgnoreActive ? getTeamIgnoredKeys(tbaEntry) : [];
                    let { rows: deduped } = deduplicateTeamRows(rawRows);
                    let ignoredMatchNums = new Set();
                    if (scoutIgnoreKeys.length > 0) {
                        ignoredMatchNums = new Set(allMatches.filter(m => scoutIgnoreKeys.includes(m.key)).map(m => m.matchNumber));
                        deduped = deduped.filter(r => !ignoredMatchNums.has(r.matchNumber));
                    }
                    const rawStats = config.aggregateTeam(deduped);
                    const fusedResult = fusedCache?.teams?.[tn];
                    const effectiveFused = (fusedResult?.available && ignoredMatchNums.size > 0)
                        ? refilteredFusedStats(fusedResult, ignoredMatchNums) : fusedResult;
                    const isFused = !!(effectiveFused?.available && config.computeFusedEPABreakdown);
                    const breakdown = isFused
                        ? config.computeFusedEPABreakdown(effectiveFused.stats)
                        : config.computeEPABreakdown(rawStats);
                    scoutEPAMap[tn] = { total: breakdown.total, isFused, isAdj: ignoredMatchNums.size > 0 };
                }
            }
        }
    }

    // ── Build rows ────────────────────────────────────────────────────────────
    const rows = allTeams.map(team => {
        const tn = parseInt(team.teamNumber);
        const tba = tbaTeamMap[tn];
        const rp = rpMap[String(tn)] || { rp: 0, played: 0, wins: 0, ties: 0, losses: 0 };
        const opr = effOPR(tba);
        const analysis = team.analysis || {};
        const hasCeil = analysis.ceiling != null && analysis.ceiling !== '—';
        const epaVal = hasCeil ? parseFloat(analysis.ceiling) : (team.currentEPA || 0);
        const hasLOO = getTeamIgnoredKeys(tba).some(k => !globalIgnored.has(k)) && tba?.adjustedOPR != null;
        const hasAdj = !hasLOO && globalOPRMap != null;
        const scoutData = scoutEPAMap[tn];
        return { team, tba, rp, opr, epaVal, hasCeil, hasLOO, hasAdj,
                 scoutEPA: scoutData?.total ?? null, scoutFused: scoutData?.isFused ?? false, scoutAdj: scoutData?.isAdj ?? false };
    });

    const hasOPR = allTBATeams.length > 0;
    const hasRP = playedMatches.length > 0;

    // ── Composite score + tier (must run before sort) ────────────────────────
    // Composite = average of EPA and OPR percentile ranks (0 = best, 1 = worst).
    // Tier cutoffs: top 8 → S, next 12 → A, next 12 → B, rest → C.
    {
        const pctRank = (arr, val) => {
            const sorted = [...arr].sort((a, b) => b - a);
            const idx = sorted.findIndex(v => v <= val + 0.001);
            return idx < 0 ? 1 : idx / (sorted.length || 1);
        };
        const epaVals = rows.map(r => r.epaVal);
        const oprVals = rows.map(r => r.opr ?? 0);
        const scoutEPAVals = rows.map(r => r.scoutEPA ?? 0);
        const hasAnyOPR = rows.some(r => r.opr != null);
        const hasAnyScout = rows.some(r => r.scoutEPA != null);
        const composite = r => {
            const sources = [pctRank(epaVals, r.epaVal)];
            if (hasAnyOPR)   sources.push(pctRank(oprVals, r.opr ?? 0));
            if (hasAnyScout) sources.push(pctRank(scoutEPAVals, r.scoutEPA ?? 0));
            return sources.reduce((a, b) => a + b, 0) / sources.length;
        };
        rows.forEach(r => { r.composite = composite(r); });
        const tierOrder = [...rows].sort((a, b) => a.composite - b.composite);
        const tierMap = new Map(tierOrder.map((r, i) => [
            r.team.teamNumber,
            i < 8 ? 'S' : i < 20 ? 'A' : i < 32 ? 'B' : 'C'
        ]));
        rows.forEach(r => { r.tier = tierMap.get(r.team.teamNumber); });
    }

    const avgScore = rp => rp.played ? rp.totalScore / rp.played : 0;

    // Sort — default rp desc
    rows.sort((a, b) => {
        let va, vb;
        switch (glanceSortColumn) {
            case 'epa': va = a.epaVal; vb = b.epaVal; break;
            case 'opr': va = a.opr ?? -999; vb = b.opr ?? -999; break;
            case 'scoutEPA': va = a.scoutEPA ?? -999; vb = b.scoutEPA ?? -999; break;
            case 'composite': va = -a.composite; vb = -b.composite; break;
            // Swap a/b so glanceSortOrder=1 means ascending (smallest team number first)
            case 'teamNumber': va = b.team.teamNumber; vb = a.team.teamNumber; break;
            default: va = a.rp.played > 0 ? a.rp.rp / a.rp.played : 0; vb = b.rp.played > 0 ? b.rp.rp / b.rp.played : 0; break;
        }
        return (vb - va) * glanceSortOrder || avgScore(b.rp) - avgScore(a.rp) || (b.epaVal - a.epaVal);
    });

    // Compute RP-based rank separately so it stays stable regardless of current sort
    const avgRP = rp => rp.played > 0 ? rp.rp / rp.played : 0;
    const rpRank = Object.fromEntries(
        [...rows].sort((a, b) => avgRP(b.rp) - avgRP(a.rp) || avgScore(b.rp) - avgScore(a.rp) || b.epaVal - a.epaVal)
            .map((r, i) => [r.team.teamNumber, i + 1])
    );
    const TIER = TIER_STYLE;

    table.style.display = 'table';
    tbody.innerHTML = rows.map(r => {
        const { team, rp, opr, epaVal, hasCeil, hasLOO, hasAdj, composite, scoutEPA, scoutFused, scoutAdj } = r;
        const rank = hasRP ? rpRank[team.teamNumber] : '—';
        const record = hasRP ? `${rp.wins}–${rp.losses}${rp.ties ? `–${rp.ties}` : ''}` : null;
        const rpStr = hasRP ? rp.rp : '—';
        const compStr = composite != null ? ((1 - composite) * 100).toFixed(1) : '—';
        const epaStr = epaVal.toFixed(1);
        const ceilBadge = hasCeil
            ? `<span style="color:#4ade80; font-size:0.65em; font-weight:600; margin-left:3px;">CEIL</span>` : '';
        const oprStr = opr != null ? opr.toFixed(1) : '—';
        const oprBadge = (hasLOO || hasAdj)
            ? `<span style="color:${hasLOO ? '#fbbf24' : '#f97316'}; font-size:0.65em; font-weight:600; margin-left:3px;">ADJ</span>`
            : '';
        const scoutStr = scoutEPA != null ? scoutEPA.toFixed(1) : '—';
        const fusedBadge = scoutFused
            ? `<span style="color:#818cf8; font-size:0.65em; font-weight:600; margin-left:3px;">F</span>` : '';
        const scoutAdjBadge = scoutAdj
            ? `<span style="color:#fbbf24; font-size:0.65em; font-weight:600; margin-left:3px;">ADJ</span>` : '';

        const tier = r.tier;
        const ts = TIER[tier];
        const td = (content, center = true) =>
            `<td style="padding:13px 10px; border-bottom:1px solid #1e293b;${center ? ' text-align:center;' : ''}">${content}</td>`;
        const rankCell = `<td style="padding:13px 10px; border-bottom:1px solid #1e293b; text-align:center; box-shadow:inset 3px 0 0 ${ts.color};">
            <div style="display:flex; flex-direction:column; align-items:center; gap:2px;">
                <span style="color:${ts.color}; font-size:0.75em; font-weight:800; letter-spacing:0.08em;">${tier}</span>
                <span style="color:#64748b; font-weight:700;">${rank}</span>
            </div>
        </td>`;

        const teamCell = `<td style="padding:13px 10px; border-bottom:1px solid #1e293b; white-space:nowrap;">
            <strong style="color:#f8fafc;">${team.teamNumber}</strong>${ownStar(team.teamNumber)}
        </td>
        <td style="padding:13px 10px; border-bottom:1px solid #1e293b;">
            <span style="color:#94a3b8; font-size:0.85em; font-weight:600;">${team.teamName || ''}</span>
        </td>`;

        return `<tr style="cursor:pointer; background:${ts.bg};" onclick="viewTeamDetail(${team.teamNumber})">
            ${rankCell}
            ${teamCell}
            ${td(`<span style="color:${ts.color};">${compStr}</span>`)}
            ${td(`${rpStr}${record ? `<div style="color:#94a3b8;font-size:0.75em;font-weight:600;margin-top:2px;white-space:nowrap;">${record}</div>` : ''}`)}
            ${td(`${epaStr}${ceilBadge}${localEpaBadge(team)}`)}
            ${td(hasOPR ? `${oprStr}${oprBadge}` : '—')}
            ${td(`${scoutStr}${fusedBadge}${scoutAdjBadge}`)}
        </tr>`;
    }).join('');

    renderDashboardChart(rows);

    statusEl.textContent = !hasRP
        ? 'Sync schedule to see records and ranking points.'
        : !hasBreakdown
            ? 'Ranking points show win/tie/loss only — run "Sync TBA Matches" to include bonus RPs.'
            : '';
}

// ─── TBA MATCH INFLUENCE TAB ────────────────────────────────────────────────

window.switchTBATab = function (tab) {
    currentTBATab = tab;
    document.getElementById('tba-tab-teams').style.display = tab === 'teams' ? 'block' : 'none';
    document.getElementById('tba-tab-matches').style.display = tab === 'matches' ? 'block' : 'none';
    document.querySelectorAll('#tbaTabs .detail-tab-btn').forEach((btn, i) => {
        btn.classList.toggle('active', ['teams', 'matches'][i] === tab);
    });
    if (tab === 'matches') renderMatchInfluenceTab();
};

function renderMatchInfluenceChart(sorted) {
    const ctx = document.getElementById('matchInfluenceChart');
    if (!ctx) return;
    destroyChart('matchInfluence');

    const influences = sorted.map(r => r.influence ?? 0);
    const total = influences.reduce((s, v) => s + v, 0);
    let cum = 0;
    const cdfData = influences.map(v => {
        cum += v;
        return total > 0 ? +((cum / total) * 100).toFixed(1) : 0;
    });

    replaceChart('matchInfluence', ctx, {
        data: {
            labels: sorted.map(r => `Q${r.m.matchNumber}`),
            datasets: [
                {
                    type: 'bar',
                    label: 'Influence (Σ|ΔOPR|)',
                    data: influences,
                    backgroundColor: sorted.map(r => r.isIgnored ? '#334155' : '#3b82f6'),
                    yAxisID: 'y',
                    order: 2
                },
                {
                    type: 'line',
                    label: 'Cumulative %',
                    data: cdfData,
                    borderColor: '#f59e0b',
                    backgroundColor: 'transparent',
                    pointRadius: 0,
                    borderWidth: 2,
                    yAxisID: 'y2',
                    order: 1
                }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            scales: {
                x: { grid: { display: false }, ticks: { color: '#94a3b8', font: { size: 10 }, maxRotation: 45 } },
                y: {
                    beginAtZero: true,
                    grid: { color: '#334155' },
                    ticks: { color: '#94a3b8' },
                    title: { display: true, text: 'Σ|ΔOPR|', color: '#94a3b8' }
                },
                y2: {
                    position: 'right',
                    beginAtZero: true,
                    max: 100,
                    grid: { display: false },
                    ticks: { color: '#f59e0b', callback: v => v + '%' },
                    title: { display: true, text: 'Cumulative %', color: '#f59e0b' }
                }
            },
            plugins: {
                legend: { position: 'top', labels: { color: '#f8fafc', usePointStyle: true } },
                tooltip: { mode: 'index', intersect: false }
            }
        }
    });
}

window.renderMatchInfluenceTab = async function () {
    const statusEl = document.getElementById('matchInfluenceStatus');
    const tableBody = document.getElementById('matchInfluenceBody');
    const tableWrapper = document.getElementById('matchInfluenceTable');
    const chartWrapper = document.getElementById('matchInfluenceChartContainer');
    if (!statusEl || !tableBody) return;

    statusEl.innerText = 'Computing match influences…';
    tableWrapper.style.display = 'none';
    chartWrapper.style.display = 'none';

    const results = await computeMatchInfluences();
    if (!results) {
        statusEl.innerText = 'Run "Sync TBA OPR" and "Sync Schedule" first.';
        return;
    }
    statusEl.innerText = '';

    // Sort by influence descending; globally-ignored shown interleaved by their re-inclusion influence.
    const sorted = [...results].sort((a, b) => (b.influence ?? 0) - (a.influence ?? 0));

    chartWrapper.style.display = 'block';
    tableWrapper.style.display = 'table';
    renderMatchInfluenceChart(sorted);

    tableBody.innerHTML = sorted.map(r => {
        const { m, influence, isIgnored } = r;
        const played = (m.redScore ?? -1) >= 0;
        const redWon = played && m.redScore > m.blueScore;
        const blueWon = played && m.blueScore > m.redScore;
        const resultCell = played
            ? `<span style="color:${redWon ? '#4ade80' : '#94a3b8'}; font-weight:${redWon ? 'bold' : 'normal'}">${m.redScore}</span>
               <span style="color:#475569"> – </span>
               <span style="color:${blueWon ? '#4ade80' : '#94a3b8'}; font-weight:${blueWon ? 'bold' : 'normal'}">${m.blueScore}</span>`
            : '<span style="color:#475569; font-style:italic;">Upcoming</span>';

        const redTeams = (m.red || []).map(t =>
            `<span onclick="event.stopPropagation();viewTeamDetail(${t})" style="color:#ef4444;cursor:pointer;">${t}</span>`
        ).join(' ');
        const blueTeams = (m.blue || []).map(t =>
            `<span onclick="event.stopPropagation();viewTeamDetail(${t})" style="color:#3b82f6;cursor:pointer;">${t}</span>`
        ).join(' ');

        const influenceDisplay = influence != null
            ? `${influence.toFixed(2)}${isIgnored ? '<span title="Re-inclusion influence" style="color:#64748b; font-size:0.8em;">*</span>' : ''}`
            : '—';

        const matchLabel = `Q${m.matchNumber}${isIgnored
            ? ' <span style="color:#f59e0b; font-size:0.7em; font-weight:600;">IGNORED</span>' : ''}`;

        const actionBtn = `<button onclick="event.stopPropagation();setGloballyIgnored('${m.key}',${!isIgnored})"
            style="padding:4px 14px; font-size:0.85em; background:${isIgnored ? '#92400e' : '#1e293b'}; border:1px solid ${isIgnored ? '#d97706' : '#475569'}; color:${isIgnored ? '#fde68a' : '#94a3b8'}; border-radius:4px; cursor:pointer;">
            ${isIgnored ? 'Restore' : 'Ignore'}
        </button>`;

        return `<tr onclick="viewMatchDetail('${m.key}')" style="cursor:pointer; opacity:${isIgnored ? '0.55' : '1'};">
            <td style="padding:12px 8px; font-weight:bold; color:#f8fafc;">${matchLabel}</td>
            <td style="padding:12px 8px;">${redTeams}</td>
            <td style="padding:12px 8px;">${blueTeams}</td>
            <td style="padding:12px 8px; white-space:nowrap;">${resultCell}</td>
            <td style="padding:12px 8px; font-weight:bold; color:#f8fafc;">${influenceDisplay}</td>
            <td style="padding:12px 8px;" onclick="event.stopPropagation();">${actionBtn}</td>
        </tr>`;
    }).join('');
};

window.setGloballyIgnored = async function (matchKey, ignored) {
    await db.matches.update(matchKey, { globallyIgnored: ignored || null });

    // When globally ignoring a match, remove it from any team's individual ignore list.
    if (ignored) {
        const affected = await db.tbaTeams.filter(t =>
            (Array.isArray(t.ignoredMatchKeys) && t.ignoredMatchKeys.includes(matchKey)) ||
            t.ignoredMatchKey === matchKey
        ).toArray();
        if (affected.length > 0) {
            await Promise.all(affected.map(t => {
                const keys = getTeamIgnoredKeys(t).filter(k => k !== matchKey);
                return db.tbaTeams.update(t.teamNumber, {
                    ignoredMatchKeys: keys.length > 0 ? keys : null,
                    ignoredMatchKey:  null,
                    adjustedOPR:      null,
                });
            }));
        }
    }

    if (isLocalEpaEnabled()) await computeLocalEPA(); // affects all teams in the match
    await displayTBATeams();
    if (currentTBATab === 'matches') await renderMatchInfluenceTab();
    if (state.activeTBAData) {
        state.activeTBAData = await db.tbaTeams.get(state.activeTBAData.teamNumber);
        await renderTBADetail(state.activeTBAData.teamNumber, state.activeTBAData);
        if (state.activeTeamData) await renderOverview(state.activeTeamData, state.activeTBAData);
    }
    // Refresh the performance chart if the matches tab is open
    if (state.lastDetailTab === 'matches' && state.activeTeamData) {
        await renderMatchesTab(state.activeTeamData.teamNumber, 'matches-tab-perf-chart');
    }
};


// At the top of main.js
window.currentView = 'scheduleView';
window.previousView = 'scheduleView';

// ── SCHEDULE SUB-TABS ────────────────────────────────────────────────────────


// ── BRACKET TAB ──────────────────────────────────────────────────────────────

// ── List mode ────────────────────────────────────────────────────────────────

// ── Visual bracket mode ───────────────────────────────────────────────────────

// ── Shared card renderer ──────────────────────────────────────────────────────

// ── WATCH LIST ENGINE ────────────────────────────────────────────────────────

// ── PRE-EVENT BASELINE SNAPSHOT ──────────────────────────────────────────────

function computePreEventSnapshot(eventKey, allMatches, teamsMap, tbaMap, allTeamNums, gameConfig, effectiveThresholds) {
    const matchPredictions = {};
    for (const m of allMatches) {
        matchPredictions[m.key] = wlSimulateMatch(
            m, tbaMap, teamsMap, allTeamNums,
            [], [],       // empty residuals → Gaussian prior only
            gameConfig, effectiveThresholds,
            [],           // no played matches
            {}            // empty fuel OPR → EPA fallback via fuelEPAKey
        );
    }
    const rankDistrib = wlSimulateStandings({}, allMatches, matchPredictions, effectiveThresholds);
    const snapshot = { computed: new Date().toISOString(), rankDistrib, matchPredictions };
    localStorage.setItem(`wlPreEventSnapshot_${eventKey}`, JSON.stringify(snapshot));
    return snapshot;
}

window.resetPreEventSnapshot = function(eventKey) {
    if (!state.wlDetailCache) return;
    const { allMatches, teamsMap, tbaMap, allTeamNums, gameConfig, effectiveThresholds } = state.wlDetailCache;
    localStorage.removeItem(`wlPreEventSnapshot_${eventKey}`);
    state.wlPreEventCache = computePreEventSnapshot(eventKey, allMatches, teamsMap, tbaMap, allTeamNums, gameConfig, effectiveThresholds);
    _setSnapshotStale(false);
    state.wlMatchesRenderedFor = null;
    renderWatchList();
};

function _setSnapshotStale(stale) {
    state._snapshotStale = stale;
    const btn = document.getElementById('wl-recompute-btn');
    if (!btn) return;
    if (stale) {
        btn.style.background = 'rgba(120,53,15,0.35)';
        btn.style.color = '#fbbf24';
        btn.style.borderColor = '#92400e';
    } else {
        btn.style.background = 'rgba(20,83,45,0.35)';
        btn.style.color = '#4ade80';
        btn.style.borderColor = '#166534';
    }
}

// ── WATCH LIST CONTROLS (also rendered in Dev tab) ───────────────────────────

function buildWLControlsHTML(eventKey, effectiveThresholds, totalMatchCount) {
    const cutoffN = state.watchListCutoff;

    const thresholdCtrls = effectiveThresholds.filter(r => r.threshold != null).map(rpt => `
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <span style="color:#94a3b8;font-size:0.85em;white-space:nowrap;">${rpt.label} threshold</span>
            <input type="number" min="0" step="1" value="${rpt.threshold}"
                style="width:64px;padding:3px 6px;background:#0f172a;border:1px solid #334155;color:#f8fafc;border-radius:4px;font-size:0.9em;"
                onchange="saveWatchRPThreshold('${rpt.rpField}',this.value,'${eventKey}')">
            <span style="color:#64748b;font-size:0.85em;">fuel</span>
        </div>`).join('');

    const resetBtn = effectiveThresholds.some(r => r.threshold != null)
        ? `<button onclick="resetWatchRPThresholds('${eventKey}')" style="background:transparent;color:#64748b;border:1px solid #334155;border-radius:4px;padding:3px 10px;font-size:0.82em;cursor:pointer;">Reset thresholds</button>`
        : '';

    const cutoffCtrl = `
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <span style="color:#94a3b8;font-size:0.85em;white-space:nowrap;">Simulate from after Q</span>
            <input type="number" min="1" max="${totalMatchCount}" value="${cutoffN ?? ''}" placeholder="all"
                style="width:56px;padding:3px 6px;background:#0f172a;border:1px solid #334155;color:#f8fafc;border-radius:4px;font-size:0.9em;"
                onchange="setWatchListCutoff(this.value||null)">
            <span style="color:#64748b;font-size:0.85em;">/ ${totalMatchCount}</span>
            ${cutoffN != null ? `<button onclick="setWatchListCutoff(null)" style="background:transparent;color:#64748b;border:1px solid #334155;border-radius:4px;padding:3px 8px;font-size:0.82em;cursor:pointer;">Live</button>` : ''}
        </div>`;

    return `<div style="display:flex;flex-direction:column;gap:10px;padding:10px 0;">
        ${thresholdCtrls}
        ${resetBtn}
        ${cutoffCtrl}
    </div>`;
}

// ── WATCH LIST RENDERER ──────────────────────────────────────────────────────

function showWatchListStale() {
    const updateBtn = document.getElementById('wl-update-btn');
    if (updateBtn) {
        // Watch list already rendered — just surface the Update button in the banner.
        updateBtn.style.display = '';
        return;
    }
    // No rendered content yet — show a compute placeholder.
    const container = document.getElementById('schedule-sub-watchlist');
    if (!container) return;
    container.innerHTML = `
        <div style="display:flex;flex-direction:column;align-items:center;justify-content:center;padding:48px 20px;gap:14px;">
            <button onclick="renderWatchList()"
                style="background:#1d4ed8;color:#f8fafc;border:none;border-radius:8px;padding:10px 28px;font-size:1em;font-weight:600;cursor:pointer;letter-spacing:0.02em;">
                Compute Watch List
            </button>
        </div>`;
}

window.renderWatchList = async function renderWatchList() {
    state.watchListDirty = false;
    const container = document.getElementById('schedule-sub-watchlist');
    if (!container) return;
    container.innerHTML = `<p style="color:#64748b;padding:20px 0;">Computing Watch List…</p>`;

    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    if (eventKey) {
        const saved = parseFloat(localStorage.getItem(`wlCalibrationBeta_${eventKey}`));
        state.wlCalibrationBeta = isNaN(saved) ? 1.0 : saved;
    }
    if (!eventKey) {
        container.innerHTML = `<p style="color:#64748b;padding:20px 0;">Enter an event key first.</p>`;
        return;
    }

    const gameConfig = getGameConfig(eventKey);
    const effectiveThresholds = getEffectiveThresholds(gameConfig, eventKey);

    const [allMatches, allTBATeams, allTeams] = await Promise.all([
        db.matches.where('eventKey').equals(eventKey).toArray(),
        db.tbaTeams.toArray(),
        db.teams.toArray(),
    ]);

    if (!allMatches.length) {
        const effectiveThresholdsNoSched = getEffectiveThresholds(gameConfig, eventKey);
        const controlsNoSched = effectiveThresholdsNoSched.some(r => r.threshold != null)
            ? buildWLControlsHTML(eventKey, effectiveThresholdsNoSched, 0)
            : '';
        container.innerHTML = controlsNoSched +
            `<p style="color:#64748b;padding:20px 0;">No schedule loaded — sync TBA matches first.</p>`;
        return;
    }

    const tbaMap   = Object.fromEntries(allTBATeams.map(t => [t.teamNumber, t]));
    const teamsMap = Object.fromEntries(allTeams.map(t => [t.teamNumber, t]));
    const allTeamNums = [...new Set(
        allMatches.flatMap(m => [...(m.red ?? []), ...(m.blue ?? [])]).map(tn => parseInt(tn)).filter(n => !isNaN(n))
    )];
    const cutoffN  = state.watchListCutoff;
    const totalMatchCount = allMatches.length;

    // Load or silently compute pre-event baseline (run once per event key)
    const snapshotKey = `wlPreEventSnapshot_${eventKey}`;
    const storedSnap = localStorage.getItem(snapshotKey);
    state.wlPreEventCache = storedSnap ? JSON.parse(storedSnap) : null;
    if (!state.wlPreEventCache) {
        state.wlPreEventCache = computePreEventSnapshot(eventKey, allMatches, teamsMap, tbaMap, allTeamNums, gameConfig, effectiveThresholds);
    }

    const playedMatches = allMatches.filter(m =>
        (m.redScore ?? -1) >= 0 && (cutoffN == null || m.matchNumber <= cutoffN)
    );
    const unplayed = allMatches.filter(m =>
        (m.redScore ?? -1) < 0 || (cutoffN != null && m.matchNumber > cutoffN)
    );

    const lastPlayedNum = playedMatches.length > 0
        ? Math.max(...playedMatches.map(m => m.matchNumber)) : null;
    state.wlComputedAsOf = cutoffN != null ? `Q${cutoffN}` : lastPlayedNum != null ? `Q${lastPlayedNum}` : null;

    const focusedTN  = String(window.currentFocusedTeam || OWN_TEAM);
    const { relResiduals, diffResiduals } = wlCollectResiduals(playedMatches, tbaMap, teamsMap);

    // Pre-build fuel OPR for each unique score component used in threshold RPs.
    // Falls back to Statbotics EPA (fuelEPAKey) when OPR is underdetermined.
    const fuelOPRCache = {};
    for (const rpt of effectiveThresholds) {
        if (rpt.threshold != null && rpt.scoreComponent && !(rpt.scoreComponent in fuelOPRCache)) {
            fuelOPRCache[rpt.scoreComponent] = wlComputeFuelOPR(playedMatches, allTeamNums, rpt.scoreComponent, gameConfig);
        }
    }

    // Predict all unplayed matches
    const matchPredictions = {};
    for (const m of unplayed) {
        matchPredictions[m.key] = wlSimulateMatch(m, tbaMap, teamsMap, allTeamNums, relResiduals, diffResiduals, gameConfig, effectiveThresholds, playedMatches, fuelOPRCache);
    }


    const baseRP      = wlComputeActualRP(playedMatches);
    const rankDistrib = wlSimulateStandings(baseRP, unplayed, matchPredictions, effectiveThresholds);

    state.wlDetailCache = { allMatches, matchPredictions, baseRP, playedMatches, effectiveThresholds, rankDistrib, teamsMap,
                      tbaMap, allTeamNums, relResiduals, diffResiduals, fuelOPRCache, gameConfig };

    const focDist = rankDistrib[focusedTN] ?? { mean: '?', p10: '?', p90: '?' };
    const focRP   = baseRP[focusedTN] ?? 0;
    const top12Set = new Set(
        Object.entries(rankDistrib).sort((a, b) => a[1].mean - b[1].mean).slice(0, 12).map(([tn]) => tn)
    );
    const focusedRank = typeof rankDistrib[focusedTN]?.mean === 'number' ? rankDistrib[focusedTN].mean : null;

    const yourMatches  = unplayed.filter(m =>  m.red?.includes(focusedTN) || m.blue?.includes(focusedTN));
    const otherMatches = unplayed.filter(m => !m.red?.includes(focusedTN) && !m.blue?.includes(focusedTN));

    // ── Controls (rendered into Dev tab, not Watch List banner) ──────────────
    const devCtrlEl = document.getElementById('dev-wl-controls-content');
    if (devCtrlEl) devCtrlEl.innerHTML = buildWLControlsHTML(eventKey, effectiveThresholds, totalMatchCount);

    const debugBanner = cutoffN != null
        ? `<div style="background:rgba(251,191,36,0.08);border:1px solid #b45309;border-radius:6px;padding:8px 14px;margin-bottom:12px;color:#fbbf24;font-size:0.85em;">
               ⚠ Debug mode — simulating from match ${cutoffN} (${playedMatches.length} played, ${unplayed.length} remaining)
           </div>` : '';

    // ── Standings table ───────────────────────────────────────────────────────

    const standingsRows = Object.entries(rankDistrib)
        .sort((a, b) => a[1].mean - b[1].mean)
        .slice(0, 12)
        .map(([tn, d], i) => {
            const isFoc  = tn === focusedTN;
            const stat   = teamsMap[parseInt(tn)];
            const epa    = stat?.currentEPA;
            const sd     = stat?.epa?.total_points?.sd;
            const epaStr = epa != null
                ? `<span style="color:#64748b;font-size:0.78em;font-weight:400;margin-left:5px;">${epa.toFixed(0)}${sd != null ? ` ±${sd.toFixed(0)}` : ''}</span>`
                : '';
            const preD = state.wlPreEventCache?.rankDistrib?.[tn];
            const prePart = preD ? `<span style="color:#475569;font-size:0.78em;"> · pre&nbsp;${preD.mean}</span>` : '';
            return `<tr onclick="viewTeamDetail(${tn},'matches')" style="cursor:pointer;${isFoc ? 'background:rgba(251,191,36,0.06);font-weight:600;' : ''}">
                <td style="padding:4px 8px;text-align:center;color:#64748b;">${i + 1}</td>
                <td style="padding:4px 8px;${isFoc ? 'color:#fbbf24;' : ''}">${tn}${ownStar(tn)}${epaStr}</td>
                <td style="padding:4px 8px;text-align:center;color:#94a3b8;">${baseRP[tn] ?? 0}</td>
                <td style="padding:4px 8px;text-align:center;">${d.mean}${prePart} <span style="color:#64748b;font-size:0.82em;font-weight:400;">(${d.meanRP.toFixed(1)} RP)</span></td>
                <td style="padding:4px 8px;text-align:center;color:#64748b;font-size:0.82em;">${d.p10}–${d.p90}</td>
            </tr>`;
        }).join('');

    // ── Match card builder ────────────────────────────────────────────────────

    const matchCard = (m, pred, impactLabel = '', rankInfo = null) => {
        if (!m || !pred) return '';
        const redFoc  = m.red?.includes(focusedTN);
        const blueFoc = m.blue?.includes(focusedTN);

        // Focused team's alliance always on the left; default red-left
        const leftIsBlue  = blueFoc && !redFoc;
        const leftTeams   = leftIsBlue ? (m.blue ?? []) : (m.red  ?? []);
        const rightTeams  = leftIsBlue ? (m.red  ?? []) : (m.blue ?? []);
        const leftLabel   = leftIsBlue ? 'BLU' : 'RED';
        const rightLabel  = leftIsBlue ? 'RED' : 'BLU';
        const leftColor   = leftIsBlue ? '#3b82f6' : '#ef4444';
        const rightColor  = leftIsBlue ? '#ef4444' : '#3b82f6';
        const leftBarClr  = leftIsBlue ? 'rgba(59,130,246,0.5)'  : 'rgba(239,68,68,0.5)';
        const rightBarClr = leftIsBlue ? 'rgba(239,68,68,0.5)'   : 'rgba(59,130,246,0.5)';
        const leftPctNum  = leftIsBlue ? pred.blueProb  : pred.redProb;
        const rightPctNum = leftIsBlue ? pred.redProb   : pred.blueProb;
        const leftPred    = leftIsBlue ? pred.bluePredicted : pred.redPredicted;
        const rightPred   = leftIsBlue ? pred.redPredicted  : pred.bluePredicted;
        const leftRank    = rankInfo ? (leftIsBlue  ? rankInfo.rankIfBlueWins : rankInfo.rankIfRedWins)  : null;
        const rightRank   = rankInfo ? (leftIsBlue  ? rankInfo.rankIfRedWins  : rankInfo.rankIfBlueWins) : null;

        const leftPct  = Math.round(leftPctNum  * 100);
        const rightPct = Math.round(rightPctNum * 100);

        // Favorable = focused team's own alliance (always left), or whichever side gives a better rank
        let favorableLeft = null;
        if (redFoc || blueFoc) {
            favorableLeft = true;
        } else if (leftRank !== null && rightRank !== null && leftRank !== rightRank) {
            favorableLeft = leftRank < rightRank;  // lower rank number = better
        }

        const teamSpan = (tn) => {
            const isFoc = String(tn) === focusedTN;
            let skull = '';
            if (!isFoc && focusedRank !== null && top12Set.has(String(tn))) {
                const tnRank = rankDistrib[String(tn)]?.mean;
                if (typeof tnRank === 'number') {
                    const color = tnRank < focusedRank ? '#ef4444' : '#fbbf24';
                    const title = tnRank < focusedRank
                        ? `Projected ahead of ${focusedTN} (~rank ${tnRank.toFixed(1)})`
                        : `Projected behind ${focusedTN} (~rank ${tnRank.toFixed(1)})`;
                    skull = `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="${color}" fill-rule="evenodd" style="vertical-align:middle;margin-left:2px;flex-shrink:0;" title="${title.replace(/"/g,'&quot;')}"><path d="M12,2A9,9 0 0,1 21,11C21,14.03 19.5,16.82 17,18.5V21A1,1 0 0,1 16,22H8A1,1 0 0,1 7,21V18.5C4.5,16.82 3,14.03 3,11A9,9 0 0,1 12,2M9,9A2,2 0 0,0 7,11A2,2 0 0,0 9,13A2,2 0 0,0 11,11A2,2 0 0,0 9,9M15,9A2,2 0 0,0 13,11A2,2 0 0,0 15,13A2,2 0 0,0 17,11A2,2 0 0,0 15,9M12,17A1,1 0 0,0 11,18A1,1 0 0,0 12,19A1,1 0 0,0 13,18A1,1 0 0,0 12,17Z"/></svg>`;
                }
            }
            return `<span onclick="event.stopPropagation();highlightTeam('${tn}')" style="cursor:pointer;${isFoc?'color:#fbbf24;font-weight:700;':''}">${tn}${ownStar(tn)}${skull}</span>`;
        };

        const rankRow = `
            <div style="display:flex;justify-content:space-between;font-size:0.78em;color:#64748b;margin-top:3px;">
                <span>${leftRank != null ? `rank if won: ${leftRank.toFixed(1)}` : '…'}</span>
                <span>${rightRank != null ? `rank if won: ${rightRank.toFixed(1)}` : '…'}</span>
            </div>`;

        const rpRow = effectiveThresholds.length ? `
            <div style="display:flex;gap:12px;flex-wrap:wrap;margin-top:7px;font-size:0.78em;color:#94a3b8;">
                ${effectiveThresholds.map(rpt => {
                    const prob = redFoc ? (pred.rpProbs.red[rpt.rpField] ?? 0)
                               : blueFoc ? (pred.rpProbs.blue[rpt.rpField] ?? 0)
                               : Math.max(pred.rpProbs.red[rpt.rpField] ?? 0, pred.rpProbs.blue[rpt.rpField] ?? 0);
                    const pct = Math.round(prob * 100);
                    const fill = `linear-gradient(to right,#22c55e ${pct}%,#1e293b ${pct}%)`;
                    return `<span>${rpt.label} <span style="display:inline-block;width:44px;height:6px;border-radius:3px;background:${fill};vertical-align:middle;margin:0 3px;"></span>${pct}%</span>`;
                }).join('')}
            </div>` : '';

        return `<div id="wmc-${m.key}" onclick="viewMatchDetail('${m.key}')" style="cursor:pointer;background:#0f172a;border:1px solid #1e293b;border-radius:8px;padding:12px 14px;margin-bottom:10px;">
            <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:8px;">
                <strong style="color:#3b82f6;cursor:pointer;" onclick="event.stopPropagation();viewMatchPrep('${m.key}')">Q${m.matchNumber}</strong>
                ${impactLabel ? `<span style="color:#64748b;font-size:0.78em;">rank impact ±${impactLabel}</span>` : ''}
            </div>
            <div style="display:flex;justify-content:space-between;align-items:flex-end;margin-bottom:6px;gap:8px;">
                <div>
                    <div style="color:${leftColor};font-size:0.72em;font-weight:700;letter-spacing:0.05em;margin-bottom:2px;">${leftLabel}</div>
                    <div style="font-size:0.88em;">${leftTeams.map(teamSpan).join(' · ')}</div>
                </div>
                <div style="text-align:right;">
                    <div style="color:${rightColor};font-size:0.72em;font-weight:700;letter-spacing:0.05em;margin-bottom:2px;">${rightLabel}</div>
                    <div style="font-size:0.88em;">${rightTeams.map(teamSpan).join(' · ')}</div>
                </div>
            </div>
            <div style="display:flex;height:18px;border-radius:4px;overflow:hidden;">
                <div style="flex:${Math.max(leftPct,1)};background:${leftBarClr};display:flex;align-items:center;padding:0 6px;font-size:0.75em;font-weight:700;${favorableLeft===true?'box-shadow:inset 0 0 0 2px rgba(255,255,255,0.55);':''}">
                    <span style="color:${leftIsBlue?'#93c5fd':'#fca5a5'};">${leftPct}%</span>
                </div>
                <div style="flex:${Math.max(rightPct,1)};background:${rightBarClr};display:flex;align-items:center;justify-content:flex-end;padding:0 6px;font-size:0.75em;font-weight:700;${favorableLeft===false?'box-shadow:inset 0 0 0 2px rgba(255,255,255,0.55);':''}">
                    <span style="color:${leftIsBlue?'#fca5a5':'#93c5fd'};">${rightPct}%</span>
                </div>
            </div>
            <div style="display:flex;justify-content:space-between;font-size:0.82em;color:#475569;margin-top:5px;">
                <span>${leftPred.toFixed(0)} pts</span>
                <span>${rightPred.toFixed(0)} pts</span>
            </div>
            ${rankRow}
            ${rpRow}
        </div>`;
    };

    // ── Initial render ────────────────────────────────────────────────────────

    const snapDate = state.wlPreEventCache
        ? new Date(state.wlPreEventCache.computed).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
        : '—';
    const hasOPR = Object.values(tbaMap).some(t => t.opr != null);
    const oprNote = hasOPR ? ' · <span style="color:#475569;font-size:0.78em;" title="OPR is now available — baseline was computed without it">+OPR</span>' : '';
    const recomputeStyle = state._snapshotStale
        ? 'background:rgba(120,53,15,0.35);color:#fbbf24;border:1px solid #92400e;'
        : state.wlPreEventCache
            ? 'background:rgba(20,83,45,0.35);color:#4ade80;border:1px solid #166534;'
            : 'background:transparent;color:#64748b;border:1px solid #334155;';
    const recomputeRow = `
        <div style="display:flex;justify-content:flex-end;align-items:center;gap:8px;margin-bottom:10px;">
            <span style="color:#475569;font-size:0.78em;">Snapshot: ${snapDate}${oprNote}</span>
            <button id="wl-recompute-btn" onclick="resetPreEventSnapshot('${eventKey}')"
                style="${recomputeStyle}border-radius:4px;padding:3px 10px;font-size:0.82em;cursor:pointer;"
                title="Recompute pre-event baseline using current EPA/OPR values">Recompute Predictions</button>
        </div>`;

    container.innerHTML = `
        ${recomputeRow}
        ${debugBanner}
        <div id="wl-main-banner" style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;padding:10px 14px;background:#0f172a;border:1px solid #1e293b;border-radius:8px;margin-bottom:14px;">
            <span style="color:#f8fafc;font-weight:600;">Watching: ${focusedTN}</span>
            <span style="color:#334155;">|</span>
            <span style="color:#94a3b8;font-size:0.88em;">${focRP} RP · Proj rank ${focDist.p10}–${focDist.p90} (avg ${focDist.mean})${state.wlComputedAsOf ? ` · as of ${state.wlComputedAsOf}` : ''}</span>
            <button id="wl-update-btn" onclick="renderWatchList()" style="display:none;margin-left:auto;background:#1d4ed8;color:#f8fafc;border:none;border-radius:6px;padding:4px 14px;font-size:0.82em;font-weight:600;cursor:pointer;">Update</button>
        </div>

        <div id="wl-progress-wrap" style="margin-bottom:14px;">
            <div style="display:flex;justify-content:space-between;font-size:0.75em;color:#64748b;margin-bottom:4px;">
                <span>Computing impact analysis…</span>
                <span id="wl-progress-pct">0%</span>
            </div>
            <div style="height:4px;background:#1e293b;border-radius:2px;">
                <div id="wl-progress-bar" style="height:100%;width:0%;background:#3b82f6;border-radius:2px;transition:width 0.15s;"></div>
            </div>
        </div>

        <div style="margin-bottom:20px;">
            <div onclick="window.toggleWLSection('standings')" style="cursor:pointer;display:flex;align-items:center;justify-content:space-between;color:#94a3b8;font-size:0.75em;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;margin-bottom:8px;user-select:none;">
                <span>Projected Standings (top 12)</span>
                <span id="wl-standings-arrow" style="font-size:0.9em;">${state.wlStandingsCollapsed ? '▶' : '▼'}</span>
            </div>
            <div id="wl-standings-body" style="${state.wlStandingsCollapsed ? 'display:none' : ''}">
                <div style="overflow-x:auto;">
                    <table style="width:100%;border-collapse:collapse;font-size:0.85em;">
                        <thead><tr style="color:#64748b;font-size:0.78em;text-transform:uppercase;letter-spacing:0.04em;">
                            <th style="padding:4px 8px;text-align:center;">#</th>
                            <th style="padding:4px 8px;">Team · EPA ±SD</th>
                            <th style="padding:4px 8px;text-align:center;">RP Now</th>
                            <th style="padding:4px 8px;text-align:center;">Proj. Rank · Total RP</th>
                            <th style="padding:4px 8px;text-align:center;">Range</th>
                        </tr></thead>
                        <tbody>${standingsRows}</tbody>
                    </table>
                </div>
            </div>
        </div>

        <div onclick="window.toggleWLSection('your')" style="cursor:pointer;display:flex;align-items:center;justify-content:space-between;color:#94a3b8;font-size:0.75em;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;margin-bottom:8px;user-select:none;">
            <span>Your Remaining Matches (${yourMatches.length})</span>
            <span id="wl-your-arrow" style="font-size:0.9em;">${state.wlYourCollapsed ? '▶' : '▼'}</span>
        </div>
        <div id="wl-your-matches" style="${state.wlYourCollapsed ? 'display:none' : ''}">
            ${yourMatches.length
                ? yourMatches.map(m => matchCard(m, matchPredictions[m.key], '…')).join('')
                : `<p style="color:#475569;font-size:0.85em;margin-bottom:16px;">No remaining matches for team ${focusedTN}.</p>`}
        </div>

        <div id="wl-other-header" onclick="window.toggleWLSection('other')" style="cursor:pointer;display:flex;align-items:center;justify-content:space-between;color:#94a3b8;font-size:0.75em;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;margin:16px 0 8px;user-select:none;">
            <span id="wl-other-header-text">Matches to Watch — computing impact…</span>
            <span id="wl-other-arrow" style="font-size:0.9em;">${state.wlOtherCollapsed ? '▶' : '▼'}</span>
        </div>
        <div id="wl-other-matches" style="${state.wlOtherCollapsed ? 'display:none' : ''}">
            ${otherMatches.map(m => matchCard(m, matchPredictions[m.key], '')).join('')}
        </div>`;

    // ── Async impact analysis ─────────────────────────────────────────────────
    // Process one match per idle frame (your + other combined), then re-render both sections.

    const allWLMatches = [
        ...yourMatches.map(m => ({ match: m, isYours: true })),
        ...otherMatches.map(m => ({ match: m, isYours: false })),
    ];
    const impactResults = [];
    const _focusedTN   = focusedTN;
    const _baselineMean = +focDist.mean;
    const _unplayed    = unplayed;
    const _matchPred   = matchPredictions;
    const _baseRP      = baseRP;
    const _thresholds  = effectiveThresholds;
    const _matchCard   = matchCard;
    const _yourLen     = yourMatches.length;
    let _idx = 0;

    const sched = typeof requestIdleCallback !== 'undefined'
        ? (fn) => requestIdleCallback(fn, { timeout: 200 })
        : (fn) => setTimeout(fn, 0);

    const _total = allWLMatches.length;

    const updateProgress = (done) => {
        const pct = _total > 0 ? Math.round((done / _total) * 100) : 100;
        const bar  = document.getElementById('wl-progress-bar');
        const pctEl = document.getElementById('wl-progress-pct');
        if (bar)   bar.style.width = pct + '%';
        if (pctEl) pctEl.textContent = pct + '%';
    };

    const processNext = () => {
        if (_idx >= _total) {
            // Hide progress bar
            const wrap = document.getElementById('wl-progress-wrap');
            if (wrap) wrap.style.display = 'none';

            // Re-render "Your Matches" in match-number order with impact labels
            if (_yourLen > 0) {
                const yourResults = impactResults
                    .filter(r => r.isYours)
                    .sort((a, b) => a.match.matchNumber - b.match.matchNumber);
                const yourSection = document.getElementById('wl-your-matches');
                if (yourSection) yourSection.innerHTML =
                    yourResults.map(r => _matchCard(r.match, _matchPred[r.match.key], r.impact.toFixed(1) + ' pos', { rankIfRedWins: r.rankIfRedWins, rankIfBlueWins: r.rankIfBlueWins })).join('');
            }

            // Re-render "Matches to Watch" sorted by impact × uncertainty
            const significant = impactResults
                .filter(r => !r.isYours && r.impact >= 0.05)
                .sort((a, b) => b.score - a.score)
                .slice(0, 10);
            const headerText = document.getElementById('wl-other-header-text');
            const section    = document.getElementById('wl-other-matches');
            if (headerText) headerText.textContent = `Matches to Watch (${significant.length}) — by impact × uncertainty`;
            if (section) section.innerHTML = significant.length
                ? significant.map(r => _matchCard(r.match, _matchPred[r.match.key], r.impact.toFixed(1) + ' pos', { rankIfRedWins: r.rankIfRedWins, rankIfBlueWins: r.rankIfBlueWins })).join('')
                : `<p style="color:#475569;font-size:0.85em;">No matches found that significantly affect ${_focusedTN}'s ranking.</p>`;
            return;
        }
        const { match: m, isYours } = allWLMatches[_idx++];
        const pred = _matchPred[m.key];
        const uncertainty = 1 - Math.abs((pred?.redProb ?? 0.5) - (pred?.blueProb ?? 0.5));
        const scaledN = Math.max(25, Math.round(500 * uncertainty));
        const { impact, rankIfRedWins, rankIfBlueWins } = wlComputeImpact(_focusedTN, _baselineMean, m.key, _unplayed, _matchPred, _baseRP, _thresholds, scaledN);
        impactResults.push({ match: m, isYours, impact, score: impact * uncertainty, rankIfRedWins, rankIfBlueWins });
        updateProgress(_idx);
        sched(processNext);
    };
    sched(processNext);
}

window.saveWatchRPThreshold = function (rpField, value, eventKey) {
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(`rpThresholds_${eventKey}`) || '{}'); } catch {}
    saved[rpField] = Number(value);
    localStorage.setItem(`rpThresholds_${eventKey}`, JSON.stringify(saved));
    renderWatchList();
};

window.resetWatchRPThresholds = function (eventKey) {
    localStorage.removeItem(`rpThresholds_${eventKey}`);
    renderWatchList();
};

window.setWatchListCutoff = function (val) {
    state.watchListCutoff = val == null ? null : parseInt(val);
    renderWatchList();
};

// Apply a linear calibration factor derived from backtesting.
// p_cal = 0.5 + beta*(p − 0.5). Resets to 1.0 (no-op) on page reload.
window.applyWLCalibration = function (beta) {
    state.wlCalibrationBeta = parseFloat(beta) || 1.0;
    const evk = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    if (evk) localStorage.setItem(`wlCalibrationBeta_${evk}`, String(state.wlCalibrationBeta));
    state.watchListDirty = true;
    if (document.getElementById('schedule-sub-watchlist')?.style.display !== 'none') {
        renderWatchList();
    }
    // Re-run backtest so the badge updates immediately to show the new current β
    runBacktest();
};

// --- Backtest event data fetcher ---

// Session-level cache so repeated runs don't re-fetch the same events.
const btEventCache = new Map();

// Fetch match results, OPR, and Statbotics EPA for any event key that isn't the current event.
// Returns { matches, tbaMap, teamsMap } in the same shape wlSimulateMatch expects.
async function btFetchEventData(eventKey) {
    if (btEventCache.has(eventKey)) return btEventCache.get(eventKey);

    const [matchResp, oprResp, sbResp] = await Promise.all([
        fetchTBA(`/event/${eventKey}/matches`),
        fetchTBA(`/event/${eventKey}/oprs`),
        fetchStatbotics(`/v3/team_events?event=${eventKey}`).then(r => r.json()),
    ]);

    const matches = (Array.isArray(matchResp) ? matchResp : [])
        .filter(m => m.comp_level === 'qm')
        .sort((a, b) => a.match_number - b.match_number)
        .map(m => ({
            key:           m.key,
            matchNumber:   m.match_number,
            red:           m.alliances.red.team_keys.map(k => k.replace('frc', '')),
            blue:          m.alliances.blue.team_keys.map(k => k.replace('frc', '')),
            redScore:      m.alliances.red.score,
            blueScore:     m.alliances.blue.score,
            redBreakdown:  m.score_breakdown?.red  ?? null,
            blueBreakdown: m.score_breakdown?.blue ?? null,
        }));

    const tbaMap = {};
    for (const [teamKey, opr] of Object.entries(oprResp?.oprs ?? {})) {
        const tn = parseInt(teamKey.replace('frc', ''));
        tbaMap[tn] = { teamNumber: tn, opr };
    }

    const sbList = Array.isArray(sbResp) ? sbResp : (sbResp?.data ?? sbResp?.results ?? []);
    const teamsMap = {};
    for (const t of sbList) {
        teamsMap[t.team] = {
            teamNumber: t.team,
            currentEPA: t.epa?.total_points?.mean ?? null,
            epa:        t.epa ?? null,
        };
    }

    const result = { matches, tbaMap, teamsMap };
    btEventCache.set(eventKey, result);
    return result;
}

// --- Statistical helpers for backtest calibration ---


// Backtest the win-probability model across one or more event keys.
// For each match i within an event, predicts using only matches 0..i-1 (forward simulation).
// The current event is read from IndexedDB; all others are fetched from TBA + Statbotics.
window.runBacktest = async function () {
    const resultsEl = document.getElementById('algo-backtest-results');
    if (!resultsEl) return;

    const currentEv = localStorage.getItem('selectedEvent') || '';
    const input     = document.getElementById('bt-event-keys');
    if (input && !input.value.trim()) input.value = currentEv;

    const eventKeys = (input?.value || currentEv)
        .split(/[\s,]+/)
        .map(k => k.trim().toLowerCase())
        .filter(Boolean);

    if (!eventKeys.length) {
        resultsEl.innerHTML = '<p style="color:#64748b;">Enter at least one event key.</p>';
        return;
    }

    // Pre-load current event data from IndexedDB once
    const [rawMatchesDB, tbaArrDB, teamsArrDB] = await Promise.all([
        db.matches.toArray(),
        db.tbaTeams.toArray(),
        db.teams.toArray(),
    ]);
    const dbTBAMap   = {};  tbaArrDB.forEach(t   => { dbTBAMap[t.teamNumber]   = t; });
    const dbTeamsMap = {};  teamsArrDB.forEach(t  => { dbTeamsMap[t.teamNumber] = t; });
    const dbPlayed   = rawMatchesDB
        .filter(m => (m.redScore ?? -1) >= 0)
        .sort((a, b) => a.matchNumber - b.matchNumber);

    const results = [];        // { eventKey, matchNum, p, won }
    const eventRows = [];      // { key, count, error } — one per event for the header table

    for (let ei = 0; ei < eventKeys.length; ei++) {
        const eventKey = eventKeys[ei];
        resultsEl.innerHTML = `<p style="color:#64748b;font-style:italic;">Fetching ${eventKey} (${ei + 1}/${eventKeys.length})…</p>`;

        let matches, tbaMap, teamsMap;
        try {
            if (eventKey === currentEv) {
                matches  = dbPlayed;
                tbaMap   = dbTBAMap;
                teamsMap = dbTeamsMap;
            } else {
                ({ matches, tbaMap, teamsMap } = await btFetchEventData(eventKey));
                matches = matches.filter(m => (m.redScore ?? -1) >= 0);
            }
        } catch (e) {
            eventRows.push({ key: eventKey, count: 0, error: `Fetch failed: ${e.message ?? e}` });
            continue;
        }

        const played = [...matches].sort((a, b) => a.matchNumber - b.matchNumber);
        if (played.length < 3) {
            eventRows.push({ key: eventKey, count: 0, error: 'Too few played matches' });
            continue;
        }

        const evGameConfig = getGameConfig(eventKey);
        let evCount = 0;

        for (let i = 0; i < played.length; i++) {
            const m = played[i];
            if (m.redScore === m.blueScore) continue;   // skip ties

            const history = played.slice(0, i);
            const { relResiduals, diffResiduals } = wlCollectResiduals(history, tbaMap, teamsMap);

            const pred = wlSimulateMatch(
                m, tbaMap, teamsMap, [],
                relResiduals, diffResiduals,
                evGameConfig, [],   // win probability only, no RP thresholds
                history, {},
                400
            );

            results.push({ eventKey, matchNum: m.matchNumber, p: pred.redProb, won: m.redScore > m.blueScore });
            evCount++;
            if (i % 8 === 0) await new Promise(r => setTimeout(r, 0));
        }

        eventRows.push({ key: eventKey, count: evCount, error: null });
    }

    if (!results.length) {
        resultsEl.innerHTML = '<p style="color:#64748b;">No non-tie matches found across the selected events.</p>';
        return;
    }

    // Fold to "favorite" perspective: favP ∈ [0.5, 1] always represents the predicted winner.
    // Doubles effective n per bucket vs the red/blue framing and eliminates the asymmetric tail.
    // Spiegelhalter Z and β_opt are provably invariant to this folding.
    const favResults = results.map(r => ({
        p:   Math.max(r.p, 1 - r.p),
        won: (r.p >= 0.5) === r.won,   // did the predicted favorite actually win?
    }));

    // 5-bin calibration (50–60% … 90–100%) — track predicted (sum of p_i) for proper H-L E_k
    const bins = Array.from({ length: 5 }, (_, i) => ({
        label: `${50 + i * 10}–${60 + i * 10}%`, midpoint: 55 + i * 10,
        actual: 0, predicted: 0, count: 0,
    }));
    for (const r of favResults) {
        const b = Math.min(4, Math.floor((r.p - 0.5) * 10));
        bins[b].actual    += r.won ? 1 : 0;
        bins[b].predicted += r.p;
        bins[b].count++;
    }

    // Summary stats (Brier score and accuracy are invariant to the favorite-folding)
    const brier    = favResults.reduce((s, r) => s + (r.p - (r.won ? 1 : 0)) ** 2, 0) / favResults.length;
    const accuracy = favResults.filter(r => r.won).length / favResults.length;

    // Statistical tests (Spiegelhalter Z is also invariant to folding — proved in comments above)
    const sp = btSpiegelhalter(favResults);
    const hl = btHosmerLemeshow(bins);

    // β_opt = Σ(y-0.5)(p-0.5) / Σ(p-0.5)² — also invariant to folding
    let betaNum = 0, betaDenom = 0;
    for (const { p, won } of favResults) {
        betaNum   += ((won ? 1 : 0) - 0.5) * (p - 0.5);
        betaDenom += (p - 0.5) ** 2;
    }
    const betaOpt = betaDenom > 0 ? Math.max(0.1, Math.min(2.0, betaNum / betaDenom)) : 1.0;
    const betaCurrent = state.wlCalibrationBeta;

    const pBadge = (p, label) => {
        const [color, verdict] = p > 0.10 ? ['#22c55e', 'calibrated']
                               : p > 0.05 ? ['#f59e0b', 'marginal']
                               :            ['#ef4444', 'miscalibrated'];
        const pStr = p < 0.001 ? '<0.001' : p.toFixed(3);
        return `<span style="color:${color};font-weight:600">${verdict}</span> <span style="color:#64748b">(${label}, p = ${pStr})</span>`;
    };

    // Calibration table rows — each bucket gets a Wilson 95% CI bar
    const rows = bins.map(b => {
        if (!b.count) {
            return `<tr><td style="color:#2d3f57;padding:5px 8px;font-size:0.82em">${b.label}</td>
                <td colspan="3" style="color:#2d3f57;text-align:center;font-size:0.82em">—</td></tr>`;
        }
        const [lo, hi]  = btWilson(b.actual, b.count);
        const actualPct = b.actual / b.count * 100;
        const midInCI   = b.midpoint >= lo * 100 && b.midpoint <= hi * 100;
        const barColor  = midInCI ? '#3b82f6' : '#f59e0b';

        // 100px bar = 0–100%; CI band + actual tick + expected tick
        const toBar = (pct) => Math.max(0, Math.min(100, Math.round(pct)));
        const loW  = toBar(lo  * 100);
        const hiW  = toBar(hi  * 100);
        const actW = toBar(actualPct);
        const midW = toBar(b.midpoint);
        const bar = `<div style="position:relative;height:10px;width:100px;background:#1e293b;border-radius:3px;display:inline-block;vertical-align:middle;">
            <div style="position:absolute;top:0;left:${loW}px;width:${Math.max(1,hiW-loW)}px;height:100%;background:${barColor};opacity:0.22;"></div>
            <div style="position:absolute;top:0;left:${midW}px;width:1px;height:100%;background:#475569;"></div>
            <div style="position:absolute;top:0;left:${Math.max(0,actW-1)}px;width:2px;height:100%;background:${barColor};border-radius:1px;"></div>
        </div>`;
        const ciText = `${(lo*100).toFixed(0)}–${(hi*100).toFixed(0)}%`;
        const checkMark = midInCI
            ? `<span style="color:#22c55e">✓</span>`
            : `<span style="color:#f59e0b" title="Expected midpoint ${b.midpoint}% falls outside 95% CI">⚠</span>`;

        return `<tr>
            <td style="color:#94a3b8;padding:5px 8px;font-size:0.82em">${b.label}</td>
            <td style="text-align:center;padding:5px 8px;font-size:0.82em">${b.count}</td>
            <td style="padding:5px 8px">${bar}</td>
            <td style="text-align:center;padding:5px 8px;font-size:0.82em;color:#94a3b8">${actualPct.toFixed(0)}% <span style="color:#475569">[${ciText}]</span></td>
            <td style="text-align:center;padding:5px 8px;font-size:0.82em">${checkMark}</td>
        </tr>`;
    }).join('');

    // Per-event summary pills
    const evPills = eventRows.map(ev => {
        if (ev.error) {
            return `<span style="display:inline-flex;align-items:center;gap:5px;background:#1c0f0f;border:1px solid #7f1d1d;border-radius:4px;padding:2px 8px;font-size:0.78em;color:#fca5a5;">${ev.key} <span style="color:#64748b">— ${ev.error}</span></span>`;
        }
        return `<span style="display:inline-flex;align-items:center;gap:5px;background:#0c1929;border:1px solid #1e3a5f;border-radius:4px;padding:2px 8px;font-size:0.78em;color:#93c5fd;">${ev.key} <span style="color:#475569">${ev.count} matches</span></span>`;
    }).join(' ');

    resultsEl.innerHTML = `
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px;">${evPills}</div>
        <div style="display:flex;gap:24px;margin-bottom:14px;flex-wrap:wrap;">
            <div><span style="color:#64748b;font-size:0.82em;">Matches tested</span><br><b style="font-size:1.1em">${results.length}</b></div>
            <div><span style="color:#64748b;font-size:0.82em;">Accuracy</span><br><b style="font-size:1.1em">${(accuracy * 100).toFixed(0)}%</b></div>
            <div><span style="color:#64748b;font-size:0.82em;">Brier score</span><br><b style="font-size:1.1em">${brier.toFixed(3)}</b><span style="color:#475569;font-size:0.79em;margin-left:5px;">(random = 0.25)</span></div>
        </div>
        <div style="background:#0c1929;border:1px solid #1e293b;border-radius:7px;padding:12px 14px;margin-bottom:14px;font-size:0.83em;line-height:1.9;">
            <div>Spiegelhalter Z = ${sp.z.toFixed(2)} &nbsp;→&nbsp; ${pBadge(sp.p, 'no binning')}
                <span style="color:#475569;font-size:0.9em;margin-left:6px;">
                    ${sp.z > 0 ? '(overconfident — probabilities too extreme)' : '(underconfident — probabilities too conservative)'}
                </span>
            </div>
            <div>Hosmer-Lemeshow C = ${hl.C.toFixed(2)}, df = ${hl.df} &nbsp;→&nbsp; ${pBadge(hl.p, 'bin-based χ²')}</div>
        </div>
        <div style="background:#0c1929;border:1px solid #1e3a5f;border-radius:7px;padding:12px 14px;margin-bottom:14px;font-size:0.83em;">
            <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
                <div>
                    <span style="color:#64748b;">Optimal calibration β</span>
                    <b style="margin-left:6px;font-size:1.05em;color:${betaOpt < 0.97 ? '#f59e0b' : betaOpt > 1.03 ? '#60a5fa' : '#22c55e'}">${betaOpt.toFixed(3)}</b>
                    <span style="color:#475569;margin-left:6px;font-size:0.9em;">
                        ${betaOpt < 0.97 ? 'shrinks probabilities toward 50%' : betaOpt > 1.03 ? 'sharpens probabilities away from 50%' : 'no adjustment needed'}
                    </span>
                </div>
                <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                    <button onclick="applyWLCalibration(${betaOpt.toFixed(4)})"
                        style="background:#1e3a5f;color:#93c5fd;border:1px solid #2563eb;border-radius:5px;padding:4px 12px;font-size:0.85em;font-weight:600;cursor:pointer;">
                        Apply β = ${betaOpt.toFixed(3)} to Watch List
                    </button>
                    ${betaCurrent !== 1.0 ? `<button onclick="applyWLCalibration(1.0)"
                        style="background:#1a1a2e;color:#64748b;border:1px solid #334155;border-radius:5px;padding:4px 12px;font-size:0.85em;cursor:pointer;">
                        Reset (currently β = ${betaCurrent.toFixed(3)})
                    </button>` : ''}
                </div>
            </div>
            <p style="color:#475569;font-size:0.85em;margin:8px 0 0;line-height:1.5;">
                β = Σ(y−½)(p−½) / Σ(p−½)² — OLS estimate of the true calibration slope.
                Applying it corrects systematic over/underconfidence without changing the model's ranking of matches.
            </p>
        </div>
        <table style="width:100%;border-collapse:collapse;">
            <thead>
                <tr style="color:#475569;font-size:0.78em;text-align:left;border-bottom:1px solid #1e293b;">
                    <th style="padding:5px 8px;">Predicted Favorite Win%</th>
                    <th style="text-align:center;padding:5px 8px;">n</th>
                    <th style="padding:5px 8px;">Actual rate <span style="font-weight:400;color:#334155;">(95% CI band)</span></th>
                    <th style="text-align:center;padding:5px 8px;">Actual [95% CI]</th>
                    <th style="text-align:center;padding:5px 8px;">Expected in CI?</th>
                </tr>
            </thead>
            <tbody>${rows}</tbody>
        </table>
        <p style="color:#475569;font-size:0.79em;margin-top:12px;line-height:1.6;">
            Predictions are folded to the favorite's perspective (favP = max(redP, blueP)), doubling the effective sample per bucket.
            The bar shows a 95% Wilson CI (shaded) with the actual win rate (solid tick) and expected midpoint (gray tick).
            ✓ = the expected midpoint falls inside the CI. Spiegelhalter Z and β are invariant to this folding.
        </p>`;
};

window.toggleAlgoSection = function (id) {
    const body  = document.getElementById(id);
    const arrow = document.getElementById(id + '-arrow');
    if (!body) return;
    const collapsed = body.style.display === 'none';
    body.style.display  = collapsed ? '' : 'none';
    if (arrow) arrow.textContent = collapsed ? '▼' : '▶';
};

window.toggleWLSection = function (section) {
    if (section === 'standings') {
        state.wlStandingsCollapsed = !state.wlStandingsCollapsed;
        document.getElementById('wl-standings-body').style.display = state.wlStandingsCollapsed ? 'none' : '';
        document.getElementById('wl-standings-arrow').textContent = state.wlStandingsCollapsed ? '▶' : '▼';
    } else if (section === 'your') {
        state.wlYourCollapsed = !state.wlYourCollapsed;
        document.getElementById('wl-your-matches').style.display = state.wlYourCollapsed ? 'none' : '';
        document.getElementById('wl-your-arrow').textContent = state.wlYourCollapsed ? '▶' : '▼';
    } else {
        state.wlOtherCollapsed = !state.wlOtherCollapsed;
        document.getElementById('wl-other-matches').style.display = state.wlOtherCollapsed ? 'none' : '';
        document.getElementById('wl-other-arrow').textContent = state.wlOtherCollapsed ? '▶' : '▼';
    }
};

// ── PREVIOUS / NEXT in the team, match and route headers ─────────────────────


// Tracked matches (manifest + relay) for an event, in match order.
async function routeMatchKeys(eventKey) {
    const keys = new Set();
    const man = await loadTracksManifest();
    for (const m of man.matches || []) if (String(m.key).startsWith(eventKey + '_')) keys.add(m.key);
    try { for (const k of (await relayTracksIndex()).keys()) if (String(k).startsWith(eventKey + '_')) keys.add(k); } catch { /* relay down */ }
    return [...keys].sort(cmpMatch);
}
// navKeys restricts the walk (a team's own matches); otherwise every tracked match of the event.
async function routeNeighbors(key, navKeys = null) {
    const keys = navKeys ? [...new Set(navKeys)].sort(cmpMatch) : await routeMatchKeys(String(key).split('_')[0]);
    const i = keys.indexOf(key);
    return { prev: i > 0 ? keys[i - 1] : null, next: (i >= 0 && i < keys.length - 1) ? keys[i + 1] : null };
}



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

window.setUIMode = function (mode, persist = true) {
    if (persist) {
        localStorage.setItem('uiMode', mode);
        localStorage.setItem('uiModeManual', 'true');
    }
    document.body.classList.toggle('mobile-ui', mode === 'mobile');
    document.body.classList.toggle('split-ui', mode === 'split');
    document.getElementById('desktopModeBtn')?.classList.toggle('active', mode === 'desktop');
    document.getElementById('mobileModeBtn')?.classList.toggle('active', mode === 'mobile');
    document.getElementById('splitModeBtn')?.classList.toggle('active', mode === 'split');
    displaySchedule();
};

document.addEventListener('click', e => {
    const panel = document.getElementById('config-panel');
    const btn   = document.getElementById('configBtn');
    if (panel?.classList.contains('open') && !panel.contains(e.target) && !btn?.contains(e.target)) {
        panel.classList.remove('open');
    }
});

window.toggleQuipsEnabled = function () {
    const nowEnabled = !(localStorage.getItem('quipsEnabled') === 'true');
    localStorage.setItem('quipsEnabled', String(nowEnabled));
    const el = document.getElementById('detailTeamQuip');
    if (el) el.style.display = nowEnabled ? '' : 'none';
    renderDevTab();
};

window.switchView = function (viewId, btn) {
    // In split mode, showing the team detail uses pushCurrentRightPanel to save
    // whatever is open (including matchPrepView) — handle it first, before the
    // prep-close block below would interfere.
    if (document.body.classList.contains('split-ui') && viewId === 'teamDetailView') {
        // already open: this is a step to another team, not a second panel to stack
        if (document.getElementById('teamDetailView').style.display !== 'flex') pushCurrentRightPanel();
        window.previousView = window.currentView;
        document.getElementById('teamDetailView').style.display = 'flex';
        updateDetailBackButton();
        return;
    }

    // In split mode, close the prep panel when navigating to a main left-panel view.
    if (document.body.classList.contains('split-ui')) {
        const prep = document.getElementById('matchPrepView');
        if (prep && prep.style.display === 'block') {
            prep.style.display = 'none';
            if (!popRightPanel()) {
                document.getElementById('splitRightPanel').style.display = 'flex';
            }
        }
    }

    // 1. Hide the current view
    const current = document.getElementById(window.currentView);
    if (current) current.style.display = 'none';

    // 2. Store the current view as 'previous' before we swap
    if (window.currentView !== viewId) {
        window.previousView = window.currentView;
    }

    // 3. Show the new view
    const next = document.getElementById(viewId);
    if (next) {
        next.style.display = viewId === 'teamDetailView' ? 'flex' : 'block';
        window.currentView = viewId;
    }

    // 4. Sync all nav items (top-nav and mobile bottom nav) by data-view attribute
    const MAIN_VIEWS = new Set(['homeView', 'scheduleView', 'teamFinderView', 'dataView', 'toolsView']);
    if (MAIN_VIEWS.has(viewId)) {
        document.querySelectorAll('[data-view]').forEach(b => {
            b.classList.toggle('active', b.dataset.view === viewId);
        });
    }

    // 5. Lazy-render tools tab when first opened
    if (viewId === 'toolsView' && currentToolsTab === 'picklist') renderPickList();
    if (viewId === 'toolsView' && currentToolsTab === 'draft') renderDraft();
    if (viewId === 'teamFinderView') renderTeamFinder(document.getElementById('teamFinderSearch')?.value || '');

    // 6. Update the Back button label on the Team Detail page
    updateDetailBackButton();

    // 7. Re-anchor tab bars flush against nav in mobile layout
    positionMobileTabBars();
};



// ─── SCOUTING DATA TAB ────────────────────────────────────────────────────────


// ─── SCOUTING SUB-TABS ──────────────────────────────────────────────────────


// ─── NOTES TAB ────────────────────────────────────────────────────────────────


// ─── TOOLS TAB ──────────────────────────────────────────────────────────────

let currentToolsTab = 'picklist';
let pickListSortCol = 'composite';
let pickListSortDir = 1; // 1 = descending (default for all columns)

window.sortPickListBy = function (col) {
    if (pickListSortCol === col) {
        pickListSortDir *= -1;
    } else {
        pickListSortCol = col;
        pickListSortDir = 1;
    }
    renderPickList();
};

window.switchToolsTab = function (tab) {
    currentToolsTab = tab;
    if (tab !== 'tracks') navLayerClosed('galleryReview');
    // Order must match the buttons in #toolsTabs — the .active toggle below is by index.
    const allTabs = ['field', 'picklist', 'draft', 'alliances', 'tracks', 'dev'];
    allTabs.forEach(t => {
        document.getElementById(`tools-tab-${t}`).style.display = t === tab ? 'block' : 'none';
    });
    document.querySelectorAll('#toolsTabs .detail-tab-btn').forEach((btn, i) => {
        btn.classList.toggle('active', allTabs[i] === tab);
    });
    if (tab === 'picklist') renderPickList();
    if (tab === 'draft') renderDraft();
    if (tab === 'field') initFieldTab();
    if (tab === 'alliances') renderAlliancesTab();
    if (tab === 'tracks') renderTracksTab();
    if (tab === 'dev') renderDevTab();
};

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

let fieldStrokes       = [];
let fieldDrawing       = false;
let fieldCurrentStroke = [];
let fieldCanvas        = null;
let fieldCtx           = null;
let fieldActiveYear    = null;
let fieldDrawMode      = false;
let fieldColor         = '#f8fafc'; // white default

// Match prep radar palette (R1-R3 red shades, B1-B3 blue shades) + white
const _FC = [
    { id:'fcR1', color:'#ef4444', label:'R1' },
    { id:'fcR2', color:'#f87171', label:'R2' },
    { id:'fcR3', color:'#fca5a5', label:'R3' },
    { id:'fcB1', color:'#3b82f6', label:'B1' },
    { id:'fcB2', color:'#60a5fa', label:'B2' },
    { id:'fcB3', color:'#93c5fd', label:'B3' },
    { id:'fcW',  color:'#f8fafc', label:'W'  },
];

function initFieldTab() {
    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase() || '';
    const year = eventKey.match(/^(\d{4})/)?.[1] || '2026';
    const container = document.getElementById('tools-tab-field');

    if (year !== fieldActiveYear) {
        fieldStrokes = [];
        fieldActiveYear = year;
    }

    const bs = `background:#1e293b;border:1px solid #334155;padding:6px 12px;border-radius:5px;cursor:pointer;font-size:0.82em;font-weight:600;color:`;
    const colorDots = _FC.map(c =>
        `<button id="${c.id}" onclick="fieldSetColor('${c.color}')" title="${c.label}"
            style="width:22px;height:22px;border-radius:4px;background:${c.color};border:2px solid ${c.color===fieldColor?'#fff':'transparent'};cursor:pointer;padding:0;flex-shrink:0;"></button>`
    ).join('');

    container.innerHTML = `
        <div id="fieldWrapper" style="border-radius:8px;overflow:hidden;">
            <div id="fieldToolbar" style="display:flex;gap:8px;align-items:center;padding:10px;flex-wrap:wrap;background:#0f172a;">
                <button id="fieldDrawToggle" onclick="fieldToggleDraw()" style="${bs}#94a3b8;">Draw</button>
                <button onclick="fieldUndo()"       style="${bs}#f8fafc;">Undo</button>
                <button onclick="fieldErase()"      style="${bs}#ef4444;">Erase All</button>
                <button onclick="fieldFullscreen()" style="${bs}#94a3b8;">⛶ Fullscreen</button>
                <div style="display:flex;gap:4px;align-items:center;margin-left:4px;">
                    <span style="color:#475569;font-size:0.72em;white-space:nowrap;">Color:</span>
                    ${colorDots}
                </div>
            </div>
            <div id="fieldImageWrap" style="position:relative;width:100%;max-width:960px;line-height:0;">
                <img id="fieldBgImg" src="${import.meta.env.BASE_URL}field/${year}-field.png"
                    style="display:block;width:100%;user-select:none;pointer-events:none;" draggable="false">
                <canvas id="fieldDrawCanvas"
                    style="position:absolute;inset:0;width:100%;height:100%;touch-action:none;"></canvas>
            </div>
        </div>`;

    fieldCanvas = document.getElementById('fieldDrawCanvas');
    fieldCtx    = fieldCanvas.getContext('2d');
    fieldDrawing = false;
    fieldCurrentStroke = [];
    _fUpdateToggle();

    const img = document.getElementById('fieldBgImg');
    const doSize = () => _fSizeCanvas(img);
    if (img.complete && img.naturalWidth) doSize();
    else img.addEventListener('load', doSize);

    // Bind to the wrapper so touch hits regardless of canvas buffer state.
    // touchstart/touchmove need passive:false to call preventDefault (blocks scroll).
    const wrap = document.getElementById('fieldImageWrap');
    wrap.addEventListener('mousedown',   _fDown);
    wrap.addEventListener('mousemove',   _fMove);
    wrap.addEventListener('mouseup',     _fUp);
    wrap.addEventListener('mouseleave',  _fUp);
    wrap.addEventListener('touchstart',  _fTouchStart, { passive: false });
    wrap.addEventListener('touchmove',   _fTouchMove,  { passive: false });
    wrap.addEventListener('touchend',    _fUp);
    wrap.addEventListener('touchcancel', _fUp);
}

// Resize the canvas drawing buffer to match the image's rendered dimensions.
// The canvas CSS (inset:0 / 100%×100%) already fills the wrapper — only the
// buffer needs updating so stroke line-width stays proportional.
function _fSizeCanvas(img) {
    img = img || document.getElementById('fieldBgImg');
    if (!fieldCanvas || !img) return;
    const r = img.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return;
    fieldCanvas.width  = Math.round(r.width);
    fieldCanvas.height = Math.round(r.height);
    fieldRedraw();
}

// Resize after fullscreen transitions — retry a few times for Android layout settling.
document.addEventListener('fullscreenchange', () => {
    if (!fieldCanvas) return;
    [60, 200, 450].forEach(ms => setTimeout(() => _fSizeCanvas(), ms));
});

function _fUpdateToggle() {
    const btn = document.getElementById('fieldDrawToggle');
    if (!btn) return;
    if (fieldDrawMode) {
        btn.textContent = 'Drawing';
        btn.style.background  = '#166534';
        btn.style.color       = '#4ade80';
        btn.style.borderColor = '#166534';
    } else {
        btn.textContent = 'Draw';
        btn.style.background  = '#1e293b';
        btn.style.color       = '#94a3b8';
        btn.style.borderColor = '#334155';
    }
}

window.fieldToggleDraw = () => { fieldDrawMode = !fieldDrawMode; _fUpdateToggle(); };

window.fieldSetColor = (color) => {
    fieldColor = color;
    _FC.forEach(({ id, color: c }) => {
        const btn = document.getElementById(id);
        if (btn) btn.style.borderColor = c === color ? '#fff' : 'transparent';
    });
};

window.fieldFullscreen = () => {
    const el = document.getElementById('fieldWrapper');
    if (!el) return;

    if (document.fullscreenElement) { document.exitFullscreen(); return; }

    const isFaux = el.classList.contains('field-faux-fs');
    if (isFaux) {
        el.classList.remove('field-faux-fs');
        document.body.style.overflow = '';
        [60, 200].forEach(ms => setTimeout(() => _fSizeCanvas(), ms));
        return;
    }

    // iOS Safari does not support requestFullscreen on arbitrary elements —
    // use a CSS fixed-overlay as a universal fallback.
    const tryFaux = () => {
        el.classList.add('field-faux-fs');
        document.body.style.overflow = 'hidden';
        [60, 200, 450].forEach(ms => setTimeout(() => _fSizeCanvas(), ms));
    };
    if (el.requestFullscreen) el.requestFullscreen().catch(tryFaux);
    else tryFaux();
};

// _fPt reads the IMAGE's live bounding rect for coordinates, not the canvas.
// This is the key fix: accurate at call time regardless of canvas CSS state or
// any fullscreen transition timing.
function _fPt(e) {
    const img = document.getElementById('fieldBgImg');
    const r = img ? img.getBoundingClientRect() : fieldCanvas.getBoundingClientRect();
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
}

function _fDown(e)       { if (!fieldDrawMode) return; fieldDrawing = true; fieldCurrentStroke = [_fPt(e)]; }
function _fMove(e)       { if (!fieldDrawing) return; fieldCurrentStroke.push(_fPt(e)); _fDrawLive(); }
function _fUp()          { if (!fieldDrawing) return; fieldDrawing = false; if (fieldCurrentStroke.length) { fieldStrokes.push({ pts: [...fieldCurrentStroke], color: fieldColor }); fieldCurrentStroke = []; fieldRedraw(); } }
function _fTouchStart(e) { e.preventDefault(); if (!fieldDrawMode) return; fieldDrawing = true; fieldCurrentStroke = [_fPt(e.touches[0])]; }
function _fTouchMove(e)  { e.preventDefault(); if (!fieldDrawing) return; fieldCurrentStroke.push(_fPt(e.touches[0])); _fDrawLive(); }

function _fStroke(ctx, stroke) {
    const { pts, color } = stroke;
    const W = fieldCanvas.width, H = fieldCanvas.height;
    if (!pts.length) return;
    ctx.strokeStyle = color;
    ctx.fillStyle   = color;
    ctx.beginPath();
    if (pts.length === 1) { ctx.arc(pts[0].x * W, pts[0].y * H, 2, 0, Math.PI * 2); ctx.fill(); return; }
    ctx.moveTo(pts[0].x * W, pts[0].y * H);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x * W, pts[i].y * H);
    ctx.stroke();
}

function fieldRedraw() {
    if (!fieldCtx) return;
    fieldCtx.clearRect(0, 0, fieldCanvas.width, fieldCanvas.height);
    fieldCtx.lineWidth = 3;
    fieldCtx.lineCap   = 'round';
    fieldCtx.lineJoin  = 'round';
    for (const s of fieldStrokes) _fStroke(fieldCtx, s);
}

function _fDrawLive() {
    fieldRedraw();
    const W = fieldCanvas.width, H = fieldCanvas.height;
    if (fieldCurrentStroke.length < 2) return;
    fieldCtx.strokeStyle = fieldColor;
    fieldCtx.lineWidth   = 3;
    fieldCtx.lineCap     = 'round';
    fieldCtx.lineJoin    = 'round';
    fieldCtx.beginPath();
    fieldCtx.moveTo(fieldCurrentStroke[0].x * W, fieldCurrentStroke[0].y * H);
    for (let i = 1; i < fieldCurrentStroke.length; i++)
        fieldCtx.lineTo(fieldCurrentStroke[i].x * W, fieldCurrentStroke[i].y * H);
    fieldCtx.stroke();
}

window.fieldUndo  = () => { fieldStrokes.pop(); fieldRedraw(); };
window.fieldErase = () => { fieldStrokes = []; fieldDrawing = false; fieldCurrentStroke = []; fieldRedraw(); };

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

function loadPickOrder() {
    try { return JSON.parse(localStorage.getItem('pickListOrder')) || []; }
    catch { return []; }
}

function savePickOrder() {
    const order = [...document.querySelectorAll('#pickListBody tr')]
        .map(r => r.dataset.separator ? '---separator---' : (r.dataset.team || null))
        .filter(x => x !== null);
    localStorage.setItem('pickListOrder', JSON.stringify(order));
}

function refreshPickPositions() {
    let pos = 1;
    document.querySelectorAll('#pickListBody tr').forEach(row => {
        if (row.dataset.separator) return;
        const el = row.querySelector('.pick-pos');
        if (el) el.textContent = pos++;
    });
}

window.resetPickList = async function () {
    localStorage.removeItem('pickListOrder');
    await renderPickList();
};

window.exportPickList = function () {
    const order = loadPickOrder();
    if (!order.length) { alert('No pick list to export.'); return; }
    const text = order.map(t => t === '---separator---' ? '---' : t).join('\n');
    navigator.clipboard.writeText(text)
        .then(() => alert('Pick list copied to clipboard.'))
        .catch(() => alert('Copy failed — check clipboard permissions.'));
};

window.showImportPickList = function () {
    const modal = document.getElementById('pickImportModal');
    if (!modal) return;
    document.getElementById('pickImportText').value = '';
    modal.style.display = 'flex';
};

window.closeImportPickList = function () {
    const modal = document.getElementById('pickImportModal');
    if (modal) modal.style.display = 'none';
};

window.confirmImportPickList = async function () {
    const text = document.getElementById('pickImportText').value.trim();
    if (!text) return;
    const order = text.split(/\r?\n/)
        .map(l => l.trim())
        .filter(l => l)
        .map(l => l === '---' ? '---separator---' : l);
    const teams = order.filter(t => t !== '---separator---');
    if (!teams.length) { alert('No team numbers found.'); return; }
    localStorage.setItem('pickListOrder', JSON.stringify(order));
    window.closeImportPickList();
    await renderPickList();
};

window.dnpTeam = function (teamNumber) {
    const tbody = document.getElementById('pickListBody');
    if (!tbody) return;
    const row = tbody.querySelector(`tr[data-team="${teamNumber}"]`);
    if (!row) return;
    tbody.appendChild(row);       // move to bottom of list
    refreshPickPositions();
    savePickOrder();
};

async function renderPickList() {
    const table = document.getElementById('pickListTable');
    const tbody = document.getElementById('pickListBody');
    const statusEl = document.getElementById('pickListStatus');
    if (!table || !tbody) return;

    const [allTeams, allTBATeams, allMatches] = await Promise.all([
        db.teams.toArray(), db.tbaTeams.toArray(), db.matches.toArray()
    ]);

    if (!allTeams.length) {
        if (statusEl) statusEl.textContent = 'No team data — sync team list/history or Statbotics Live first.';
        table.style.display = 'none';
        return;
    }

    // effOPR — mirrors renderAtAGlance
    const globalIgnored = new Set(allMatches.filter(m => m.globallyIgnored).map(m => m.key));
    const tbaTeamMap = Object.fromEntries(allTBATeams.map(t => [t.teamNumber, t]));
    let globalOPRMap = null;
    if (globalIgnored.size > 0) {
        const teamNums = allTBATeams.map(t => t.teamNumber);
        const activePlayed = allMatches.filter(m =>
            (m.redScore ?? -1) >= 0 && (m.blueScore ?? -1) >= 0 && !globalIgnored.has(m.key)
        );
        const recomputed = computeLocalOPR(activePlayed, teamNums);
        if (recomputed) globalOPRMap = Object.fromEntries(teamNums.map((n, i) => [n, recomputed[i]]));
    }
    const effOPR = tba => {
        if (!tba) return null;
        const keys = getTeamIgnoredKeys(tba);
        if (keys.length > 0 && tba.adjustedOPR != null && keys.some(k => !globalIgnored.has(k)))
            return tba.adjustedOPR;
        if (globalOPRMap) return globalOPRMap[tba.teamNumber] ?? tba.opr ?? null;
        return tba.opr ?? null;
    };

    // RP totals
    const rpMap = {};
    const playedMatches = allMatches.filter(m => (m.redScore ?? -1) >= 0 && (!m.compLevel || m.compLevel === 'qm'));
    for (const m of playedMatches) {
        const redWon = m.redScore > m.blueScore, blueWon = m.blueScore > m.redScore, tie = m.redScore === m.blueScore;
        const redRP = allianceRP(m, 'red');
        const blueRP = allianceRP(m, 'blue');
        for (const team of (m.red || [])) {
            if (!rpMap[team]) rpMap[team] = { rp: 0, wins: 0, ties: 0, losses: 0, totalScore: 0, matches: 0 };
            rpMap[team].rp += redRP;
            rpMap[team].totalScore += m.redScore;
            rpMap[team].matches++;
            if (redWon) rpMap[team].wins++; else if (tie) rpMap[team].ties++; else rpMap[team].losses++;
        }
        for (const team of (m.blue || [])) {
            if (!rpMap[team]) rpMap[team] = { rp: 0, wins: 0, ties: 0, losses: 0, totalScore: 0, matches: 0 };
            rpMap[team].rp += blueRP;
            rpMap[team].totalScore += m.blueScore;
            rpMap[team].matches++;
            if (blueWon) rpMap[team].wins++; else if (tie) rpMap[team].ties++; else rpMap[team].losses++;
        }
    }

    // Scouting EPA
    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    const scoutEPAMap = {};
    if (eventKey) {
        const rawStr = localStorage.getItem(`scoutingData_${eventKey}`);
        if (rawStr) {
            const fusedCache = (() => { try { return JSON.parse(localStorage.getItem(`scoutingFusedStats_${eventKey}`)); } catch { return null; } })();
            const processed = processScoutingData(eventKey, JSON.parse(rawStr), getScoutingColumnOverrides(eventKey));
            if (processed?.config?.computeEPABreakdown) {
                const { config, byTeam } = processed;
                for (const [tn, rawRows] of Object.entries(byTeam)) {
                    const tbaEntry = tbaTeamMap[parseInt(tn)];
                    const scoutIgnoreKeys = tbaEntry?.scoutingIgnoreActive ? getTeamIgnoredKeys(tbaEntry) : [];
                    let { rows: deduped } = deduplicateTeamRows(rawRows);
                    let ignoredMatchNums = new Set();
                    if (scoutIgnoreKeys.length > 0) {
                        ignoredMatchNums = new Set(allMatches.filter(m => scoutIgnoreKeys.includes(m.key)).map(m => m.matchNumber));
                        deduped = deduped.filter(r => !ignoredMatchNums.has(r.matchNumber));
                    }
                    const rawStats = config.aggregateTeam(deduped);
                    const fusedResult = fusedCache?.teams?.[tn];
                    const effectiveFused = (fusedResult?.available && ignoredMatchNums.size > 0)
                        ? refilteredFusedStats(fusedResult, ignoredMatchNums) : fusedResult;
                    const isFused = !!(effectiveFused?.available && config.computeFusedEPABreakdown);
                    const breakdown = isFused
                        ? config.computeFusedEPABreakdown(effectiveFused.stats)
                        : config.computeEPABreakdown(rawStats);
                    scoutEPAMap[tn] = { total: breakdown.total, isFused, isAdj: ignoredMatchNums.size > 0 };
                }
            }
        }
    }

    // Build rows
    let rows = allTeams.map(team => {
        const tn = parseInt(team.teamNumber);
        const tba = tbaTeamMap[tn];
        const rp = rpMap[String(tn)] || { rp: 0, wins: 0, ties: 0, losses: 0 };
        const opr = effOPR(tba);
        const analysis = team.analysis || {};
        const hasCeil = analysis.ceiling != null && analysis.ceiling !== '—';
        const epaVal = hasCeil ? parseFloat(analysis.ceiling) : (team.currentEPA || 0);
        const hasLOO = getTeamIgnoredKeys(tba).some(k => !globalIgnored.has(k)) && tba?.adjustedOPR != null;
        const hasAdj = !hasLOO && globalOPRMap != null;
        const scoutData = scoutEPAMap[tn];
        return { team, rp, opr, epaVal, hasCeil, hasLOO, hasAdj,
                 scoutEPA: scoutData?.total ?? null, scoutFused: scoutData?.isFused ?? false, scoutAdj: scoutData?.isAdj ?? false };
    });

    // Composite + tier (mirrors renderAtAGlance)
    {
        const pctRank = (arr, val) => {
            const sorted = [...arr].sort((a, b) => b - a);
            const idx = sorted.findIndex(v => v <= val + 0.001);
            return idx < 0 ? 1 : idx / (sorted.length || 1);
        };
        const epaVals = rows.map(r => r.epaVal);
        const oprVals = rows.map(r => r.opr ?? 0);
        const scoutEPAVals = rows.map(r => r.scoutEPA ?? 0);
        const hasAnyOPR = rows.some(r => r.opr != null);
        const hasAnyScout = rows.some(r => r.scoutEPA != null);
        const composite = r => {
            const sources = [pctRank(epaVals, r.epaVal)];
            if (hasAnyOPR)   sources.push(pctRank(oprVals, r.opr ?? 0));
            if (hasAnyScout) sources.push(pctRank(scoutEPAVals, r.scoutEPA ?? 0));
            return sources.reduce((a, b) => a + b, 0) / sources.length;
        };
        rows.forEach(r => { r.composite = composite(r); });
        const tierOrder = [...rows].sort((a, b) => a.composite - b.composite);
        const tierMap = new Map(tierOrder.map((r, i) => [
            r.team.teamNumber, i < 8 ? 'S' : i < 20 ? 'A' : i < 32 ? 'B' : 'C'
        ]));
        rows.forEach(r => { r.tier = tierMap.get(r.team.teamNumber); });
    }

    // Apply saved order; append any new teams at end sorted by composite
    const SEPARATOR = Object.freeze({ separator: true });
    const savedOrder = loadPickOrder();
    if (savedOrder.length) {
        const rowMap = new Map(rows.map(r => [String(r.team.teamNumber), r]));
        const orderedWithSep = [];
        let hasSep = false;
        for (const tn of savedOrder) {
            if (tn === '---separator---') { orderedWithSep.push(SEPARATOR); hasSep = true; }
            else { const r = rowMap.get(tn); if (r) { orderedWithSep.push(r); rowMap.delete(tn); } }
        }
        const rest = [...rowMap.values()].sort((a, b) => a.composite - b.composite);
        rows = [...orderedWithSep, ...rest];
        if (!hasSep) rows.unshift(SEPARATOR);
    } else {
        rows.sort((a, b) => a.composite - b.composite);
        rows.unshift(SEPARATOR);
    }

    const hasOPR = allTBATeams.length > 0;
    const hasRP = playedMatches.length > 0;

    // Sort unranked rows (after separator) by current sort column
    {
        const sepIdx = rows.findIndex(r => r.separator);
        const ranked = sepIdx >= 0 ? rows.slice(0, sepIdx + 1) : [];
        const unranked = sepIdx >= 0 ? rows.slice(sepIdx + 1) : [...rows];
        const getValue = r => {
            switch (pickListSortCol) {
                case 'epa':      return r.epaVal;
                case 'opr':      return r.opr ?? -999;
                case 'scoutEPA': return r.scoutEPA ?? -999;
                default:         return (1 - r.composite) * 100;
            }
        };
        unranked.sort((a, b) => {
            if (pickListSortCol === 'rp') {
                const avgRpA = a.rp.matches > 0 ? a.rp.rp / a.rp.matches : 0;
                const avgRpB = b.rp.matches > 0 ? b.rp.rp / b.rp.matches : 0;
                const rpDiff = avgRpB - avgRpA;
                if (rpDiff !== 0) return rpDiff * pickListSortDir;
                const avgA = a.rp.matches > 0 ? a.rp.totalScore / a.rp.matches : 0;
                const avgB = b.rp.matches > 0 ? b.rp.totalScore / b.rp.matches : 0;
                return (avgB - avgA) * pickListSortDir;
            }
            return (getValue(b) - getValue(a)) * pickListSortDir;
        });
        rows = [...ranked, ...unranked];
    }

    // Rebuild thead with sort arrows
    const arrowFor = col => {
        if (pickListSortCol !== col) return `<span style="opacity:0.3"> ↕</span>`;
        return pickListSortDir === 1 ? ' ↓' : ' ↑';
    };
    const th = (label, col, extra = '') =>
        `<th style="padding:10px 8px;border-bottom:2px solid #334155;color:#94a3b8;text-align:center;cursor:pointer;white-space:nowrap;${extra}" onclick="sortPickListBy('${col}')">${label}${arrowFor(col)}</th>`;
    table.querySelector('thead').innerHTML = `<tr>
        <th style="width:28px;padding:10px 4px;border-bottom:2px solid #334155;"></th>
        <th style="width:56px;padding:10px 8px;border-bottom:2px solid #334155;color:#94a3b8;text-align:center;white-space:nowrap;">#</th>
        <th style="padding:10px 8px;border-bottom:2px solid #334155;color:#94a3b8;text-align:left;white-space:nowrap;">Team</th>
        <th style="padding:10px 8px;border-bottom:2px solid #334155;color:#94a3b8;text-align:left;white-space:nowrap;">Name</th>
        ${th('Score', 'composite')}
        ${th('RP Rank', 'rp')}
        ${th('<img src="./statbotics.ico" height="18" style="vertical-align:middle;opacity:0.85;" title="EPA / Ceiling (Statbotics)">', 'epa')}
        ${th('<img src="./tba.png" height="18" style="vertical-align:middle;opacity:0.85;" title="OPR (TBA)">', 'opr')}
        ${th('<img src="./sheets.png" height="18" style="vertical-align:middle;opacity:0.85;" title="Scouting EPA (Google Sheets)">', 'scoutEPA')}
        <th style="width:60px;padding:10px 8px;border-bottom:2px solid #334155;"></th>
    </tr>`;

    // RP rank (1 = most RP), avg match score as tiebreaker
    const rpRankMap = {};
    if (hasRP) {
        Object.entries(rpMap)
            .sort(([, a], [, b]) => {
                if (b.rp !== a.rp) return b.rp - a.rp;
                const avgA = a.matches > 0 ? a.totalScore / a.matches : 0;
                const avgB = b.matches > 0 ? b.totalScore / b.matches : 0;
                return avgB - avgA;
            })
            .forEach(([tn,], i) => { rpRankMap[tn] = i + 1; });
    }

    const TIER = TIER_STYLE;

    table.style.display = 'table';
    let pickPos = 1;
    tbody.innerHTML = rows.map(r => {
        if (r.separator) {
            return `<tr data-separator="true" style="user-select:none;">
                <td colspan="10" class="drag-handle"
                    style="padding:9px 20px;border-top:2px dashed #334155;border-bottom:2px dashed #334155;background:#080d16;text-align:center;cursor:grab;touch-action:none;color:#475569;font-size:0.8rem;font-weight:700;letter-spacing:0.06em;">
                    ⠿ &nbsp; drag to reposition &nbsp;·&nbsp; unranked below &nbsp; ⠿
                </td>
            </tr>`;
        }
        const rowPos = pickPos++;
        const { team, rp, opr, epaVal, hasCeil, hasLOO, hasAdj, scoutEPA, scoutFused, scoutAdj } = r;
        const ts = TIER[r.tier];
        const record = hasRP ? `${rp.wins}–${rp.losses}${rp.ties ? `–${rp.ties}` : ''}` : null;
        const compStr = ((1 - r.composite) * 100).toFixed(1);
        const ceilBadge = hasCeil ? `<span style="color:#4ade80;font-size:0.65em;font-weight:600;margin-left:3px;">CEIL</span>` : '';
        const oprBadge = (hasLOO || hasAdj)
            ? `<span style="color:${hasLOO ? '#fbbf24' : '#f97316'};font-size:0.65em;font-weight:600;margin-left:3px;">ADJ</span>` : '';
        const scoutStr = scoutEPA != null ? scoutEPA.toFixed(1) : '—';
        const fusedBadge = scoutFused ? `<span style="color:#818cf8;font-size:0.65em;font-weight:600;margin-left:3px;">F</span>` : '';
        const scoutAdjBadge = scoutAdj ? `<span style="color:#fbbf24;font-size:0.65em;font-weight:600;margin-left:3px;">ADJ</span>` : '';
        const td = (content, center = true) =>
            `<td style="padding:13px 10px;border-bottom:1px solid #1e293b;${center ? ' text-align:center;' : ''}">${content}</td>`;

        return `<tr data-team="${team.teamNumber}" style="background:${ts.bg};">
            <td class="drag-handle" style="padding:10px 6px;border-bottom:1px solid #1e293b;text-align:center;cursor:grab;touch-action:none;box-shadow:inset 3px 0 0 ${ts.color};">
                <span style="color:#475569;font-size:1.2em;line-height:1;">⠿</span>
            </td>
            <td style="padding:10px 8px;border-bottom:1px solid #1e293b;text-align:center;">
                <span class="pick-pos" style="color:#64748b;font-weight:700;">${rowPos}</span>
            </td>
            <td style="padding:13px 10px;border-bottom:1px solid #1e293b;cursor:pointer;white-space:nowrap;" onclick="viewTeamDetail(${team.teamNumber})">
                <strong style="color:#f8fafc;">${team.teamNumber}</strong>${ownStar(team.teamNumber)}
            </td>
            <td style="padding:13px 10px;border-bottom:1px solid #1e293b;cursor:pointer;" onclick="viewTeamDetail(${team.teamNumber})">
                <span style="color:#94a3b8;font-size:0.85em;font-weight:600;">${team.teamName || ''}</span>
            </td>
            ${td(`<span style="color:${ts.color};">${compStr}</span>`)}
            ${(() => {
                const rpRank = rpRankMap[String(team.teamNumber)];
                return td(rpRank != null ? `<span style="color:#94a3b8;font-weight:700;">#${rpRank}</span>` : '—');
            })()}
            ${td(`${epaVal.toFixed(1)}${ceilBadge}${localEpaBadge(team)}`)}
            ${td(hasOPR ? `${opr != null ? opr.toFixed(1) : '—'}${oprBadge}` : '—')}
            ${td(`${scoutStr}${fusedBadge}${scoutAdjBadge}`)}
            <td style="padding:13px 10px;border-bottom:1px solid #1e293b;text-align:center;">
                <button onclick="dnpTeam('${team.teamNumber}')"
                    style="background:#1e293b;color:#ef4444;border:1px solid #ef4444;border-radius:6px;padding:5px 10px;font-size:0.8rem;font-weight:700;cursor:pointer;white-space:nowrap;">
                    DNP
                </button>
            </td>
        </tr>`;
    }).join('');

    enablePickListDrag(tbody);
}

function enablePickListDrag(tbody) {
    tbody.addEventListener('pointerdown', e => {
        if (!e.target.closest('.drag-handle')) return;
        e.preventDefault();

        const dragRow = e.target.closest('tr');
        const rect = dragRow.getBoundingClientRect();
        const offsetY = e.clientY - rect.top;

        // Ghost: wrap in a table so <tr> renders correctly outside its parent
        const ghostTable = document.createElement('table');
        Object.assign(ghostTable.style, {
            position: 'fixed', left: rect.left + 'px', top: rect.top + 'px',
            width: rect.width + 'px', zIndex: '9999', opacity: '0.92',
            pointerEvents: 'none', borderCollapse: 'collapse',
            boxShadow: '0 6px 24px rgba(0,0,0,0.5)', borderRadius: '4px',
            fontFamily: 'inherit', fontSize: 'inherit',
        });
        const ghostBody = document.createElement('tbody');
        ghostBody.appendChild(dragRow.cloneNode(true));
        ghostTable.appendChild(ghostBody);
        document.body.appendChild(ghostTable);
        dragRow.style.opacity = '0.25';
        document.body.style.cursor = 'grabbing';

        function getTarget(cx, cy) {
            ghostTable.style.visibility = 'hidden';
            const el = document.elementFromPoint(cx, cy);
            ghostTable.style.visibility = '';
            return el?.closest('#pickListBody tr') || null;
        }
        function clearIndicators() {
            tbody.querySelectorAll('.pick-drop-before, .pick-drop-after').forEach(r => {
                r.classList.remove('pick-drop-before', 'pick-drop-after');
            });
        }

        function onMove(e) {
            e.preventDefault();
            ghostTable.style.top = (e.clientY - offsetY) + 'px';
            const target = getTarget(e.clientX, e.clientY);
            clearIndicators();
            if (target && target !== dragRow) {
                const mid = target.getBoundingClientRect();
                target.classList.add(e.clientY < mid.top + mid.height / 2 ? 'pick-drop-before' : 'pick-drop-after');
            }
        }

        function finish(e) {
            ghostTable.remove();
            dragRow.style.opacity = '';
            document.body.style.cursor = '';
            const target = getTarget(e.clientX, e.clientY);
            clearIndicators();
            if (target && target !== dragRow) {
                const mid = target.getBoundingClientRect();
                if (e.clientY < mid.top + mid.height / 2) tbody.insertBefore(dragRow, target);
                else target.after(dragRow);
            }
            refreshPickPositions();
            savePickOrder();
            document.removeEventListener('pointermove', onMove);
            document.removeEventListener('pointerup', finish);
            document.removeEventListener('pointercancel', cancel);
        }

        function cancel() {
            ghostTable.remove();
            dragRow.style.opacity = '';
            document.body.style.cursor = '';
            clearIndicators();
            document.removeEventListener('pointermove', onMove);
            document.removeEventListener('pointerup', finish);
            document.removeEventListener('pointercancel', cancel);
        }

        document.addEventListener('pointermove', onMove);
        document.addEventListener('pointerup', finish);
        document.addEventListener('pointercancel', cancel);
    });
}

// ── Draft ────────────────────────────────────────────────────────────────

const DRAFT_ALLIANCE_COLORS = [
    { solid: '#ef4444', bg: 'rgba(239,68,68,0.10)' },
    { solid: '#f97316', bg: 'rgba(249,115,22,0.10)' },
    { solid: '#eab308', bg: 'rgba(234,179,8,0.10)' },
    { solid: '#22c55e', bg: 'rgba(34,197,94,0.10)' },
    { solid: '#06b6d4', bg: 'rgba(6,182,212,0.10)' },
    { solid: '#3b82f6', bg: 'rgba(59,130,246,0.10)' },
    { solid: '#8b5cf6', bg: 'rgba(139,92,246,0.10)' },
    { solid: '#ec4899', bg: 'rgba(236,72,153,0.10)' },
];
let draftRPRankedTeams = [];
let draftHistory = [];
let draftMode = localStorage.getItem('draftMode') || 'mock';

function loadDraftWeights() {
    try {
        const w = JSON.parse(localStorage.getItem('draftEPAWeights'));
        if (w && typeof w.scout === 'number') return w;
    } catch {}
    return { scout: 50, statbotics: 25, opr: 25 };
}
let draftWeights = loadDraftWeights();
let draftNumAlliances = Math.max(2, parseInt(localStorage.getItem('draftNumAlliances')) || 8);
let draftPicksPerAlliance = Math.max(1, parseInt(localStorage.getItem('draftPicksPerAlliance')) || 2);

window.saveDraftConfig = function () {
    draftNumAlliances = Math.max(2, Math.min(16, parseInt(document.getElementById('draftNumAlliances')?.value) || 8));
    draftPicksPerAlliance = Math.max(1, Math.min(5, parseInt(document.getElementById('draftPicksPerAlliance')?.value) || 2));
    localStorage.setItem('draftNumAlliances', draftNumAlliances);
    localStorage.setItem('draftPicksPerAlliance', draftPicksPerAlliance);
    draftHistory = [];
    localStorage.removeItem('mockDraftState');
    renderDraft();
};

window.saveDraftWeights = function () {
    draftWeights = {
        scout:      Math.max(0, parseFloat(document.getElementById('wScout')?.value)      || 0),
        statbotics: Math.max(0, parseFloat(document.getElementById('wStatbotics')?.value) || 0),
        opr:        Math.max(0, parseFloat(document.getElementById('wOPR')?.value)         || 0),
    };
    localStorage.setItem('draftEPAWeights', JSON.stringify(draftWeights));
    renderDraft();
};

window.setDraftMode = function (mode) {
    draftMode = mode;
    localStorage.setItem('draftMode', mode);
    if (mode === 'real' && !loadDraftState()) {
        const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
        if (eventKey) {
            const raw = localStorage.getItem(`tbaAlliances_${eventKey}`);
            if (raw) {
                try {
                    const data = JSON.parse(raw);
                    const alliances = Array.from({ length: draftNumAlliances }, (_, i) => {
                        const a = data[i];
                        if (!a) return { captain: null, picks: Array(draftPicksPerAlliance).fill(null) };
                        const strip = k => a.picks?.[k]?.replace?.(/^frc/i, '') || null;
                        return { captain: strip(0), picks: Array.from({ length: draftPicksPerAlliance }, (_, k) => strip(k + 1)) };
                    });
                    saveDraftState({ alliances, currentAlliance: draftNumAlliances, currentRound: draftPicksPerAlliance });
                } catch {}
            }
        }
    }
    renderDraft();
};

function loadDraftState() {
    try {
        const s = JSON.parse(localStorage.getItem(`${draftMode}DraftState`));
        if (!s?.alliances?.length) return null;
        for (const a of s.alliances) {
            if (!Array.isArray(a.picks)) {
                a.picks = [a.pick1 ?? null, a.pick2 ?? null];
                while (a.picks.length < draftPicksPerAlliance) a.picks.push(null);
                a.picks = a.picks.slice(0, draftPicksPerAlliance);
                delete a.pick1; delete a.pick2;
            }
        }
        if (s.alliances.length !== draftNumAlliances) return null;
        return s;
    } catch { }
    return null;
}
function saveDraftState(s) { localStorage.setItem(`${draftMode}DraftState`, JSON.stringify(s)); }
function freshDraftState() {
    return {
        alliances: Array.from({ length: draftNumAlliances }, () => ({ captain: null, picks: Array(draftPicksPerAlliance).fill(null) })),
        currentAlliance: 0,
        currentRound: 1,
    };
}
function buildDraftPickedSet(alliances) {
    const s = new Set();
    for (const a of alliances) {
        if (a.captain) s.add(String(a.captain));
        if (Array.isArray(a.picks)) {
            for (const p of a.picks) if (p) s.add(String(p));
        } else {
            if (a.pick1) s.add(String(a.pick1));
            if (a.pick2) s.add(String(a.pick2));
        }
    }
    return s;
}
function draftFillCaptain(state) {
    if (state.currentRound !== 1 || state.currentAlliance >= draftNumAlliances) return;
    const a = state.alliances[state.currentAlliance];
    if (a.captain !== null) return;
    const picked = buildDraftPickedSet(state.alliances);
    const next = draftRPRankedTeams.find(tn => !picked.has(String(tn)));
    if (next != null) a.captain = String(next);
}

window.loadTBAAlliances = async function () {
    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    if (!eventKey) { alert('No event key — enter one on the Home tab first.'); return; }

    const statusEl = document.getElementById('draftAllianceLoadStatus');
    if (statusEl) statusEl.textContent = 'Loading…';

    try {
        const data = await fetchTBA(`/event/${eventKey}/alliances`);
        if (!Array.isArray(data) || !data.length) {
            if (statusEl) statusEl.textContent = 'No alliance data available yet.';
            return;
        }

        const alliances = Array.from({ length: draftNumAlliances }, (_, i) => {
            const a = data[i];
            if (!a) return { captain: null, picks: Array(draftPicksPerAlliance).fill(null) };
            const strip = k => a.picks?.[k]?.replace?.(/^frc/i, '') || null;
            return { captain: strip(0), picks: Array.from({ length: draftPicksPerAlliance }, (_, k) => strip(k + 1)) };
        });

        localStorage.setItem(`tbaAlliances_${eventKey}`, JSON.stringify(data));
        draftHistory = [];
        saveDraftState({ alliances, currentAlliance: draftNumAlliances, currentRound: draftPicksPerAlliance });
        renderDraft();
        if (statusEl) statusEl.textContent = `Loaded ${data.length} alliance${data.length !== 1 ? 's' : ''} from TBA.`;
    } catch (err) {
        if (statusEl) statusEl.textContent = `Error: ${err.message}`;
    }
};

window.resetDraft = function () {
    draftHistory = [];
    localStorage.removeItem('mockDraftState');
    renderDraft();
};
window.draftUndo = function () {
    if (!draftHistory.length) return;
    saveDraftState(JSON.parse(draftHistory.pop()));
    renderDraft();
};
window.draftPick = function (teamNumber) {
    const tn = String(teamNumber);
    const state = loadDraftState() || freshDraftState();
    const N = draftNumAlliances;
    const P = draftPicksPerAlliance;
    if (state.currentAlliance >= N || state.currentAlliance < 0) return;
    if (buildDraftPickedSet(state.alliances).has(tn)) return;
    draftHistory.push(JSON.stringify(state));
    const a = state.alliances[state.currentAlliance];
    const pickIdx = state.currentRound - 1;
    if (!a.captain || a.picks[pickIdx] !== null) return;
    a.picks[pickIdx] = tn;

    const forward = (state.currentRound % 2 === 1);
    if (forward) {
        state.currentAlliance++;
        if (state.currentAlliance >= N) {
            if (state.currentRound >= P) {
                state.currentAlliance = N; // done
            } else {
                state.currentRound++;
                state.currentAlliance = N - 1; // start backward
            }
        } else if (state.currentRound === 1) {
            draftFillCaptain(state);
        }
    } else {
        state.currentAlliance--;
        if (state.currentAlliance < 0) {
            if (state.currentRound >= P) {
                state.currentAlliance = -1; // done
            } else {
                state.currentRound++;
                state.currentAlliance = 0; // start forward
                draftFillCaptain(state);
            }
        }
    }
    saveDraftState(state);
    renderDraft();
};

window.refreshLocalEPADebug = async function () {
    const el = document.getElementById('local-epa-debug-content');
    if (!el) return;
    el.innerHTML = `<div style="color:#64748b;font-size:0.85em;">Computing…</div>`;

    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    if (!eventKey) { el.innerHTML = `<div style="color:#64748b;font-size:0.85em;">No event key set.</div>`; return; }

    const [teams, matches, tbaTeamsDebug] = await Promise.all([
        db.teams.where('eventKey').equals(eventKey).toArray(),
        db.matches.where('eventKey').equals(eventKey).toArray(),
        db.tbaTeams.toArray(),
    ]);
    if (!teams.length) { el.innerHTML = `<div style="color:#64748b;font-size:0.85em;">No teams for ${eventKey}.</div>`; return; }

    // Mirror ignore maps from computeLocalEPA
    const dbGlobalIgnoredKeys = new Set(matches.filter(m => m.globallyIgnored).map(m => m.key));
    const dbTeamIgnoredKeys = {};
    for (const t of tbaTeamsDebug) {
        const keys = getTeamIgnoredKeys(t);
        if (keys.length) dbTeamIgnoredKeys[t.teamNumber] = new Set(keys);
    }

    // Partition: local vs statbotics (same logic as computeLocalEPA)
    const sbTeams = [], localTeams = [];
    for (const t of teams) {
        const sbEventMatches = (t.rawStatboticsData || [])
            .filter(m => m.event === eventKey && m.epa?.post)
            .sort((a, b) => (a.time || 0) - (b.time || 0));
        if (sbEventMatches.length > 0) {
            sbTeams.push({ ...t, _sbLastEPA: sbEventMatches[sbEventMatches.length - 1].epa.post });
        } else {
            localTeams.push(t);
        }
    }

    const played = matches
        .filter(m => (m.redScore ?? -1) >= 0 && (m.blueScore ?? -1) >= 0 && !dbGlobalIgnoredKeys.has(m.key))
        .sort((a, b) => (a.actualTime || a.predictedTime || 0) - (b.actualTime || b.predictedTime || 0));

    // Replay computation, capturing debug info per team per match
    const epaState = {};
    const debugLog = {};  // tn -> [{matchLabel, n, K, predAlliance, actual, errorPerTeam, delta}]

    for (const t of localTeams) {
        const careerN = (t.rawStatboticsData || []).filter(m => m.epa?.post).length;
        epaState[t.teamNumber] = {
            current: t.preEventEPA ?? t.currentEPA ?? 0,
            auto:    t.preEventAutoEPA ?? t.autoEPA ?? 0,
            endgame: t.preEventEndgameEPA ?? t.endgameEPA ?? 0,
            n: careerN,
            careerN,
            preEventEPA: t.preEventEPA ?? t.currentEPA ?? 0,
        };
        debugLog[t.teamNumber] = [];
    }
    const getE = tn => epaState[tn];

    for (const m of played) {
        const label = (!m.compLevel || m.compLevel === 'qm') ? `Q${m.matchNumber}` : `P${m.matchNumber}`;
        for (const [alliance, score, bd] of [
            [m.red  || [], m.redScore,  m.redBreakdown],
            [m.blue || [], m.blueScore, m.blueBreakdown],
        ]) {
            const members = alliance.map(t => String(t).replace(/^frc/i, ''))
                .filter(t => epaState[t]);
            if (!members.length) continue;
            const predTotal = members.reduce((s, t) => s + getE(t).current, 0);
            const N = members.length;
            for (const t of members) {
                if (dbTeamIgnoredKeys[parseInt(t)]?.has(m.key)) continue;
                const e = getE(t);
                e.n++;
                const prev = Math.min(0.5, Math.max(0.3, 0.5 - (0.2 / 6) * (e.n - 6)));
                const K = (2 / 3) * prev;
                const errorPerTeam = (score - predTotal) / N;
                const delta = K * errorPerTeam;
                debugLog[t].push({
                    label, n: e.n, K, predAlliance: predTotal, actual: score, errorPerTeam, delta,
                    epaBefore: e.current,
                });
                e.current += delta;
                const { auto: autoActual, endgame: endgameActual } = periodActuals(m.key, bd);
                if (autoActual    != null) e.auto    += K * (autoActual    - members.reduce((s, t2) => s + getE(t2).auto,    0)) / N;
                if (endgameActual != null) e.endgame += K * (endgameActual - members.reduce((s, t2) => s + getE(t2).endgame, 0)) / N;
            }
        }
    }

    const fmtNum = (v, d = 1) => v != null && isFinite(v) ? v.toFixed(d) : '—';
    const sign = v => v >= 0 ? `+${v.toFixed(2)}` : v.toFixed(2);
    const deltaColor = v => v > 1 ? '#4ade80' : v < -1 ? '#f87171' : '#94a3b8';

    const kBar = (K) => {
        const pct = Math.round((K / 0.333) * 100);
        const color = K >= 0.32 ? '#4ade80' : K >= 0.25 ? '#fbbf24' : '#f87171';
        return `<div style="display:inline-flex;align-items:center;gap:4px;">
            <div style="width:32px;height:7px;background:#1e293b;border-radius:3px;overflow:hidden;">
                <div style="width:${pct}%;height:100%;background:${color};border-radius:3px;"></div>
            </div>
            <span style="font-size:0.78em;color:${color};">${K.toFixed(3)}</span>
        </div>`;
    };

    const teamSections = localTeams.map(t => {
        const tn = t.teamNumber;
        const e  = epaState[tn];
        const log = debugLog[tn] || [];
        const finalEPA = e?.current ?? null;
        const preEPA   = e?.preEventEPA ?? null;
        const delta    = (finalEPA != null && preEPA != null) ? finalEPA - preEPA : null;
        const kValues  = log.map(r => r.K);
        const kMin = kValues.length ? Math.min(...kValues) : null;
        const kMax = kValues.length ? Math.max(...kValues) : null;
        const careerN  = e?.careerN ?? 0;

        const matchRows = log.map(r => `
            <tr style="border-bottom:1px solid #0f172a;">
                <td style="padding:4px 8px;color:#94a3b8;font-size:0.82em;">${r.label}</td>
                <td style="padding:4px 8px;text-align:right;color:#64748b;font-size:0.82em;">${r.n}</td>
                <td style="padding:4px 8px;">${kBar(r.K)}</td>
                <td style="padding:4px 8px;text-align:right;color:#94a3b8;font-size:0.82em;">${fmtNum(r.predAlliance)}</td>
                <td style="padding:4px 8px;text-align:right;color:#e2e8f0;font-size:0.82em;">${fmtNum(r.actual)}</td>
                <td style="padding:4px 8px;text-align:right;color:${deltaColor(r.errorPerTeam)};font-size:0.82em;">${sign(r.errorPerTeam)}</td>
                <td style="padding:4px 8px;text-align:right;font-size:0.82em;">
                    <span style="color:${deltaColor(r.delta)};">${sign(r.delta)}</span>
                    <span style="color:#334155;font-size:0.8em;margin-left:3px;">${fmtNum(r.epaBefore + r.delta)}</span>
                </td>
            </tr>`).join('');

        const kRangeStr = kValues.length === 0 ? '—'
            : kMin === kMax ? kMax.toFixed(3)
            : `${kMin.toFixed(3)} – ${kMax.toFixed(3)}`;

        return `
        <details style="background:#1e293b;border-radius:6px;margin-bottom:6px;border:1px solid #334155;overflow:hidden;">
            <summary style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:8px 12px;background:#162032;cursor:pointer;user-select:none;">
                <span style="color:#f1f5f9;font-weight:700;min-width:52px;">${tn}</span>
                <span style="color:#64748b;font-size:0.78em;">career N: ${careerN}</span>
                <span style="color:#64748b;font-size:0.78em;">${log.length} event match${log.length !== 1 ? 'es' : ''}</span>
                <span style="color:#64748b;font-size:0.78em;">K: ${kRangeStr}</span>
                <span style="margin-left:auto;display:flex;gap:10px;align-items:center;">
                    <span style="font-size:0.82em;color:#94a3b8;">Pre: ${fmtNum(preEPA)}</span>
                    <span style="font-size:0.82em;color:#60a5fa;font-weight:600;">Now: ${fmtNum(finalEPA)}</span>
                    ${delta != null ? `<span style="font-size:0.82em;color:${deltaColor(delta)};font-weight:600;">${sign(delta)}</span>` : ''}
                </span>
            </summary>
            ${log.length ? `
            <div style="overflow-x:auto;">
            <table style="border-collapse:collapse;width:100%;">
                <thead><tr style="color:#475569;font-size:0.75em;border-bottom:1px solid #334155;">
                    <th style="padding:4px 8px;text-align:left;">Match</th>
                    <th style="padding:4px 8px;text-align:right;">n</th>
                    <th style="padding:4px 8px;text-align:left;">K</th>
                    <th style="padding:4px 8px;text-align:right;">Pred</th>
                    <th style="padding:4px 8px;text-align:right;">Actual</th>
                    <th style="padding:4px 8px;text-align:right;">Err/team</th>
                    <th style="padding:4px 8px;text-align:right;">ΔEPA → new</th>
                </tr></thead>
                <tbody>${matchRows}</tbody>
            </table>
            </div>` : `<div style="padding:10px 12px;color:#475569;font-size:0.82em;">No scored matches yet.</div>`}
        </details>`;
    }).join('');

    const sbNote = sbTeams.length
        ? `<div style="color:#64748b;font-size:0.82em;margin-top:10px;padding:8px 12px;background:#0f172a;border-radius:6px;border:1px solid #1e293b;">
               ${sbTeams.length} team${sbTeams.length !== 1 ? 's' : ''} using Statbotics event data (not estimated locally):
               ${sbTeams.map(t => `<span style="color:#475569;">${t.teamNumber}</span>`).join(', ')}
           </div>`
        : '';

    const summary = `
        <div style="display:flex;gap:16px;flex-wrap:wrap;margin-bottom:14px;font-size:0.82em;color:#94a3b8;">
            <span>Local EPA: <strong style="color:#4ade80;">${localTeams.length} teams</strong></span>
            <span>Statbotics: <strong style="color:#60a5fa;">${sbTeams.length} teams</strong></span>
            <span>Played matches: <strong style="color:#e2e8f0;">${played.length}</strong></span>
        </div>`;

    el.innerHTML = summary
        + (localTeams.length ? teamSections : `<div style="color:#64748b;font-size:0.85em;">All teams have Statbotics event data — local estimation not active.</div>`)
        + sbNote;
};

window.refreshFusionDebug = async function () {
    const el = document.getElementById('fusion-debug-content');
    if (!el) return;
    el.innerHTML = `<div style="color:#64748b;font-size:0.85em;">Computing…</div>`;

    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    if (!eventKey) { el.innerHTML = `<div style="color:#64748b;font-size:0.85em;">No event key set.</div>`; return; }

    const [allTeamsArr, tbaTeamsArr, matchesArr] = await Promise.all([
        db.teams.where('eventKey').equals(eventKey).toArray(),
        db.tbaTeams.toArray(),
        db.matches.where('eventKey').equals(eventKey).toArray(),
    ]);
    if (!allTeamsArr.length && !tbaTeamsArr.length) {
        el.innerHTML = `<div style="color:#64748b;font-size:0.85em;">No data for ${eventKey}.</div>`; return;
    }

    const teamsMap = Object.fromEntries(allTeamsArr.map(t => [t.teamNumber, t]));
    const tbaMap   = Object.fromEntries(tbaTeamsArr.map(t => [t.teamNumber, t]));
    const played   = matchesArr.filter(m => (m.redScore ?? -1) >= 0);
    const { relResiduals } = wlCollectResiduals(played, tbaMap, teamsMap);
    const oprSigmaRel = wlStd(relResiduals);

    // Event-level summary
    const meanAbsRes = relResiduals.length
        ? (relResiduals.reduce((s, v) => s + Math.abs(v), 0) / relResiduals.length * 100).toFixed(1)
        : null;
    const eventSummary = `
        <div style="display:flex;gap:16px;flex-wrap:wrap;margin-bottom:14px;font-size:0.82em;color:#94a3b8;">
            <span>Residuals: <strong style="color:#e2e8f0;">${relResiduals.length}</strong></span>
            <span>OPR CV: <strong style="color:${isFinite(oprSigmaRel) ? '#4ade80' : '#f87171'};">${isFinite(oprSigmaRel) ? (oprSigmaRel * 100).toFixed(1) + '%' : '— (no data)'}</strong></span>
            ${meanAbsRes != null ? `<span>Mean |residual|: <strong style="color:#e2e8f0;">${meanAbsRes}%</strong></span>` : ''}
            <span>Played matches: <strong style="color:#e2e8f0;">${played.length}</strong></span>
        </div>`;

    // Collect all team numbers (union of EPA + OPR)
    const allTNs = new Set([
        ...allTeamsArr.map(t => t.teamNumber),
        ...tbaTeamsArr.map(t => t.teamNumber),
    ]);

    const rows = [...allTNs].map(tn => wlTeamFusionStats(tn, tbaMap, teamsMap, oprSigmaRel))
        .filter(r => r.fused != null)
        .sort((a, b) => (b.fused ?? 0) - (a.fused ?? 0));

    const fmtNum = (v, d = 1) => v != null ? v.toFixed(d) : '—';
    const bar = (pct) => {
        if (pct == null) return '—';
        const w = Math.round(pct);
        const color = pct >= 60 ? '#4ade80' : pct >= 25 ? '#fbbf24' : '#60a5fa';
        return `<div style="display:flex;align-items:center;gap:5px;">
            <div style="flex:1;height:8px;background:#1e293b;border-radius:4px;overflow:hidden;min-width:40px;">
                <div style="width:${w}%;height:100%;background:${color};border-radius:4px;"></div>
            </div>
            <span style="font-size:0.78em;color:#94a3b8;min-width:28px;text-align:right;">${w}%</span>
        </div>`;
    };

    const th = (label, title = '') =>
        `<th title="${title}" style="padding:5px 8px;text-align:right;color:#475569;font-size:0.75em;font-weight:600;white-space:nowrap;border-bottom:1px solid #334155;">${label}</th>`;
    const thL = (label) =>
        `<th style="padding:5px 8px;text-align:left;color:#475569;font-size:0.75em;font-weight:600;border-bottom:1px solid #334155;">${label}</th>`;
    const td = (v, color = '#cbd5e1') =>
        `<td style="padding:5px 8px;text-align:right;color:${color};font-size:0.82em;white-space:nowrap;">${v}</td>`;
    const tdL = (v) =>
        `<td style="padding:5px 8px;text-align:left;font-size:0.82em;">${v}</td>`;

    const tableRows = rows.map(r => {
        const adjBadge = r.hasAdj ? `<span style="font-size:0.7em;color:#fbbf24;margin-left:3px;">ADJ</span>` : '';
        const sigmaEpaStr = r.sigmaEpa != null
            ? `${fmtNum(r.sigmaEpa)} <span style="color:#475569;font-size:0.75em;">(${fmtNum(r.sigmaEpaEst)}/${fmtNum(r.sigmaEpaGen)})</span>`
            : '—';
        const sigmaOprStr = isFinite(r.sigmaOpr) ? fmtNum(r.sigmaOpr) : '<span style="color:#475569;">∞</span>';
        return `<tr style="border-bottom:1px solid #0f172a;">
            ${tdL(`<span style="color:#f1f5f9;font-weight:600;">${r.tn}</span>${adjBadge}`)}
            ${td(fmtNum(r.epa))}
            ${td(sigmaEpaStr, '#94a3b8')}
            ${td(fmtNum(r.opr))}
            ${td(sigmaOprStr, '#94a3b8')}
            ${td(`<strong style="color:#60a5fa;">${fmtNum(r.fused)}</strong>`)}
            <td style="padding:5px 8px;min-width:90px;">${bar(r.oprWeightPct)}</td>
        </tr>`;
    }).join('');

    el.innerHTML = eventSummary + `
        <div style="overflow-x:auto;">
        <table style="border-collapse:collapse;width:100%;font-size:0.85em;">
            <thead><tr>
                ${thL('Team')}
                ${th('EPA', 'Statbotics current EPA')}
                ${th('σ_EPA (est/gen)', 'EPA uncertainty: √(σ_est² + σ_gen²). est = SD/√matchCount, gen = 12% floor')}
                ${th('OPR', 'TBA OPR (or adjusted OPR if active)')}
                ${th('σ_OPR', 'OPR uncertainty: OPR × CV(relResiduals). ∞ = no event residuals yet')}
                ${th('Fused', 'Inverse-variance weighted estimate')}
                ${th('OPR wt', 'OPR share of total weight')}
            </tr></thead>
            <tbody>${tableRows}</tbody>
        </table>
        </div>
        <p style="color:#334155;font-size:0.75em;margin-top:10px;line-height:1.5;">
            σ_EPA = √(σ_est² + σ_gen²) where σ_est = SD/√N and σ_gen = 12% EPA.
            σ_OPR = CV × |OPR| where CV = std(relative residuals on played matches).
            Weight = 1/σ². OPR wt% = 0 pre-event, grows as residuals accumulate.
        </p>`;
};

async function renderDevTab() {
    const el = document.getElementById('tools-tab-dev');
    if (!el) return;
    el.innerHTML = `<div style="color:#94a3b8;padding:12px;">Loading…</div>`;
    const eventKey = (document.getElementById('eventKeyInput')?.value ?? '').trim().toLowerCase();
    const sources = [];

    const teams    = await db.teams.toArray();
    const tbaTeams = await db.tbaTeams.toArray();
    const matches  = await db.matches.toArray();
    if (teams.length)    sources.push({ name: `db.teams (${teams.length} records)`,    ex: teams[0] });
    if (tbaTeams.length) sources.push({ name: `db.tbaTeams (${tbaTeams.length} records)`, ex: tbaTeams[0] });
    if (matches.length)  sources.push({ name: `db.matches (${matches.length} records)`,  ex: matches[0] });

    if (eventKey) {
        for (const [lsKey, label] of [
            [`scoutingData_${eventKey}`, 'Scouting data'],
            [`pitData_${eventKey}`, 'Pit data'],
        ]) {
            try {
                const rows = JSON.parse(localStorage.getItem(lsKey) ?? 'null');
                if (Array.isArray(rows) && rows.length) sources.push({ name: `${label} (${rows.length} rows)`, ex: rows[0] });
            } catch {}
        }
    }

    const renderValue = (v, depth = 0) => {
        if (v == null) return '<span style="color:#475569;">—</span>';
        if (typeof v !== 'object') return `<span style="color:#64748b;">${String(v)}</span>`;
        const entries = Object.entries(v);
        if (!entries.length) return '<span style="color:#475569;">{}</span>';
        const preview = JSON.stringify(v);
        const short = preview.length <= 60 ? `<span style="color:#475569;font-size:0.9em;">${preview}</span>` : `<span style="color:#475569;font-size:0.9em;">${preview.slice(0, 60)}…</span>`;
        const indent = 4 + depth * 4;
        const inner = entries.map(([k2, v2]) => `
            <tr style="border-bottom:1px solid #0a0f1a;">
                <td style="padding:2px 8px 2px ${indent}px;color:#64748b;white-space:nowrap;font-size:13px;">${k2}</td>
                <td style="padding:2px 8px;font-size:13px;font-family:monospace;word-break:break-all;max-width:340px;">${renderValue(v2, depth + 1)}</td>
            </tr>`).join('');
        return `<details style="display:inline-block;max-width:100%;">
            <summary style="cursor:pointer;color:#475569;font-size:0.85em;list-style:none;white-space:nowrap;">▶ ${short}</summary>
            <table style="border-collapse:collapse;width:100%;background:#040810;">${inner}</table>
        </details>`;
    };
    const renderSource = ({ name, ex }) => {
        const rows = Object.entries(ex).map(([k, v]) => `
            <tr style="border-bottom:1px solid #0f172a;">
                <td style="padding:3px 8px;color:#94a3b8;white-space:nowrap;font-size:14px;">${k}</td>
                <td style="padding:3px 8px;font-size:14px;font-family:monospace;word-break:break-all;max-width:360px;">${renderValue(v)}</td>
            </tr>`).join('');
        return `<details style="margin-bottom:8px;border:1px solid #1e293b;border-radius:6px;overflow:hidden;">
            <summary style="cursor:pointer;color:#e2e8f0;font-weight:600;padding:8px 12px;background:#0f172a;font-size:0.9em;">
                ${name}
            </summary>
            <div style="overflow-x:auto;">
                <table style="border-collapse:collapse;min-width:320px;background:#080d16;">${rows}</table>
            </div>
        </details>`;
    };

    const fieldExplorerHtml = `
        <details style="margin-bottom:16px;border:1px solid #1e293b;border-radius:8px;overflow:hidden;">
            <summary style="cursor:pointer;color:#e2e8f0;font-weight:700;padding:10px 14px;background:#0f172a;font-size:1em;letter-spacing:0.02em;">
                Field Explorer
            </summary>
            <div style="padding:10px;">
                ${sources.length ? sources.map(renderSource).join('') : '<div style="color:#64748b;padding:4px 0;">No data loaded yet. Sync data first.</div>'}
            </div>
        </details>`;

    const tmInputId  = 'devTimeMachineInput';
    const tmStatusId = 'devTimeMachineStatus';
    const timeMachineHtml = `
        <details open style="border:1px solid #1e293b;border-radius:8px;overflow:hidden;">
            <summary style="cursor:pointer;color:#e2e8f0;font-weight:700;padding:10px 14px;background:#0f172a;font-size:1em;letter-spacing:0.02em;">
                Time Machine
            </summary>
            <div style="padding:14px;">
                <p style="color:#94a3b8;font-size:0.85em;margin:0 0 12px;line-height:1.6;">
                    Roll data back to the state after a specific qual match completed.
                    Scrubs scores and breakdowns for later matches from TBA, filters Statbotics
                    match history, and trims scouting entries. The schedule stays intact.
                    <strong style="color:#fbbf24;">You will need to re-sync all sources afterward.</strong>
                </p>
                <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                    <label style="color:#94a3b8;font-size:0.85em;">After qual match #</label>
                    <input id="${tmInputId}" type="number" min="1" step="1" placeholder="e.g. 12"
                        style="width:80px;padding:4px 8px;background:#0f172a;border:1px solid #334155;color:#f8fafc;border-radius:4px;font-size:0.9em;">
                    <button onclick="applyTimeMachineSnapshot()"
                        style="padding:5px 14px;background:#334155;color:#f8fafc;border:1px solid #475569;border-radius:5px;cursor:pointer;font-size:0.85em;font-weight:600;">
                        Roll back
                    </button>
                </div>
                <div id="${tmStatusId}" style="margin-top:10px;font-size:0.82em;color:#64748b;"></div>
            </div>
        </details>`;

    const wlControlsHtml = `
        <details style="margin-bottom:16px;border:1px solid #1e293b;border-radius:8px;overflow:hidden;" open>
            <summary style="cursor:pointer;color:#e2e8f0;font-weight:700;padding:10px 14px;background:#0f172a;font-size:1em;letter-spacing:0.02em;">
                Watch List Settings
            </summary>
            <div style="padding:10px 14px;" id="dev-wl-controls-content">
                ${state.wlDetailCache
                    ? buildWLControlsHTML(
                        (document.getElementById('eventKeyInput')?.value ?? '').trim().toLowerCase(),
                        state.wlDetailCache.effectiveThresholds,
                        state.wlDetailCache.allMatches.length)
                    : '<div style="color:#64748b;font-size:0.85em;">Open the Watch List tab first to load settings.</div>'}
            </div>
        </details>`;

    const calibrationHtml = `
        <details style="margin-bottom:16px;border:1px solid #1e293b;border-radius:8px;overflow:hidden;">
            <summary style="cursor:pointer;color:#e2e8f0;font-weight:700;padding:10px 14px;background:#0f172a;font-size:1em;letter-spacing:0.02em;">
                Watch List — Model Calibration
            </summary>
            <div style="padding:14px;">
                <p style="color:#94a3b8;font-size:0.85em;line-height:1.6;margin:0 0 14px;">
                    Tests the simulation model against the current event's played matches.
                    Each match is predicted using only data from preceding matches — exactly as the model sees it live.
                    Results show how well the predicted probabilities are calibrated against actual outcomes.
                </p>
                <div style="display:flex;gap:8px;align-items:center;margin-bottom:10px;flex-wrap:wrap;">
                    <label style="color:#94a3b8;font-size:0.84em;white-space:nowrap;font-weight:600;">Event keys</label>
                    <input id="bt-event-keys" type="text" value="${eventKey}"
                        placeholder="e.g. 2026necmp1, 2026mane"
                        style="flex:1;min-width:180px;background:#0f172a;border:1px solid #334155;border-radius:5px;color:#f1f5f9;padding:6px 10px;font-size:0.83em;">
                    <button onclick="runBacktest()" style="background:#1e3a5f;color:#93c5fd;border:1px solid #2563eb;border-radius:6px;padding:6px 16px;font-size:0.85em;font-weight:600;cursor:pointer;white-space:nowrap;">
                        Run Backtest
                    </button>
                </div>
                <p style="color:#475569;font-size:0.79em;margin:-2px 0 12px;line-height:1.5;">
                    Comma-separated. Other events are fetched from TBA + Statbotics and cached for the session.
                </p>
                <div id="algo-backtest-results"></div>
            </div>
        </details>`;

    // ── Quip Tier Breakdown ─────────────────────────────────────────────────
    const quipsEnabled = localStorage.getItem('quipsEnabled') === 'true';
    let quipTierHtml = `<label style="display:flex;align-items:center;gap:7px;font-size:0.8em;color:#475569;cursor:pointer;margin-bottom:14px;">
        <input type="checkbox" onchange="toggleQuipsEnabled()" ${quipsEnabled ? 'checked' : ''} style="cursor:pointer;accent-color:#4ade80;">
        Show team quips
    </label>`;
    if (quipsEnabled) {
        const eventTeams = eventKey ? await db.teams.where('eventKey').equals(eventKey).toArray() : [];
        if (eventTeams.length > 0) {
            const fusedCache = (() => { try { return JSON.parse(localStorage.getItem(`scoutingFusedStats_${eventKey}`)); } catch { return null; } })();
            const gameConfig = getGameConfig(eventKey);
            const getEPA = t => {
                const fr = fusedCache?.teams?.[String(t.teamNumber)];
                if (fr?.available && gameConfig?.computeFusedEPABreakdown) {
                    return gameConfig.computeFusedEPABreakdown(fr.stats).total;
                }
                return t.currentEPA ?? 0;
            };
            const epas = eventTeams.map(getEPA);
            const logMin = Math.log(Math.max(Math.min(...epas), 0.1));
            const logMax = Math.log(Math.max(Math.max(...epas), 0.1));
            const getLogFrac = t => logMax > logMin
                ? Math.max(0, Math.min(1, (Math.log(Math.max(getEPA(t), 0.1)) - logMin) / (logMax - logMin)))
                : 0.5;

            // Count teams per tier and collect their numbers
            const tierBuckets = Object.fromEntries(QUIP_TIERS.map(({ name }) => [name, []]));
            for (const t of eventTeams) {
                const tier = logFractionToTier(getLogFrac(t));
                tierBuckets[tier].push({ tn: t.teamNumber, frac: getLogFrac(t) });
            }

            const tierColors = { Elite: '#f59e0b', S: '#4ade80', A: '#a78bfa', B: '#60a5fa', C: '#94a3b8' };
            const rows = QUIP_TIERS.map(({ name, min }, i) => {
                const next = QUIP_TIERS[i - 1];
                const range = next ? `${(min * 100).toFixed(0)}–${(next.min * 100).toFixed(0)}%` : `${(min * 100).toFixed(0)}–100%`;
                const bucket = tierBuckets[name] ?? [];
                bucket.sort((a, b) => b.frac - a.frac);
                const chips = bucket.map(({ tn, frac }) =>
                    `<span style="display:inline-block;padding:1px 6px;border-radius:10px;background:${tierColors[name]}22;border:1px solid ${tierColors[name]}55;color:${tierColors[name]};font-size:0.75em;margin:1px;">${tn} <span style="opacity:0.6;">${(frac * 100).toFixed(1)}%</span></span>`
                ).join('');
                return `<tr style="border-bottom:1px solid #1e293b;">
                    <td style="padding:5px 8px;font-weight:700;color:${tierColors[name]};">${name}</td>
                    <td style="padding:5px 8px;color:#64748b;font-size:0.82em;">${range}</td>
                    <td style="padding:5px 8px;text-align:center;color:#e2e8f0;font-weight:600;">${bucket.length}</td>
                    <td style="padding:5px 8px;">${chips}</td>
                </tr>`;
            }).join('');

            quipTierHtml += `
            <details style="margin-bottom:16px;border:1px solid #1e293b;border-radius:8px;overflow:hidden;">
                <summary style="cursor:pointer;color:#e2e8f0;font-weight:700;padding:10px 14px;background:#0f172a;font-size:1em;letter-spacing:0.02em;">
                    Quip Tier Breakdown <span style="color:#475569;font-weight:400;font-size:0.85em;margin-left:8px;">${eventTeams.length} teams · ${eventKey}</span>
                </summary>
                <div style="padding:10px;overflow-x:auto;">
                    <table style="border-collapse:collapse;width:100%;font-size:0.85em;">
                        <thead><tr style="color:#475569;font-size:0.78em;border-bottom:1px solid #334155;">
                            <th style="padding:4px 8px;text-align:left;">Tier</th>
                            <th style="padding:4px 8px;text-align:left;">Log-fraction range</th>
                            <th style="padding:4px 8px;text-align:center;">Count</th>
                            <th style="padding:4px 8px;text-align:left;">Teams (fraction)</th>
                        </tr></thead>
                        <tbody>${rows}</tbody>
                    </table>
                </div>
            </details>`;
        }
    }

    // ── Stream Seek Test ────────────────────────────────────────────────────
    let streamSeekStreams = [];
    try {
        streamSeekStreams = JSON.parse(localStorage.getItem(`webcasts_${eventKey}`) || '[]')
            .filter(w => w.type === 'youtube' && w.startTimestamp)
            .sort((a, b) => a.startTimestamp - b.startTimestamp);
    } catch {}

    const streamSeekTestHtml = `
        <details style="margin-bottom:16px;border:1px solid #1e293b;border-radius:8px;overflow:hidden;">
            <summary style="cursor:pointer;color:#e2e8f0;font-weight:700;padding:10px 14px;background:#0f172a;font-size:1em;letter-spacing:0.02em;">
                Stream Seek Test
            </summary>
            <div style="padding:14px;">
                <p style="color:#94a3b8;font-size:0.85em;margin:0 0 10px;line-height:1.6;">
                    Sets Match 1's <code style="color:#93c5fd;">actualTime</code> to N minutes after the matching stream starts.
                    The stream is selected by date — large N values will cross into the next day's stream automatically.
                    Open Match 1 afterward to verify the embed seeks to the right spot.
                </p>
                ${streamSeekStreams.length
                    ? `<div style="margin-bottom:12px;">${streamSeekStreams.map(s => {
                        const startLocal = new Date(s.startTimestamp * 1000).toLocaleString();
                        return `<div style="color:#64748b;font-size:0.82em;margin-bottom:2px;">📺 ${s.date} — started ${startLocal}</div>`;
                    }).join('')}</div>`
                    : `<div style="color:#64748b;font-size:0.82em;margin-bottom:12px;">No stream start times — sync schedule with <code style="color:#93c5fd;">VITE_YOUTUBE_KEY</code> set.</div>`
                }
                <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                    <label style="color:#94a3b8;font-size:0.85em;">Minutes into stream</label>
                    <input id="dev-stream-minutes" type="number" min="0" step="1" value="30"
                        style="width:80px;padding:4px 8px;background:#0f172a;border:1px solid #334155;color:#f8fafc;border-radius:4px;font-size:0.9em;">
                    <button onclick="devApplyStreamSeekTest()"
                        style="padding:5px 14px;background:#1e3a5f;color:#93c5fd;border:1px solid #2563eb;border-radius:5px;cursor:pointer;font-size:0.85em;font-weight:600;">
                        Apply
                    </button>
                    <button onclick="devResetStreamSeekTest()"
                        style="padding:5px 14px;background:#334155;color:#f8fafc;border:1px solid #475569;border-radius:5px;cursor:pointer;font-size:0.85em;font-weight:600;">
                        Reset
                    </button>
                </div>
                <div id="dev-stream-status" style="margin-top:10px;font-size:0.82em;color:#64748b;"></div>
            </div>
        </details>`;

    // ── Notification Tester ──────────────────────────────────────────────────
    const notifPerm = ('Notification' in window) ? Notification.permission : 'unsupported';
    const permColor = { granted: '#4ade80', denied: '#f87171', default: '#fbbf24', unsupported: '#64748b' }[notifPerm] ?? '#64748b';
    const notifTesterHtml = `
        <details style="margin-bottom:16px;border:1px solid #1e293b;border-radius:8px;overflow:hidden;">
            <summary style="cursor:pointer;color:#e2e8f0;font-weight:700;padding:10px 14px;background:#0f172a;font-size:1em;letter-spacing:0.02em;">
                Notification Tester
            </summary>
            <div style="padding:14px;">
                <div style="display:flex;align-items:center;gap:8px;margin-bottom:12px;">
                    <span style="font-size:0.82em;color:#64748b;">Permission:</span>
                    <span style="font-size:0.82em;font-weight:700;color:${permColor};">${notifPerm}</span>
                    ${notifPerm === 'default' ? `<button onclick="Notification.requestPermission().then(()=>renderDevTab())"
                        style="margin-left:6px;padding:3px 10px;background:#1e3a5f;color:#93c5fd;border:1px solid #2563eb;border-radius:5px;cursor:pointer;font-size:0.8em;">
                        Request
                    </button>` : ''}
                </div>
                <p style="color:#94a3b8;font-size:0.82em;margin:0 0 12px;line-height:1.5;">
                    Fires a notification directly, bypassing the enabled toggle. Use this to verify permission and OS delivery.
                </p>
                <div style="display:flex;gap:8px;flex-wrap:wrap;">
                    <button onclick="devTestNotif('warn')"
                        style="padding:5px 14px;background:#1e3a5f;color:#93c5fd;border:1px solid #2563eb;border-radius:5px;cursor:pointer;font-size:0.85em;font-weight:600;">
                        Test: Match Warning
                    </button>
                    <button onclick="devTestNotif('score')"
                        style="padding:5px 14px;background:#1e3a5f;color:#93c5fd;border:1px solid #2563eb;border-radius:5px;cursor:pointer;font-size:0.85em;font-weight:600;">
                        Test: Score Posted
                    </button>
                    <button onclick="devTestNotif('title')"
                        style="padding:5px 14px;background:#334155;color:#f8fafc;border:1px solid #475569;border-radius:5px;cursor:pointer;font-size:0.85em;font-weight:600;">
                        Test: Tab Title
                    </button>
                </div>
                <div id="dev-notif-status" style="margin-top:10px;font-size:0.82em;color:#64748b;"></div>
            </div>
        </details>`;

    const fusionDebugHtml = `
        <details style="margin-bottom:16px;border:1px solid #1e293b;border-radius:8px;overflow:hidden;"
                 ontoggle="if(this.open) refreshFusionDebug()">
            <summary style="cursor:pointer;color:#e2e8f0;font-weight:700;padding:10px 14px;background:#0f172a;font-size:1em;letter-spacing:0.02em;">
                EPA/OPR Fusion Debug
                <span style="color:#475569;font-weight:400;font-size:0.82em;margin-left:8px;">per-team σ &amp; weights</span>
            </summary>
            <div id="fusion-debug-content" style="padding:14px;">
                <div style="color:#64748b;font-size:0.85em;">Expand to compute.</div>
            </div>
        </details>`;

    const localEPADebugHtml = `
        <details style="margin-bottom:16px;border:1px solid #1e293b;border-radius:8px;overflow:hidden;"
                 ontoggle="if(this.open) refreshLocalEPADebug()">
            <summary style="cursor:pointer;color:#e2e8f0;font-weight:700;padding:10px 14px;background:#0f172a;font-size:1em;letter-spacing:0.02em;">
                Local EPA Gain Debug
                <span style="color:#475569;font-weight:400;font-size:0.82em;margin-left:8px;">K per match · error · ΔEPA</span>
            </summary>
            <div id="local-epa-debug-content" style="padding:14px;">
                <div style="color:#64748b;font-size:0.85em;">Expand to compute.</div>
            </div>
        </details>`;

    el.innerHTML = `<div style="padding:12px;">${quipTierHtml}${wlControlsHtml}${fusionDebugHtml}${localEPADebugHtml}${calibrationHtml}${notifTesterHtml}${streamSeekTestHtml}${fieldExplorerHtml}${timeMachineHtml}</div>`;
}

window.devTestNotif = function (type) {
    const statusEl = document.getElementById('dev-notif-status');
    const perm = ('Notification' in window) ? Notification.permission : 'unsupported';

    if (perm === 'unsupported') {
        if (statusEl) statusEl.textContent = 'Notifications are not supported in this browser.';
        return;
    }
    if (perm !== 'granted') {
        if (statusEl) statusEl.textContent = 'Permission not granted — click Request above first.';
        return;
    }

    if (type === 'title') {
        document.title = '🔔 Test notification — 1768 Scouting';
        if (statusEl) statusEl.textContent = 'Tab title updated. Switch to another tab and back to see it reset.';
        return;
    }

    let title, body, tag;
    if (type === 'warn') {
        title = 'QM 12 in ~3 min';
        body  = '254, 1114, 1678 vs 2056, 118, 148';
        tag   = 'dev-warn-test';
    } else {
        title = 'QM 12 scored — Red wins';
        body  = '72–41 · Red: 254, 1114, 1678 · Blue: 2056, 118, 148';
        tag   = 'dev-score-test';
    }

    new Notification(title, { body, tag, icon: '/favicon.ico' });
    if (statusEl) statusEl.textContent = `Fired: "${title}"`;
};

window.devApplyStreamSeekTest = async function () {
    const statusEl = document.getElementById('dev-stream-status');
    const minutes = parseFloat(document.getElementById('dev-stream-minutes')?.value ?? '');
    if (isNaN(minutes) || minutes < 0) { statusEl.textContent = 'Enter a valid number of minutes (≥ 0).'; return; }

    const eventKey = (document.getElementById('eventKeyInput')?.value ?? '').trim().toLowerCase();
    let webcasts = [];
    try { webcasts = JSON.parse(localStorage.getItem(`webcasts_${eventKey}`) || '[]'); } catch {}

    const streams = webcasts
        .filter(w => w.type === 'youtube' && w.startTimestamp)
        .sort((a, b) => a.startTimestamp - b.startTimestamp);
    if (!streams.length) { statusEl.textContent = 'No stream start times — sync schedule with VITE_YOUTUBE_KEY set.'; return; }

    const offsetSecs = Math.round(minutes * 60);
    // Pick the stream whose date still contains the offset time; fall back to last stream.
    const chosenStream = streams.find(s =>
        new Date((s.startTimestamp + offsetSecs) * 1000).toISOString().slice(0, 10) === s.date
    ) ?? streams[streams.length - 1];

    const testActualTime = chosenStream.startTimestamp + offsetSecs;

    const allMatches = await db.matches.toArray();
    if (!allMatches.length) { statusEl.textContent = 'No matches in DB — sync schedule first.'; return; }
    allMatches.sort((a, b) => a.matchNumber - b.matchNumber);
    const firstMatch = allMatches[0];
    await db.matches.update(firstMatch.key, { actualTime: testActualTime });

    const seekMins = Math.floor(offsetSecs / 60);
    const seekSecs = String(offsetSecs % 60).padStart(2, '0');
    statusEl.innerHTML = `Match ${firstMatch.matchNumber} → ${new Date(testActualTime * 1000).toLocaleString()} · stream: ${chosenStream.date} · offset: ${seekMins}m${seekSecs}s. <a href="#" onclick="viewMatchDetail('${firstMatch.key}');return false;" style="color:#60a5fa;text-decoration:none;">Open match →</a>`;
};

window.devResetStreamSeekTest = async function () {
    const statusEl = document.getElementById('dev-stream-status');
    const allMatches = await db.matches.toArray();
    if (!allMatches.length) { if (statusEl) statusEl.textContent = 'No matches in DB.'; return; }
    allMatches.sort((a, b) => a.matchNumber - b.matchNumber);
    const firstMatch = allMatches[0];
    await db.matches.update(firstMatch.key, { actualTime: null });
    if (statusEl) statusEl.textContent = `Match ${firstMatch.matchNumber} actualTime cleared. Re-sync schedule to fully restore.`;
};

window.applyTimeMachineSnapshot = async function () {
    const statusEl = document.getElementById('devTimeMachineStatus');
    const inputEl  = document.getElementById('devTimeMachineInput');
    const cutoff   = parseInt(inputEl?.value ?? '');
    if (isNaN(cutoff) || cutoff < 0) {
        if (statusEl) statusEl.innerHTML = '<span style="color:#f87171;">Enter a valid match number (≥ 0).</span>';
        return;
    }
    const eventKey = (document.getElementById('eventKeyInput')?.value ?? '').trim().toLowerCase();
    if (!eventKey) {
        if (statusEl) statusEl.innerHTML = '<span style="color:#f87171;">Set an event key first.</span>';
        return;
    }
    if (statusEl) statusEl.innerHTML = '<span style="color:#94a3b8;">Applying…</span>';

    let matchesReset = 0, teamsUpdated = 0, scoutRows = 0, timesUpdated = 0;

    // ── 1. Roll back db.matches: erase scores for qual matches > cutoff ──────
    const allMatches = await db.matches.toArray();
    const sortedAll  = [...allMatches].sort((a, b) => (a.matchNumber ?? 0) - (b.matchNumber ?? 0));

    for (const m of allMatches) {
        if ((m.matchNumber ?? 0) > cutoff && (m.redScore ?? -1) >= 0) {
            await db.matches.update(m.key, { redScore: -1, blueScore: -1, redBreakdown: null, blueBreakdown: null });
            matchesReset++;
        }
    }

    // ── 2. Set future predictedTime on post-cutoff matches ────────────────────
    const playedSorted = sortedAll.filter(m => (m.matchNumber ?? 0) <= cutoff && (m.redScore ?? -1) >= 0);
    const postCutoff   = sortedAll.filter(m => (m.matchNumber ?? 0) > cutoff);
    if (postCutoff.length) {
        let gap = 480;
        if (playedSorted.length >= 2) {
            const last = playedSorted[playedSorted.length - 1];
            const prev = playedSorted[playedSorted.length - 2];
            const tLast = last.predictedTime ?? last.time;
            const tPrev = prev.predictedTime ?? prev.time;
            if (tLast && tPrev && tLast > tPrev) gap = Math.max(300, Math.min(900, tLast - tPrev));
        }
        // Always anchor to real now so countdowns show positive values regardless of when the event was
        let t = Math.floor(Date.now() / 1000) + gap;
        for (const m of postCutoff) {
            await db.matches.update(m.key, { predictedTime: t });
            t += gap;
            timesUpdated++;
        }
    }

    // ── 3. Roll back db.teams: filter rawStatboticsData for this event ────────
    const allTeams = await db.teams.toArray();
    for (const team of allTeams) {
        const raw = team.rawStatboticsData ?? [];
        const filtered = raw.filter(m => {
            if (!m.match?.startsWith(eventKey + '_qm')) return true;
            const n = parseInt(m.match.slice(eventKey.length + 3));
            return isNaN(n) || n <= cutoff;
        });
        if (filtered.length === raw.length) continue;
        const played = filtered.filter(m => m.event === eventKey && m.epa?.post != null);
        const latestEPA = played.length ? played[played.length - 1].epa.post : team.currentEPA;
        await db.teams.update(team.teamNumber, { rawStatboticsData: filtered, currentEPA: latestEPA });
        teamsUpdated++;
    }

    // ── 4. Roll back scouting localStorage data (trim by match number) ────────
    try {
        const lsKey = `scoutingData_${eventKey}`;
        const rows = JSON.parse(localStorage.getItem(lsKey) ?? 'null');
        if (Array.isArray(rows)) {
            const before = rows.length;
            const kept = rows.filter(r => (r.matchNumber ?? 0) <= cutoff);
            scoutRows = before - kept.length;
            localStorage.setItem(lsKey, JSON.stringify(kept));
        }
    } catch {}

    // ── 5. Clear all event-scoped sync-state localStorage keys ───────────────
    for (const key of [
        `pitData_${eventKey}`,
        `tbaAlliances_${eventKey}`,
        `scoutingFusedStats_${eventKey}`,
        `archiveCoverage_${eventKey}`,
        `wlPreEventSnapshot_${eventKey}`,
    ]) localStorage.removeItem(key);
    // Draft state (not scoped to event but reflects post-draft selections)
    localStorage.removeItem('realDraftState');

    // ── 6. Reset module-level caches and dirty flags ──────────────────────────
    state.wlDetailCache       = null;
    state.wlPreEventCache     = null;
    state.watchListDirty      = true;
    state.wlMatchesRenderedFor = null;

    const parts = [
        `reset ${matchesReset} match score${matchesReset !== 1 ? 's' : ''}`,
        `set ${timesUpdated} future timestamp${timesUpdated !== 1 ? 's' : ''}`,
        `updated ${teamsUpdated} team${teamsUpdated !== 1 ? 's' : ''} in Statbotics history`,
        scoutRows ? `removed ${scoutRows} scouting row${scoutRows !== 1 ? 's' : ''}` : null,
    ].filter(Boolean).join(', ');
    if (statusEl) statusEl.innerHTML =
        `<span style="color:#4ade80;">✓ Done — ${parts}. ` +
        `Re-sync OPR, TBA Matches, and Statbotics to restore live data.</span>`;

    // Re-render the schedule so data-predicted-time attributes reflect the new timestamps
    await window.displaySchedule();
};

async function renderAlliancesTab() {
    const el = document.getElementById('tools-tab-alliances');
    if (!el) return;
    el.innerHTML = `<div style="color:#94a3b8;padding:12px;">Loading…</div>`;

    const eventKey = (document.getElementById('eventKeyInput')?.value ?? '').trim().toLowerCase();
    const gameConfig = eventKey ? getGameConfig(eventKey) : null;
    if (!gameConfig) {
        el.innerHTML = `<div style="color:#64748b;padding:12px;">Set an event key first.</div>`;
        return;
    }

    const [allTeamsArr, tbaTeamsArr, matchesArr] = await Promise.all([
        db.teams.toArray(), db.tbaTeams.toArray(), db.matches.toArray()
    ]);
    const teamsMap = Object.fromEntries(allTeamsArr.map(t => [t.teamNumber, t]));
    const tbaMap   = Object.fromEntries(tbaTeamsArr.map(t => [t.teamNumber, t]));
    const playedMatches = matchesArr.filter(m => (m.redScore ?? -1) >= 0);
    const { relResiduals, diffResiduals } = wlCollectResiduals(playedMatches, tbaMap, teamsMap);
    const oprSigmaRel = wlStd(relResiduals);
    const avg = allTeamsArr.reduce((s, t) => s + (t.currentEPA ?? 0), 0) / (allTeamsArr.length || 1);
    const effectiveThresholds = getEffectiveThresholds(gameConfig, eventKey);

    // Load alliance data: prefer TBA alliances, fall back to draft state
    let alliances = null;
    let source = '';
    const tbaRaw = localStorage.getItem(`tbaAlliances_${eventKey}`);
    if (tbaRaw) {
        try {
            alliances = JSON.parse(tbaRaw).map((a, i) => ({
                num: i + 1,
                teams: (a.picks ?? []).slice(0, 3).map(p => parseInt(p.replace('frc', ''))).filter(Boolean),
            }));
            source = 'TBA Alliances';
        } catch {}
    }
    if (!alliances) {
        const draft = loadDraftState();
        if (draft?.alliances) {
            alliances = draft.alliances.map((a, i) => ({
                num: i + 1,
                teams: [a.captain, a.pick1, a.pick2].filter(Boolean).map(Number),
            })).filter(a => a.teams.length > 0);
            source = 'Draft';
        }
    }
    if (!alliances || !alliances.length) {
        el.innerHTML = `<div style="color:#64748b;padding:12px;">
            No alliance data found. Load TBA alliances (Draft → Real Alliances → Load from TBA) or build a mock draft first.
        </div>`;
        return;
    }

    // Compute scores for all alliances first (needed for color coding and win%)
    const allianceData = alliances.map(({ num, teams }) => {
        const score    = wlAlliancePredictedScore(teams, tbaMap, teamsMap, avg, oprSigmaRel);
        const sigmaRel = wlAllianceSigmaRel(teams, teamsMap, score);
        const sigma    = sigmaRel * score;
        return { num, teams, score, sigma };
    });

    // Expected average across all alliances (for color coding like draft tab)
    const expectedAvg = allianceData.reduce((s, a) => s + a.score, 0) / (allianceData.length || 1);

    // Find which alliance (if any) contains 1768
    const ownAlliance = allianceData.find(a => a.teams.map(String).includes(OWN_TEAM));

    const winPctHeader = ownAlliance
        ? `<th style="padding:6px 8px;text-align:center;font-size:0.82em;color:#fbbf24;">Win% vs Them</th>` : '';

    const rows = allianceData.map(({ num, teams, score, sigma }) => {
        const pct = expectedAvg > 0 ? (score - expectedAvg) / expectedAvg : 0;
        const scoreColor = pct > 0.12 ? '#4ade80' : pct > 0.04 ? '#a3e635' : pct > -0.04 ? '#f8fafc' : pct > -0.12 ? '#fb923c' : '#ef4444';

        const teamLinks = teams.map(tn =>
            `<span onclick="viewTeamDetail(${tn},'overview')" style="cursor:pointer;color:#93c5fd;margin-right:6px;">${tn}</span>`
        ).join('');

        let winPctCell = '';
        if (ownAlliance) {
            if (ownAlliance.num === num) {
                winPctCell = `<td style="padding:6px 8px;text-align:center;color:#475569;font-size:0.8em;">—</td>`;
            } else {
                const own = ownAlliance;
                const diffSigma = Math.sqrt(own.sigma * own.sigma + sigma * sigma);
                const z = diffSigma > 0 ? (own.score - score) / diffSigma : 0;
                const prob = Math.round(btNormalCDF(z) * 100);
                const wColor = prob > 60 ? '#4ade80' : prob > 40 ? '#fbbf24' : '#f87171';
                winPctCell = `<td style="padding:6px 8px;text-align:center;color:${wColor};font-weight:600;">${prob}%</td>`;
            }
        }

        return `<tr style="border-bottom:1px solid #1e293b;${ownAlliance?.num === num ? 'background:#0f1e30;' : ''}">
            <td style="padding:6px 8px;text-align:center;color:#94a3b8;font-weight:700;">${num}</td>
            <td style="padding:6px 8px;">${teamLinks || '<span style="color:#475569;">—</span>'}</td>
            <td style="padding:6px 8px;text-align:center;color:${scoreColor};font-weight:700;">${score.toFixed(1)}</td>
            <td style="padding:6px 8px;text-align:center;color:#64748b;">±${sigma.toFixed(1)}</td>
            ${winPctCell}
        </tr>`;
    }).join('');

    el.innerHTML = `<div style="padding:12px;">
        <div style="display:flex;align-items:center;gap:12px;margin-bottom:12px;flex-wrap:wrap;">
            <h3 style="color:#e2e8f0;margin:0;">Alliance Estimates</h3>
            <span style="color:#64748b;font-size:0.82em;">Source: ${source} · ${playedMatches.length} played matches · ${isFinite(oprSigmaRel) ? `OPR CV ${(oprSigmaRel*100).toFixed(1)}%` : 'EPA only (no event data)'}</span>
        </div>
        <div style="overflow-x:auto;">
        <table style="border-collapse:collapse;width:100%;min-width:400px;">
            <thead><tr style="border-bottom:2px solid #334155;">
                <th style="padding:6px 8px;text-align:center;font-size:0.82em;color:#94a3b8;">#</th>
                <th style="padding:6px 8px;font-size:0.82em;color:#94a3b8;">Teams</th>
                <th style="padding:6px 8px;text-align:center;font-size:0.82em;color:#94a3b8;">Exp. Score</th>
                <th style="padding:6px 8px;text-align:center;font-size:0.82em;color:#94a3b8;">±SD</th>
                ${winPctHeader}
            </tr></thead>
            <tbody>${rows}</tbody>
        </table>
        </div>
    </div>`;
}

async function renderDraft() {
    const allianceBody = document.getElementById('draftAllianceBody');
    const pickPanel = document.getElementById('draftPickPanel');
    const statusEl = document.getElementById('draftStatus');
    if (!allianceBody || !pickPanel) return;

    const [allTeams, allMatches, allTBATeams] = await Promise.all([db.teams.toArray(), db.matches.toArray(), db.tbaTeams.toArray()]);

    if (!allTeams.length) {
        if (statusEl) statusEl.textContent = 'No team data — sync team list/history or Statbotics Live first.';
        allianceBody.innerHTML = '';
        pickPanel.innerHTML = '<p style="color:#64748b;font-size:0.9em;padding:12px;">No data.</p>';
        return;
    }

    const teamInfoMap = Object.fromEntries(allTeams.map(t => [String(t.teamNumber), t]));
    const tbaTeamMap  = Object.fromEntries(allTBATeams.map(t => [String(t.teamNumber), t]));

    // Build scouting EPA map (same pattern as displayTBATeams / renderPickList)
    const scoutEPAMap = {};
    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    if (eventKey) {
        const rawStr = localStorage.getItem(`scoutingData_${eventKey}`);
        if (rawStr) {
            const fusedCache = (() => { try { return JSON.parse(localStorage.getItem(`scoutingFusedStats_${eventKey}`)); } catch { return null; } })();
            const processed = processScoutingData(eventKey, JSON.parse(rawStr), getScoutingColumnOverrides(eventKey));
            if (processed?.config?.computeEPABreakdown) {
                const { config, byTeam } = processed;
                for (const [tn, rawRows] of Object.entries(byTeam)) {
                    const tbaEntry = tbaTeamMap[tn];
                    const scoutIgnoreKeys = tbaEntry?.scoutingIgnoreActive ? getTeamIgnoredKeys(tbaEntry) : [];
                    let { rows: deduped } = deduplicateTeamRows(rawRows);
                    let ignoredMatchNums = new Set();
                    if (scoutIgnoreKeys.length > 0) {
                        ignoredMatchNums = new Set(allMatches.filter(m => scoutIgnoreKeys.includes(m.key)).map(m => m.matchNumber));
                        deduped = deduped.filter(r => !ignoredMatchNums.has(r.matchNumber));
                    }
                    const rawStats = config.aggregateTeam(deduped);
                    const fusedResult = fusedCache?.teams?.[tn];
                    const effectiveFused = (fusedResult?.available && ignoredMatchNums.size > 0)
                        ? refilteredFusedStats(fusedResult, ignoredMatchNums) : fusedResult;
                    const isFused = !!(effectiveFused?.available && config.computeFusedEPABreakdown);
                    const breakdown = isFused
                        ? config.computeFusedEPABreakdown(effectiveFused.stats)
                        : config.computeEPABreakdown(rawStats);
                    scoutEPAMap[tn] = breakdown.total;
                }
            }
        }
    }

    // Initialize weight inputs from persisted weights on first render
    for (const [id, key] of [['wScout', 'scout'], ['wStatbotics', 'statbotics'], ['wOPR', 'opr']]) {
        const el = document.getElementById(id);
        if (el && !el.dataset.initialized) { el.value = draftWeights[key]; el.dataset.initialized = '1'; }
    }
    for (const [id, val] of [['draftNumAlliances', draftNumAlliances], ['draftPicksPerAlliance', draftPicksPerAlliance]]) {
        const el = document.getElementById(id);
        if (el && !el.dataset.initialized) { el.value = val; el.dataset.initialized = '1'; }
    }

    const hasScout = Object.keys(scoutEPAMap).length > 0;
    const hasOPR   = allTBATeams.length > 0;

    // Normalized blended EPA — falls back gracefully when a source is unavailable
    const blendedEPA = tn => {
        const t = teamInfoMap[tn];
        if (!t) return 0;
        const statVal  = parseFloat(t.analysis?.ceiling ?? t.currentEPA ?? 0) || 0;
        const oprVal   = tbaTeamMap[tn]?.opr ?? null;
        const scoutVal = scoutEPAMap[tn]   ?? null;
        const sources  = [
            { w: draftWeights.statbotics, v: statVal  },
            { w: draftWeights.opr,        v: oprVal   },
            { w: draftWeights.scout,      v: scoutVal },
        ].filter(s => s.v != null && s.w > 0);
        if (sources.length === 0) return statVal;
        const totalW = sources.reduce((s, x) => s + x.w, 0);
        return totalW > 0 ? sources.reduce((s, x) => s + x.v * (x.w / totalW), 0) : statVal;
    };

    // Update weight info indicator
    const infoEl = document.getElementById('draftWeightInfo');
    if (infoEl) {
        const missing = [];
        if (draftWeights.scout > 0 && !hasScout) missing.push('scouting N/A');
        if (draftWeights.opr   > 0 && !hasOPR)   missing.push('OPR N/A');
        infoEl.textContent = missing.join(' · ');
    }

    // RP totals (mirrors renderPickList logic)
    const rpTotals = {};
    // Quals only, as in renderPickList: playoff matches award no ranking points.
    const played = allMatches.filter(m => (m.redScore ?? -1) >= 0 && (!m.compLevel || m.compLevel === 'qm'));
    for (const m of played) {
        const rRP = allianceRP(m, 'red');
        const bRP = allianceRP(m, 'blue');
        (m.red || []).forEach(t => { rpTotals[t] = (rpTotals[t] || 0) + rRP; });
        (m.blue || []).forEach(t => { rpTotals[t] = (rpTotals[t] || 0) + bRP; });
    }
    // RP-ranked list for captain auto-fill
    draftRPRankedTeams = Object.entries(rpTotals).sort(([, a], [, b]) => b - a).map(([tn]) => tn);
    const rpSet = new Set(draftRPRankedTeams);
    allTeams.forEach(t => { if (!rpSet.has(String(t.teamNumber))) draftRPRankedTeams.push(String(t.teamNumber)); });
    if (!played.length) {
        const po = (() => { try { return JSON.parse(localStorage.getItem('pickListOrder')) || []; } catch { return []; } })()
            .filter(t => t !== '---separator---');
        if (po.length) draftRPRankedTeams = po;
    }

    // Quick tier by blended EPA rank (for pick panel color coding)
    const sortedByEPA = allTeams.slice().sort((a, b) => blendedEPA(String(b.teamNumber)) - blendedEPA(String(a.teamNumber)));
    const epaRankOf = Object.fromEntries(sortedByEPA.map((t, i) => [String(t.teamNumber), i]));
    const quickTier = tn => { const r = epaRankOf[tn] ?? 99; return r < 8 ? 'S' : r < 20 ? 'A' : r < 32 ? 'B' : 'C'; };
    const TIER_CLR = { S: '#f59e0b', A: '#4ade80', B: '#a855f7', C: '#64748b' };

    // Load/init state; auto-fill first captain
    let state = loadDraftState() || freshDraftState();
    draftFillCaptain(state);
    saveDraftState(state);

    const picked = buildDraftPickedSet(state.alliances);
    const isReal = draftMode === 'real';
    const isDone = isReal || state.currentAlliance >= draftNumAlliances || state.currentAlliance < 0;
    const isUser = !isDone && state.alliances[state.currentAlliance]?.captain !== null;

    // Sync mode toggle appearance and control visibility
    const mockBtn = document.getElementById('draftModeMockBtn');
    const realBtn = document.getElementById('draftModeRealBtn');
    const mockControls = document.getElementById('draftMockControls');
    const realControls = document.getElementById('draftRealControls');
    if (mockBtn) { mockBtn.style.background = isReal ? 'transparent' : '#1e293b'; mockBtn.style.color = isReal ? '#64748b' : '#f8fafc'; }
    if (realBtn) { realBtn.style.background = isReal ? '#1e293b' : 'transparent'; realBtn.style.color = isReal ? '#f8fafc' : '#64748b'; }
    if (mockControls) mockControls.style.display = isReal ? 'none' : 'flex';
    if (realControls) realControls.style.display = isReal ? 'flex' : 'none';

    if (statusEl) {
        if (isReal) {
            const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
            const hasAlliances = eventKey && !!localStorage.getItem(`tbaAlliances_${eventKey}`);
            statusEl.textContent = hasAlliances ? 'Showing real alliance selection.' : 'No alliance data — load from TBA above.';
        } else if (isDone) {
            statusEl.textContent = 'Draft complete.';
        } else if (isUser) {
            const ordinals = ['1st','2nd','3rd','4th','5th'];
            const which = (ordinals[state.currentRound - 1] || `${state.currentRound}th`) + ' pick';
            statusEl.textContent = `Alliance ${state.currentAlliance + 1} selecting ${which} — click a team →`;
        } else {
            statusEl.textContent = 'Filling captain…';
        }
    }

    // ── Alliance table ──
    const epaOf = blendedEPA;

    const topNCount = draftNumAlliances * (draftPicksPerAlliance + 1);
    const topNsum = allTeams.map(t => epaOf(String(t.teamNumber))).sort((a, b) => b - a).slice(0, topNCount).reduce((s, v) => s + v, 0);
    const expectedTotal = topNsum / draftNumAlliances;

    const teamChip = tn => {
        if (!tn) return `<span style="color:#1e293b;">—</span>`;
        return `<span style="font-weight:800;color:#f8fafc;cursor:pointer;text-decoration:underline;text-underline-offset:2px;"
            onclick="event.stopPropagation();viewTeamDetail(${parseInt(tn)})">${tn}</span>`;
    };
    // Update table header to match current pick count
    const allianceHead = document.getElementById('draftAllianceHead');
    if (allianceHead) {
        const thStyle = 'padding:10px 8px;border-bottom:2px solid #334155;color:#94a3b8;text-align:center;';
        const pickHeaders = Array.from({ length: draftPicksPerAlliance }, (_, k) =>
            `<th style="${thStyle}">Pick ${k + 1}</th>`).join('');
        allianceHead.innerHTML = `<tr>
            <th style="width:50px;${thStyle}">Alliance</th>
            <th style="${thStyle}">Captain</th>
            ${pickHeaders}
            <th style="${thStyle}">EPA${localEpaBadge()}</th>
        </tr>`;
    }

    allianceBody.innerHTML = state.alliances.map((a, i) => {
        const { solid, bg } = DRAFT_ALLIANCE_COLORS[i % DRAFT_ALLIANCE_COLORS.length];
        const isActive = !isDone && state.currentAlliance === i;
        const rowBg = isActive ? bg : (i % 2 ? '#080d16' : '#0f172a');
        const leftBorder = isActive ? `box-shadow:inset 3px 0 0 ${solid};` : '';
        const activePickIdx = isActive ? state.currentRound - 1 : -1;
        const cell = (content, active) =>
            `<td style="padding:11px 10px;border-bottom:1px solid #1e293b;text-align:center;` +
            (active ? `outline:1px dashed ${solid};outline-offset:-3px;` : '') + `">${content}</td>`;

        const picks = Array.isArray(a.picks) ? a.picks : [a.pick1 ?? null, a.pick2 ?? null];
        const allFilled = a.captain && picks.every(Boolean);
        const presentMembers = [a.captain, ...picks].filter(Boolean);
        const total = presentMembers.length > 0 ? presentMembers.reduce((s, tn) => s + epaOf(tn), 0) : null;
        const pct = allFilled && expectedTotal > 0 ? (total - expectedTotal) / expectedTotal : null;
        const totalColor = pct != null
            ? (pct > 0.12 ? '#4ade80' : pct > 0.04 ? '#a3e635' : pct > -0.04 ? '#f8fafc' : pct > -0.12 ? '#fb923c' : '#ef4444')
            : (total != null ? '#94a3b8' : '#334155');

        const pickCells = picks.map((pick, pi) =>
            cell(teamChip(pick), isActive && pi === activePickIdx && !pick)
        ).join('');

        return `<tr style="background:${rowBg};${leftBorder}">
            <td style="padding:11px 8px;border-bottom:1px solid #1e293b;text-align:center;">
                <span style="color:#f8fafc;font-weight:900;font-size:1.2em;">${i + 1}</span>
            </td>
            ${cell(teamChip(a.captain), false)}
            ${pickCells}
            <td style="padding:11px 10px;border-bottom:1px solid #1e293b;text-align:center;color:${totalColor};font-weight:700;">
                ${total != null ? total.toFixed(1) + localEpaBadge() : '—'}
            </td>
        </tr>`;
    }).join('');

    // ── Pick panel ──
    const rawOrder = (() => {
        try { return JSON.parse(localStorage.getItem('pickListOrder')) || []; } catch { return []; }
    })().filter(t => t !== '---separator---');
    const hasPickList = rawOrder.length > 0;
    const available = rawOrder.filter(tn => !picked.has(tn) && teamInfoMap[tn]);
    const avSet = new Set(available);
    allTeams.forEach(t => { const tn = String(t.teamNumber); if (!picked.has(tn) && !avSet.has(tn)) available.push(tn); });
    if (!hasPickList) available.sort((a, b) => epaOf(b) - epaOf(a));

    pickPanel.innerHTML = available.map((tn, idx) => {
        const t = teamInfoMap[tn];
        if (!t) return '';
        const tierColor = TIER_CLR[quickTier(tn)];
        const epaVal = blendedEPA(tn);
        const epaStr = epaVal > 0 ? epaVal.toFixed(1) : '';
        return `<div class="draft-pick-item" ${isUser ? `onclick="draftPick('${tn}')"` : ''}
            style="padding:9px 12px;border-bottom:1px solid #1e293b;display:flex;align-items:center;gap:8px;
            border-left:3px solid ${tierColor};cursor:${isUser ? 'pointer' : 'default'};${!isUser ? 'opacity:0.45;' : ''}">
            <span style="color:#475569;font-size:0.75em;min-width:22px;text-align:right;font-weight:600;">${idx + 1}</span>
            <strong style="color:#f8fafc;font-size:0.95em;">${tn}</strong>
            <span style="color:#94a3b8;font-size:0.82em;flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${t.teamName || ''}</span>
            ${epaStr ? `<span style="color:#475569;font-size:0.75em;font-weight:600;">${epaStr}${localEpaBadge(t)}</span>` : ''}
        </div>`;
    }).join('') || '<p style="color:#64748b;font-size:0.9em;padding:12px;">All teams placed.</p>';
}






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

// phase-4 bridge: names that modules still import from main.js
export { _fetchAndStoreWebcasts, computeLocalEPA, isLocalEpaEnabled, localEpaBadge, renderAtAGlance, renderDraft, renderPickList, routeNeighbors, showWatchListStale, teamHasSbEventData, updateAppEventKey, updateHomeBanner, updateLocalEpaUI };
