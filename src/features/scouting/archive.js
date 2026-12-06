// Event archives: save the event as a JSON bundle (full or config-only), find and load
// published archives (public/scouting/), import a bundle into localStorage + Dexie, the
// summary modal, and the OBE dimming of Home sync buttons an archive already covered.
// Importing routes clears state._tracksManifest and state.routesRenderedFor.
// Registers window.saveArchiveBundle, loadEventArchive.

import { db } from '../../core/db.js';
import { normaliseArchiveTeam } from '../../core/archive-compat.js';
import { state } from '../../core/state.js';
import { getGameConfig } from '../../../games/registry.js';
import { getEffectiveThresholds } from '../../analytics/watchlist.js';
import { getScoutingSource, getPitSource } from '../../api/sheets.js';
import { renderScoutingSection, displayScoutingTeams } from './data-tab.js';
import { updateNexusUI, maybeAutoActivateNexus, startNexusDirectPolling } from '../schedule/nexus-live.js';
import { renderAtAGlance, displayTBATeams, displayTeams } from '../home/dashboard.js';
import { updateAppEventKey } from '../event/selector.js';
import { _fetchAndStoreWebcasts } from '../event/sync.js';
import { updateLocalEpaUI } from '../event/local-epa.js';
import { renderPickList } from '../picks/picklist.js';
import { renderDraft } from '../picks/draft.js';
import { displaySchedule } from '../schedule/schedule.js';
import { computeScoutingFusion } from './fusion.js';

// Imports a parsed archive bundle into localStorage + IndexedDB.
// Returns a summary string.
export async function importArchiveBundle(data, eventKey) {
    localStorage.removeItem(`scoutingFusedStats_${eventKey}`);
    // Detect a structured archive bundle by eventKey presence (not by scoutingRows, which may be empty)
    if (!Array.isArray(data) && (data.eventKey || data.teams || data.scoutingRows)) {
        if (Array.isArray(data.scoutingRows) && data.scoutingRows.length) {
            localStorage.setItem(`scoutingData_${eventKey}`, JSON.stringify(data.scoutingRows));
        }
        if (data.pitRows?.length) localStorage.setItem(`pitData_${eventKey}`, JSON.stringify(data.pitRows));
        if (data.teams?.length)    await db.teams.bulkPut(data.teams.map(normaliseArchiveTeam));
        if (data.tbaTeams?.length) await db.tbaTeams.bulkPut(data.tbaTeams);
        if (data.matches?.length)  await db.matches.bulkPut(data.matches);
        if (data.matchTracks?.length) {
            try {
                await db.matchTracks.bulkPut(data.matchTracks);
                // Both caches key off what is in Dexie, and neither notices a bulkPut.
                state._tracksManifest = null;
                state.routesRenderedFor = null;
            } catch { /* older schema without the table: routes simply stay unavailable */ }
        }
        if (data.tbaAlliances?.length) {
            localStorage.setItem(`tbaAlliances_${eventKey}`, JSON.stringify(data.tbaAlliances));
            const alliances = Array.from({ length: 8 }, (_, i) => {
                const a = data.tbaAlliances[i];
                if (!a) return { captain: null, pick1: null, pick2: null };
                const strip = key => a.picks[key]?.replace(/^frc/i, '') || null;
                return { captain: strip(0), pick1: strip(1), pick2: strip(2) };
            });
            localStorage.setItem('realDraftState', JSON.stringify({ alliances, currentAlliance: 8, currentRound: 2 }));
        }
        if (typeof data.calibrationBeta === 'number' && !isNaN(data.calibrationBeta)) {
            localStorage.setItem(`wlCalibrationBeta_${eventKey}`, String(data.calibrationBeta));
        }
        if (data.preEventSnapshot) {
            localStorage.setItem(`wlPreEventSnapshot_${data.eventKey}`, JSON.stringify(data.preEventSnapshot));
        }
        // Config fields (present in both config and full archives)
        if (data.rpThresholds)     localStorage.setItem(`rpThresholds_${eventKey}`, JSON.stringify(data.rpThresholds));
        if (data.webcasts)         localStorage.setItem(`webcasts_${eventKey}`, JSON.stringify(data.webcasts));
        if (data.eventNotes)       localStorage.setItem(`eventNotes_${eventKey}`, JSON.stringify(data.eventNotes));
        if (data.scoutingSheetUrl) localStorage.setItem(`scoutingSheetUrl_${eventKey}`, data.scoutingSheetUrl);
        if (data.pitSheetUrl)      localStorage.setItem(`pitSheetUrl_${eventKey}`, data.pitSheetUrl);
        if (data.pickListOrder)    localStorage.setItem('pickListOrder', JSON.stringify(data.pickListOrder));
        if (data.draftConfig) {
            if (data.draftConfig.mode)             localStorage.setItem('draftMode', data.draftConfig.mode);
            if (data.draftConfig.numAlliances)     localStorage.setItem('draftNumAlliances', data.draftConfig.numAlliances);
            if (data.draftConfig.picksPerAlliance) localStorage.setItem('draftPicksPerAlliance', data.draftConfig.picksPerAlliance);
            if (data.draftConfig.epaWeights)       localStorage.setItem('draftEPAWeights', JSON.stringify(data.draftConfig.epaWeights));
        }
        if (data.nexusConfig) {
            if (data.nexusConfig.enabled != null)   localStorage.setItem('nexusEnabled', data.nexusConfig.enabled);
            if (data.nexusConfig.eventKeyOverride)  localStorage.setItem('nexusEventKeyOverride', data.nexusConfig.eventKeyOverride);
            const keyIn = document.getElementById('nexusEventKeyOverride');
            if (keyIn) keyIn.value = data.nexusConfig.eventKeyOverride || '';
            updateNexusUI();
        }
        if (data.localEpaEnabled != null) { localStorage.setItem('localEpaEnabled', data.localEpaEnabled); updateLocalEpaUI(); }

        _recordLocalArchive(eventKey, data.archiveType);
        const scoutCount = data.scoutingRows?.length || 0;
        const type = data.archiveType === 'config' ? 'Config archive' : 'Archive';
        return `${type} loaded: ${data.teams?.length || 0} teams + ${data.matches?.length || 0} matches + ${scoutCount} scouting rows`;
    } else {
        // Legacy: bare array of scouting rows
        localStorage.setItem(`scoutingData_${eventKey}`, JSON.stringify(data));
        return `${data.length} rows loaded`;
    }
}

// Updates OBE (overtaken by events) indicators on sync buttons based on stored archive coverage.
// coverage keys: teams, tbaTeams, matches, breakdowns, scouting
export function updateOBEStatus(eventKey) {
    const raw = eventKey ? localStorage.getItem(`archiveCoverage_${eventKey}`) : null;
    const cov = raw ? JSON.parse(raw) : {};

    const entries = [
        { btnId: 'btn-syncProjections',    spanId: 'ts-statboticsProjections', covered: !!cov.teams,      setText: true },
        { btnId: 'btn-syncSchedule',       spanId: 'ts-schedule',              covered: !!cov.matches,    setText: true },
        { btnId: 'btn-syncStatboticsLive', spanId: 'ts-statboticsLive',        covered: !!cov.teams,      setText: false },
        { btnId: 'btn-syncTBAOPR',         spanId: 'ts-tbaOPR',                covered: !!cov.tbaTeams,   setText: false },
        { btnId: 'btn-syncTBAMatches',     spanId: 'ts-tbaMatches',            covered: !!cov.breakdowns, setText: false },
        { btnId: 'btn-syncScoutingData',   spanId: 'scouting-sync-status',     covered: !!cov.scouting,   setText: false },
        { btnId: 'btn-syncPitData',        spanId: 'pit-sync-status',          covered: !!cov.pit,        setText: false },
    ];

    for (const { btnId, spanId, covered, setText } of entries) {
        const btn  = document.getElementById(btnId);
        const span = document.getElementById(spanId);
        if (btn)  btn.style.opacity = covered ? '0.5' : '';
        if (span) {
            if (setText) span.textContent = covered ? '✓ from archive' : '';
            span.style.color = covered ? '#4ade80' : '#475569';
        }
    }
}

// Returns the first available archive URL for the event key, or null if none found.
// Priority: full → config → legacy plain archive.
export async function findArchiveUrl(eventKey) {
    const base = import.meta.env.BASE_URL;
    const candidates = [
        `${base}scouting/${eventKey}_full_archive.json`,
        `${base}scouting/${eventKey}_config_archive.json`,
        `${base}scouting/${eventKey}_archive.json`,
    ];
    for (const url of candidates) {
        try {
            const resp = await fetch(url, { method: 'HEAD' });
            const ct = resp.headers.get('content-type') || '';
            if (resp.ok && ct.includes('json')) return url;
        } catch {}
    }
    return null;
}

// Checks for a public archive file for the given event key and updates #archiveHint.
export async function checkEventArchive(eventKey) {
    const hint = document.getElementById('archiveHint');
    if (!hint) return;
    if (!eventKey || eventKey.length < 6) { hint.innerHTML = ''; return; }

    const url = await findArchiveUrl(eventKey);
    if (url) {
        hint.innerHTML = `<button onclick="loadEventArchive('${eventKey}')" style="background:#1e3a5f;color:#60a5fa;border:1px solid #3b82f6;font-size:0.82em;padding:6px 12px;">↓ Load Archived Data</button>`;
    } else {
        hint.innerHTML = `<span style="color:#475569;font-size:0.8em;">No archive available</span>`;
    }
}

export async function loadEventArchive(eventKey) {
    if (!eventKey) eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    if (!eventKey) { alert('No event key — type one in the Event Key field first.'); return; }

    const hint = document.getElementById('archiveHint');
    if (hint) hint.innerHTML = `<span style="color:#64748b;font-size:0.82em;">Loading…</span>`;
    const url = await findArchiveUrl(eventKey);
    if (!url) {
        if (hint) hint.innerHTML = `<span style="color:#475569;font-size:0.8em;">No archive available</span>`;
        return;
    }
    try {
        const resp = await fetch(url);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const data = await resp.json();
        const summary = await importArchiveBundle(data, eventKey);

        // Store per-field coverage so updateOBEStatus can dim the right buttons
        localStorage.setItem(`archiveCoverage_${eventKey}`, JSON.stringify({
            teams:      !!(data.teams?.length),
            tbaTeams:   !!(data.tbaTeams?.length),
            matches:    !!(data.matches?.length),
            breakdowns: !!(data.matches?.some(m => m.redBreakdown || m.blueBreakdown)),
            scouting:   !!(data.scoutingRows?.length),
            pit:        !!(data.pitRows?.length),
        }));
        updateOBEStatus(eventKey);

        // Restore event key to the input so subsequent actions work
        const keyInput = document.getElementById('eventKeyInput');
        if (keyInput) keyInput.value = eventKey;
        localStorage.setItem('lastEventKey', eventKey);
        updateAppEventKey(eventKey);

        // Set sync timestamps for all bundled data sources so the Home tab shows them as synced
        const archiveTime = data.archived ? new Date(data.archived).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        const archiveLabel = `Archive (${archiveTime})`;
        for (const key of ['statboticsLive', 'tbaOPR', 'tbaMatches', 'scoutingData']) {
            localStorage.setItem(`lastSync_${key}`, archiveLabel);
            const el = document.getElementById(`ts-${key}`);
            if (el) el.textContent = `Last sync: ${archiveLabel}`;
        }

        if (hint) hint.innerHTML = `<span style="color:#4ade80;font-size:0.82em;">✓ ${summary}</span>`;

        // Run TBA fusion now so the dashboard shows fused EPA immediately
        try { await computeScoutingFusion(); } catch (_) {}

        // Refresh all display surfaces
        renderScoutingSection();
        await Promise.all([
            displayTeams(),
            displaySchedule(),
            displayTBATeams(),
        ]);
        await renderAtAGlance();
        displayScoutingTeams();
        renderPickList();
        renderDraft();
        maybeAutoActivateNexus();
        startNexusDirectPolling();

        // Auto-fetch webcasts if the archive had matches but no webcast data was bundled
        const hasMatches = !!(data.matches?.length);
        const hasWebcasts = !!(JSON.parse(localStorage.getItem(`webcasts_${eventKey}`) || '[]').length);
        if (hasMatches && !hasWebcasts) {
            _fetchAndStoreWebcasts(eventKey).catch(e => console.warn('Could not fetch webcasts:', e));
        }
    } catch (err) {
        if (hint) hint.innerHTML = `<span style="color:#ef4444;font-size:0.82em;">Error: ${err.message}</span>`;
    }
}
window.loadEventArchive = loadEventArchive;

export function _recordLocalArchive(eventKey, archiveType) {
    const reg = JSON.parse(localStorage.getItem('localArchiveRegistry') || '{}');
    reg[eventKey] = { archiveType: archiveType || 'full' };
    localStorage.setItem('localArchiveRegistry', JSON.stringify(reg));
}

export function _downloadBundle(bundle) {
    _recordLocalArchive(bundle.eventKey, bundle.archiveType);
    const a = document.createElement('a');
    // COMPACT, not indented. Indentation put every route point across six lines and made
    // a full archive 2.6x its content: 2026gal was 35 MB on disk for 13.6 MB of data.
    a.href = URL.createObjectURL(new Blob([JSON.stringify(bundle)], { type: 'application/json' }));
    a.download = `${bundle.eventKey}_${bundle.archiveType}_archive.json`;
    a.click();
    URL.revokeObjectURL(a.href);
}

export function showArchiveSummaryModal(bundle) {
    const existing = document.getElementById('archiveSummaryModal');
    if (existing) existing.remove();

    const played = (bundle.matches || []).filter(m => (m.redScore ?? -1) >= 0).length;
    const unplayed = (bundle.matches || []).length - played;
    const isConfig = bundle.archiveType === 'config';

    const row = (label, value) =>
        `<tr><td style="color:#94a3b8;padding:4px 12px 4px 0;white-space:nowrap;">${label}</td>` +
        `<td style="color:#f1f5f9;font-weight:600;">${value}</td></tr>`;
    const check = v => v ? '<span style="color:#4ade80;">✓</span>' : '<span style="color:#475569;">—</span>';

    const rows = [
        row('Archive type', `<span style="color:${isConfig ? '#f59e0b' : '#60a5fa'}">${isConfig ? 'Config (pre-event)' : 'Full (post-event)'}</span>`),
        row('Teams (EPA/history)', `${bundle.teams?.length || 0} teams, ${bundle.tbaTeams?.length || 0} TBA`),
        row('Matches', isConfig ? '— (config only)' : `${bundle.matches?.length || 0} total (${played} played, ${unplayed} unplayed)`),
        row('Scouting data', isConfig ? '— (config only)' : `${bundle.scoutingRows?.length || 0} match rows, ${bundle.pitRows?.length || 0} pit rows`),
        row('Alliance picks', isConfig ? '— (config only)' : check(bundle.tbaAlliances?.length)),
        row('RP thresholds', check(bundle.rpThresholds)),
        row('Webcast URLs', bundle.webcasts?.length ? `${bundle.webcasts.length} streams` : check(false)),
        row('Scouting sheet URL', check(bundle.scoutingSheetUrl)),
        row('Pit sheet URL', check(bundle.pitSheetUrl)),
        row('Pick list order', bundle.pickListOrder?.length ? `${bundle.pickListOrder.filter(e => e !== '---separator---').length} teams` : check(false)),
        row('Draft config', check(bundle.draftConfig?.mode)),
        row('Nexus enabled', bundle.nexusConfig?.enabled != null ? bundle.nexusConfig.enabled === 'true' ? '<span style="color:#4ade80;">Yes</span>' : 'No' : check(false)),
        row('Local EPA', bundle.localEpaEnabled != null ? bundle.localEpaEnabled === 'true' ? '<span style="color:#4ade80;">Enabled</span>' : 'Disabled' : check(false)),
        row('W-L calibration beta', bundle.calibrationBeta != null ? bundle.calibrationBeta.toFixed(4) : check(false)),
        row('Pre-event prediction snapshot', check(bundle.preEventSnapshot)),
        row('Event notes', bundle.eventNotes?.length ? `${bundle.eventNotes.length} entries` : check(false)),
    ];

    const modal = document.createElement('div');
    modal.id = 'archiveSummaryModal';
    modal.style.cssText = 'position:fixed;inset:0;z-index:500;background:rgba(0,0,0,0.75);display:flex;align-items:center;justify-content:center;padding:20px;';
    modal.innerHTML = `
        <div style="background:#1e293b;border:1px solid #334155;border-radius:12px;max-width:480px;width:100%;max-height:90vh;overflow-y:auto;padding:24px;">
            <div style="font-size:1.1em;font-weight:700;color:#f1f5f9;margin-bottom:4px;">Archive Summary</div>
            <div style="font-size:0.78em;color:#64748b;margin-bottom:16px;">${bundle.eventKey} · ${new Date(bundle.archived).toLocaleString()}</div>
            <table style="width:100%;border-collapse:collapse;font-size:0.85em;margin-bottom:20px;">${rows.join('')}</table>
            <div style="display:flex;gap:10px;justify-content:flex-end;">
                <button onclick="document.getElementById('archiveSummaryModal').remove()"
                    style="background:transparent;color:#64748b;border:1px solid #334155;border-radius:6px;padding:7px 18px;cursor:pointer;font-size:0.9em;">Cancel</button>
                <button id="archiveDownloadBtn"
                    style="background:#1e40af;color:#f1f5f9;border:1px solid #3b82f6;border-radius:6px;padding:7px 18px;cursor:pointer;font-size:0.9em;font-weight:600;">↓ Download</button>
            </div>
        </div>`;
    document.body.appendChild(modal);
    document.getElementById('archiveDownloadBtn').onclick = () => {
        _downloadBundle(bundle);
        modal.remove();
    };
}

window.saveArchiveBundle = async function (mode = 'full') {
    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    if (!eventKey) { alert('Enter an event key first.'); return; }

    const [teams, tbaTeams, matches] = await Promise.all([
        db.teams.where('eventKey').equals(eventKey).toArray(),
        db.tbaTeams.where('eventKey').equals(eventKey).toArray(),
        db.matches.where('eventKey').equals(eventKey).toArray(),
    ]);

    const savedBeta = parseFloat(localStorage.getItem(`wlCalibrationBeta_${eventKey}`));

    // Effective RP thresholds: merge game-config defaults with any saved overrides.
    // Saved as {rpField: value} so importArchiveBundle can restore them correctly.
    const gameConfig = getGameConfig(eventKey);
    const effectiveThresholds = getEffectiveThresholds(gameConfig, eventKey);
    const rpThresholdsForArchive = effectiveThresholds.length
        ? Object.fromEntries(effectiveThresholds.filter(r => r.threshold != null).map(r => [r.rpField, r.threshold]))
        : null;

    // Filter pick list to teams at this event only (the global pickListOrder accumulates across events).
    const eventTeamSet = new Set(teams.map(t => String(t.teamNumber)));
    const rawPickOrder = JSON.parse(localStorage.getItem('pickListOrder') ?? 'null');
    const filteredPickOrder = rawPickOrder
        ? rawPickOrder.filter(entry => entry === '---separator---' || eventTeamSet.has(String(entry)))
        : null;

    const bundle = {
        eventKey,
        archived: new Date().toISOString(),
        archiveType: mode,
        // ── Team data (both modes) ──────────────────────────────────────
        teams: teams.map(({ photoUrl: _, ...rest }) => rest),
        tbaTeams,
        // ── Config / settings (both modes) ─────────────────────────────
        rpThresholds:     rpThresholdsForArchive,
        webcasts:         JSON.parse(localStorage.getItem(`webcasts_${eventKey}`) ?? 'null'),
        eventNotes:       JSON.parse(localStorage.getItem(`eventNotes_${eventKey}`) ?? 'null'),
        // The URLs the app actually syncs from -- the game config's eventSources first,
        // then a URL pasted on this device. Reading localStorage alone archived nothing
        // for any event whose sheets are configured in games/ (2026necmp1 among them).
        scoutingSheetUrl: getScoutingSource(eventKey),
        pitSheetUrl:      getPitSource(eventKey),
        pickListOrder:    filteredPickOrder,
        draftConfig: {
            mode:             localStorage.getItem('draftMode') ?? null,
            numAlliances:     localStorage.getItem('draftNumAlliances') ?? null,
            picksPerAlliance: localStorage.getItem('draftPicksPerAlliance') ?? null,
            epaWeights:       JSON.parse(localStorage.getItem('draftEPAWeights') ?? 'null'),
        },
        nexusConfig: {
            enabled:          localStorage.getItem('nexusEnabled') ?? null,
            eventKeyOverride: localStorage.getItem('nexusEventKeyOverride') ?? null,
        },
        localEpaEnabled:  localStorage.getItem('localEpaEnabled') ?? null,
        // Model calibration — useful pre-event to seed predictions
        calibrationBeta:  isNaN(savedBeta) ? null : savedBeta,
        preEventSnapshot: JSON.parse(localStorage.getItem(`wlPreEventSnapshot_${eventKey}`) ?? 'null'),
    };

    if (mode === 'full') {
        bundle.scoutingRows  = JSON.parse(localStorage.getItem(`scoutingData_${eventKey}`) ?? '[]');
        bundle.pitRows       = JSON.parse(localStorage.getItem(`pitData_${eventKey}`) ?? 'null');
        bundle.matches       = matches;
        bundle.tbaAlliances  = JSON.parse(localStorage.getItem(`tbaAlliances_${eventKey}`) ?? 'null');
        // NO ROUTES. They used to be copied in here, which made an archive 3-5x larger and
        // left a second copy of every route that went stale the moment one was re-exported.
        // Routes live in public/tracks/ (and the relay) and load for an event when the
        // event is loaded -- see syncRoutesForOffline. An old archive that still carries
        // them is accepted on import; a current one does not need to.
    }

    showArchiveSummaryModal(bundle);
};
