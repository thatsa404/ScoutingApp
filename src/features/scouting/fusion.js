// Scouting fusion: merges scouting-sheet rows with TBA score breakdowns per team (cached as
// localStorage scoutingFusedStats_<event>), plus helpers that de-duplicate double-scouted
// rows, re-average a fused result without ignored matches, and list a team's scout comments.
// Registers window.computeScoutingFusion.

import { processScoutingData, indexObservationsByMatch, fuseScoutingWithTBA } from '../../../games/registry.js';
import { getScoutingColumnOverrides } from '../../api/sheets.js';
import { db } from '../../core/db.js';
import { displayScoutingTeams } from './data-tab.js';

// Returns scout comments for one team at an event, sorted by match number.
// Each entry: { matchNumber, text }
export function getScoutingComments(teamNumber, eventKey) {
    if (!eventKey) return [];
    const raw = localStorage.getItem(`scoutingData_${eventKey}`);
    if (!raw) return [];
    const result = processScoutingData(eventKey, JSON.parse(raw), getScoutingColumnOverrides(eventKey));
    if (!result) return [];
    return (result.byTeam[String(teamNumber)] || [])
        .filter(r => r.comments)
        .map(r => ({ matchNumber: r.matchNumber, text: r.comments }))
        .sort((a, b) => a.matchNumber - b.matchNumber);
}

export async function computeScoutingFusion() {
    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    if (!eventKey) return;
    const statusEl = document.getElementById('scouting-fusion-status');

    const rawStr = localStorage.getItem(`scoutingData_${eventKey}`);
    if (!rawStr) { if (statusEl) statusEl.textContent = 'No scouting data to fuse.'; return; }

    if (statusEl) statusEl.textContent = 'Computing…';

    const tbaMatches = await db.matches.where('eventKey').equals(eventKey).toArray();
    if (!tbaMatches.some(m => m.redBreakdown)) {
        if (statusEl) statusEl.textContent = 'No TBA breakdowns — run "Sync TBA Matches" first.';
        return;
    }

    const processed = processScoutingData(eventKey, JSON.parse(rawStr), getScoutingColumnOverrides(eventKey));
    if (!processed) { if (statusEl) statusEl.textContent = 'No game config for this event.'; return; }

    const { config, byTeam, observations } = processed;
    const allByMatch = indexObservationsByMatch(observations);
    const teams = {};

    for (const [teamNumber, rawRows] of Object.entries(byTeam)) {
        const { rows } = deduplicateTeamRows(rawRows);
        teams[teamNumber] = fuseScoutingWithTBA(teamNumber, rows, allByMatch, tbaMatches, config);
    }

    const fusedCount = Object.values(teams).filter(r => r.available).length;
    const now = new Date().toLocaleTimeString();
    localStorage.setItem(`scoutingFusedStats_${eventKey}`, JSON.stringify({ computed: now, teams }));
    if (statusEl) statusEl.textContent = `${fusedCount}/${Object.keys(teams).length} teams fused · ${now}`;
    displayScoutingTeams();
}
window.computeScoutingFusion = computeScoutingFusion;

// Merge same-matchNumber rows for one team into averaged/ORed single rows.
// Returns { rows: deduped[], duplicated: Set<matchNumber> }
export function deduplicateTeamRows(rows) {
    const byMatch = {};
    for (const r of rows) {
        if (!byMatch[r.matchNumber]) byMatch[r.matchNumber] = [];
        byMatch[r.matchNumber].push(r);
    }
    const duplicated = new Set();
    const merged = Object.entries(byMatch).map(([, group]) => {
        if (group.length === 1) return group[0];
        duplicated.add(group[0].matchNumber);
        const result = {};
        for (const key of Object.keys(group[0])) {
            const vals = group.map(r => r[key]);
            if (key === 'comments') {
                result[key] = vals.filter(v => v).join(' | ');
            } else if (typeof vals[0] === 'boolean') {
                result[key] = vals.some(Boolean);
            } else if (typeof vals[0] === 'number') {
                result[key] = vals.reduce((s, v) => s + v, 0) / vals.length;
            } else {
                result[key] = vals.find(v => v) ?? vals[0];
            }
        }
        return result;
    });
    return { rows: merged.sort((a, b) => a.matchNumber - b.matchNumber), duplicated };
}

// Re-averages a cached fused result excluding specific match numbers.
// Returns a new result object with recomputed stats, or null if no matches remain.
export function refilteredFusedStats(fusedResult, ignoredMatchNums) {
    if (!fusedResult?.available || !fusedResult.fusedByMatch) return fusedResult;
    const filtered = Object.entries(fusedResult.fusedByMatch)
        .filter(([mn]) => !ignoredMatchNums.has(Number(mn)))
        .map(([, v]) => v);
    if (filtered.length === 0) return null;
    const allKeys = Object.keys(filtered[0] ?? {});
    const stats = {};
    for (const key of allKeys) {
        const vals = filtered.map(f => f[key]).filter(v => v != null);
        stats[key] = vals.length > 0 ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
    }
    return { ...fusedResult, stats };
}
