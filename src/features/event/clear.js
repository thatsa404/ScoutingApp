// Clearing data: the Clear cache / event / scouting buttons and _silentClearEvent (used on
// event switch). Empties Dexie tables, track caches and event localStorage keys, and resets
// state (wl* caches, watchListDirty, _tracksManifest, routesRenderedFor, nexusMatchCache,
// _bannerMatchTime). Also holds the team detail ceiling fit. Registers window.clearCache,
// clearEvent, clearScouting, runManualAnalysis.

import { db } from '../../core/db.js';
import { updateAppEventKey } from './selector.js';
import { updateOBEStatus } from '../scouting/archive.js';
import { state } from '../../core/state.js';
import { destroyChart } from '../../core/charts.js';
import { renderAtAGlance } from '../home/dashboard.js';
import { renderScoutingSection } from '../scouting/data-tab.js';
import { updateNexusUI } from '../schedule/nexus-live.js';
import { fitExponentialGrowth, getBootstrappedCeiling } from '../../analytics/ceiling.js';
import { refreshEPADisplays, renderChart } from '../team-detail/epa.js';
import { renderPickList } from '../picks/picklist.js';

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
export async function _clearTrackCache() {
    try { await db.matchTracks.clear(); } catch { /* table absent on a stale schema */ }
    state._tracksManifest = null;
    state.routesRenderedFor = null;
}

export async function _silentClearEvent(eventKey) {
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
