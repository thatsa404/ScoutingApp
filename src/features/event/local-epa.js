// Local EPA mode (Home tab toggle): writes EPA into db.teams, state.activeTeamData and
// state._localEpaLastMs (read by the sync status line). Registers window.toggleLocalEpa.
// Replaces live Statbotics sync with client-side EPA computation when enabled.
// Uses Statbotics' Kalman update: per match, each team on the alliance gets
// Δ = K × (actual − predicted_alliance) / 3  where K decays as matches played.

import { db } from '../../core/db.js';
import { replayLocalEPA } from '../../analytics/local-epa.js';
import { state } from '../../core/state.js';
import { _updateSyncDataStatus } from './sync.js';
import { refreshEPADisplays, renderChart } from '../team-detail/epa.js';
import { _setSnapshotStale } from '../watchlist/panel.js';

export function isLocalEpaEnabled() { return localStorage.getItem('localEpaEnabled') === 'true'; }

export function teamHasSbEventData(team) {
    const ek = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    if (!ek || !team) return false;
    return (team.rawStatboticsData || []).some(m => m.event === ek && m.epa?.post);
}

export function localEpaBadge(team = null) {
    if (!isLocalEpaEnabled()) return '';
    if (team && teamHasSbEventData(team)) return '';
    return `<span style="color:#60a5fa;font-size:0.65em;font-weight:600;margin-left:3px;">EST</span>`;
}

export async function _capturePreEventEPA(teams) {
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

export async function computeLocalEPA() {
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

export function updateLocalEpaUI() {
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
