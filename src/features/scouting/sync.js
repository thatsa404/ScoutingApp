// Scouting sheet sync: fetches the match- and pit-scouting sheets (Google Sheets CSV, or a
// JSON archive) into localStorage, runs the scouting auto-sync timer, and saves, changes or
// removes this device's sheet-URL overrides. Registers window.syncScoutingData, syncPitData,
// toggleScoutingAutoSync, saveScoutingSheetUrl, savePitSheetUrl, changeScoutingSheetUrl,
// removeScoutingSheetUrl.

import { getScoutingSource, sheetsInputToCsvUrl, getPitSource } from '../../api/sheets.js';
import { parseCSV } from '../../core/format.js';
import { EVENT_SOURCES as SCOUTING_SOURCES } from '../../../games/registry.js';
import { importArchiveBundle } from './archive.js';
import { renderScoutingSection } from './data-tab.js';

export let _scoutingAutoSyncTimer = null;

export let _scoutingAutoSyncTick  = null;

export let _scoutingAutoSyncCountdown = 0;

export function _updateScoutingAutoSyncStatus() {
    const el = document.getElementById('scoutingAutoSyncStatus');
    if (!el) return;
    const m = Math.floor(_scoutingAutoSyncCountdown / 60);
    const s = String(_scoutingAutoSyncCountdown % 60).padStart(2, '0');
    el.textContent = `Next sync in ${m}:${s}`;
}

window.syncScoutingData = async function () {
    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    if (!eventKey) { alert('Enter an Event Key first.'); return; }
    const rawSource = getScoutingSource(eventKey);
    if (!rawSource) { alert('No scouting sheet source configured for this event.'); return; }
    const source = rawSource.endsWith('.json') ? rawSource : (sheetsInputToCsvUrl(rawSource) || rawSource);

    const statusEl = document.getElementById('scouting-sync-status');
    if (statusEl) statusEl.textContent = 'Syncing…';

    try {
        const resp = await fetch(source);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        let data = rawSource.endsWith('.json') ? await resp.json() : parseCSV(await resp.text());
        // A sheet from another scouting system is translated into our columns BEFORE it is
        // stored, not only when processed: Galileo's raw rows carry 359 columns each, ~7 MB
        // as JSON, which is past localStorage's quota -- the save threw and nothing loaded.
        const adapt = SCOUTING_SOURCES[eventKey]?.rowAdapter;
        if (adapt && Array.isArray(data)) data = data.map(adapt).filter(r => String(r['Team Number'] || '').trim());
        const now = new Date().toLocaleTimeString();
        localStorage.setItem('lastSync_scoutingData', now);
        const summary = await importArchiveBundle(data, eventKey);
        if (statusEl) statusEl.textContent = summary.startsWith('Archive') ? summary : `Last sync: ${now} · ${summary}`;
        renderScoutingSection();
    } catch (err) {
        const msg = err.message === 'Failed to fetch'
            ? 'Failed to fetch — check that the sheet is shared publicly (Anyone with the link → Viewer)'
            : `Error: ${err.message}`;
        if (statusEl) statusEl.textContent = msg;
    }
};

window.toggleScoutingAutoSync = function () {
    if (_scoutingAutoSyncTimer) {
        clearInterval(_scoutingAutoSyncTimer);
        clearInterval(_scoutingAutoSyncTick);
        _scoutingAutoSyncTimer = _scoutingAutoSyncTick = null;
        const btn = document.getElementById('scoutingAutoSyncBtn');
        const sel = document.getElementById('scoutingAutoSyncInterval');
        const sts = document.getElementById('scoutingAutoSyncStatus');
        if (btn) { btn.textContent = 'Start Auto-Sync'; btn.style.background = '#059669'; }
        if (sel) sel.disabled = false;
        if (sts) sts.textContent = '';
    } else {
        const minutes = parseInt(document.getElementById('scoutingAutoSyncInterval')?.value || '5', 10);
        const total = minutes * 60;
        _scoutingAutoSyncCountdown = total;
        const _runScoutingAutoSync = () => {
            const ek = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
            window.syncScoutingData();
            if (ek) _syncPitDataForEvent(ek);
        };
        _runScoutingAutoSync();
        _scoutingAutoSyncTimer = setInterval(() => {
            _scoutingAutoSyncCountdown = total;
            _runScoutingAutoSync();
        }, total * 1000);
        _scoutingAutoSyncTick = setInterval(() => {
            _scoutingAutoSyncCountdown = Math.max(0, _scoutingAutoSyncCountdown - 1);
            _updateScoutingAutoSyncStatus();
        }, 1000);
        const btn = document.getElementById('scoutingAutoSyncBtn');
        const sel = document.getElementById('scoutingAutoSyncInterval');
        if (btn) { btn.textContent = 'Stop Auto-Sync'; btn.style.background = '#ef4444'; }
        if (sel) sel.disabled = true;
        _updateScoutingAutoSyncStatus();
    }
};

window.saveScoutingSheetUrl = function () {
    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    const raw = document.getElementById('scoutingUrlInput')?.value.trim();
    if (!raw || !eventKey) return;
    const url = sheetsInputToCsvUrl(raw);
    if (!url) return;
    localStorage.setItem(`scoutingSheetUrl_${eventKey}`, url);
    renderScoutingSection();
};

// Re-pastes over (or blanks out) the per-device match-scouting sheet override once one is
// already configured -- the normal render collapses the input box into a badge+Sync button,
// so this is the only way to change or remove a link after the fact without devtools.
window.changeScoutingSheetUrl = function () {
    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    if (!eventKey) return;
    const current = localStorage.getItem(`scoutingSheetUrl_${eventKey}`) || '';
    const raw = prompt(
        `Match scouting sheet for ${eventKey}\n(paste a new Sheet ID/URL to replace it, or clear the box and press OK to remove it)`,
        current);
    if (raw === null) return; // cancelled
    if (!raw.trim()) {
        window.removeScoutingSheetUrl(eventKey, /*skipConfirm*/ true);
        return;
    }
    const url = sheetsInputToCsvUrl(raw.trim());
    if (!url) { alert('Could not parse that as a Google Sheets URL or ID.'); return; }
    localStorage.setItem(`scoutingSheetUrl_${eventKey}`, url);
    renderScoutingSection();
};

// Clears a per-device match-scouting link override. If the event also has a hardcoded
// source in SCOUTING_SOURCES, that takes over again (see getScoutingSource) rather than
// leaving the event unconfigured -- an override can only remove itself, not the registry.
window.removeScoutingSheetUrl = function (eventKey, skipConfirm = false) {
    eventKey = eventKey || document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    if (!eventKey) return;
    if (!skipConfirm && !confirm(`Remove the stored match scouting link for ${eventKey}?`)) return;
    localStorage.removeItem(`scoutingSheetUrl_${eventKey}`);
    renderScoutingSection();
};

window.savePitSheetUrl = function () {
    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    const raw = document.getElementById('pitUrlInput')?.value.trim();
    if (!raw || !eventKey) return;
    const url = sheetsInputToCsvUrl(raw);
    if (!url) return;
    localStorage.setItem(`pitSheetUrl_${eventKey}`, url);
    renderScoutingSection();
};

export async function _syncPitDataForEvent(eventKey) {
    const raw = getPitSource(eventKey);
    if (!raw) return; // no pit source — skip silently
    const source = sheetsInputToCsvUrl(raw) || raw;
    const statusEl = document.getElementById('pit-sync-status');
    if (statusEl) statusEl.textContent = 'Syncing…';
    try {
        const resp = await fetch(source);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const rows = parseCSV(await resp.text());
        const now = new Date().toLocaleTimeString();
        localStorage.setItem(`pitData_${eventKey}`, JSON.stringify(rows));
        localStorage.setItem(`lastSync_pitData`, now);
        if (statusEl) statusEl.textContent = `Last sync: ${now} · ${rows.length} teams`;
        renderScoutingSection();
    } catch (err) {
        const msg = err.message === 'Failed to fetch'
            ? 'Failed to fetch — check that the sheet is shared publicly (Anyone with the link → Viewer)'
            : `Error: ${err.message}`;
        if (statusEl) statusEl.textContent = msg;
    }
}

window.syncPitData = async function () {
    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    if (!eventKey) { alert('Enter an Event Key first.'); return; }
    if (!getPitSource(eventKey)) { alert('No pit scouting sheet configured for this event.'); return; }
    await _syncPitDataForEvent(eventKey);
};
