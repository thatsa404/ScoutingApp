// Clearing data: the Clear cache / event / scouting buttons and _silentClearEvent (used on
// event switch). Empties Dexie tables, track caches and event localStorage keys, and resets
// state (wl* caches, watchListDirty, _tracksManifest, routesRenderedFor, nexusMatchCache,
// _bannerMatchTime). Registers window.clearCache, clearEvent, clearScouting.

import { db } from '../../core/db.js';
import { updateAppEventKey } from './selector.js';
import { updateOBEStatus } from '../scouting/archive.js';
import { state } from '../../core/state.js';
import { destroyChart } from '../../core/charts.js';
import { renderAtAGlance, displayTBATeams, displayTeams } from '../home/dashboard.js';
import { renderScoutingSection, displayScoutingTeams } from '../scouting/data-tab.js';
import { updateNexusUI } from '../schedule/nexus-live.js';
import { renderPickList } from '../picks/picklist.js';
import { displaySchedule } from '../schedule/schedule.js';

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
