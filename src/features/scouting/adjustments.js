// Shareable "adjustments" for one event: per-team ignored matches, scouting-ignore flags,
// ceiling analyses and team notes, exported from the Home tab as a JSON file or an #adj=
// link (LZString) and merged back in on import or at boot (checkAdjustmentsFromURL).
// Registers window.exportAdjBundle, importAdjFile, shareAdjLink.

import { db } from '../../core/db.js';
import { state } from '../../core/state.js';
import { computeLocalOPR } from '../../analytics/opr.js';
import { refreshEPADisplays } from '../team-detail/epa.js';

export async function buildAdjBundle(eventKey) {
    const [allTeams, allTBATeams] = await Promise.all([
        db.teams.where('eventKey').equals(eventKey).toArray(),
        db.tbaTeams.where('eventKey').equals(eventKey).toArray(),
    ]);
    const allNotes = JSON.parse(localStorage.getItem('teamNotes') || '{}');
    const teams = {};
    for (const t of allTBATeams) {
        if (t.ignoredMatchKeys?.length || t.scoutingIgnoreActive) {
            teams[t.teamNumber] = {
                ignoredMatchKeys: t.ignoredMatchKeys ?? [],
                scoutingIgnoreActive: t.scoutingIgnoreActive ?? false,
            };
        }
    }
    for (const t of allTeams) {
        if (t.analysis) {
            teams[t.teamNumber] = { ...(teams[t.teamNumber] ?? {}), analysis: t.analysis };
        }
    }
    return { version: 1, eventKey, teams, notes: allNotes };
}

export async function applyAdjBundle(bundle) {
    const [allTBATeams, allMatches] = await Promise.all([
        db.tbaTeams.toArray(),
        db.matches.toArray(),
    ]);
    const allTeamNums = allTBATeams.map(t => t.teamNumber);
    const globalIgnored = new Set(allMatches.filter(m => m.globallyIgnored).map(m => m.key));

    for (const [tn, adj] of Object.entries(bundle.teams ?? {})) {
        const num = parseInt(tn);
        const existing = (await db.tbaTeams.get(num)) ?? { teamNumber: num };
        const keys = adj.ignoredMatchKeys ?? existing.ignoredMatchKeys ?? [];

        let adjustedOPR = null;
        if (keys.length > 0) {
            const keySet = new Set(keys);
            const subset = allMatches.filter(m =>
                (m.redScore ?? -1) >= 0 && (m.blueScore ?? -1) >= 0 &&
                !globalIgnored.has(m.key) && !keySet.has(m.key)
            );
            const result = computeLocalOPR(subset, allTeamNums);
            const idx = allTeamNums.findIndex(n => n === num);
            if (result && idx !== -1) adjustedOPR = result[idx];
        }

        await db.tbaTeams.put({
            ...existing,
            ignoredMatchKeys: keys.length > 0 ? keys : null,
            adjustedOPR: keys.length > 0 ? adjustedOPR : null,
            scoutingIgnoreActive: adj.scoutingIgnoreActive ?? existing.scoutingIgnoreActive ?? false,
        });
        if (adj.analysis) {
            const team = (await db.teams.get(num)) ?? { teamNumber: num };
            await db.teams.put({ ...team, analysis: adj.analysis });
        }
    }
    const existingNotes = JSON.parse(localStorage.getItem('teamNotes') || '{}');
    for (const [tn, matchNotes] of Object.entries(bundle.notes ?? {})) {
        existingNotes[tn] = { ...existingNotes[tn], ...matchNotes };
    }
    localStorage.setItem('teamNotes', JSON.stringify(existingNotes));
    await refreshEPADisplays(state.activeTeamNumber);
}

window.exportAdjBundle = async function () {
    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    if (!eventKey) { alert('Enter an event key first.'); return; }
    const bundle = await buildAdjBundle(eventKey);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' }));
    a.download = `${eventKey}_adjustments.json`;
    a.click();
    URL.revokeObjectURL(a.href);
};

window.importAdjFile = async function (input) {
    const file = input.files[0];
    if (!file) return;
    input.value = '';
    try {
        const bundle = JSON.parse(await file.text());
        if (!bundle.version || !bundle.teams) throw new Error('Not a valid adjustments file.');
        if (!confirm(`Import adjustments for ${bundle.eventKey}?\nThis merges ignored matches, ceilings, and notes without overwriting your raw data.`)) return;
        await applyAdjBundle(bundle);
        alert('Adjustments imported.');
    } catch (err) {
        alert(`Import failed: ${err.message}`);
    }
};

window.shareAdjLink = async function () {
    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    if (!eventKey) { alert('Enter an event key first.'); return; }
    if (typeof LZString === 'undefined') { alert('LZString not loaded — check your network connection.'); return; }
    const bundle = await buildAdjBundle(eventKey);
    const compressed = LZString.compressToEncodedURIComponent(JSON.stringify(bundle));
    const url = `${location.origin}${location.pathname}#adj=${compressed}`;
    const btn = document.getElementById('shareAdjLinkBtn');
    try {
        await navigator.clipboard.writeText(url);
        if (btn) { const orig = btn.textContent; btn.textContent = 'Copied!'; setTimeout(() => { btn.textContent = orig; }, 2000); }
    } catch {
        prompt('Copy this link:', url);
    }
};

export async function checkAdjustmentsFromURL() {
    const hash = location.hash;
    if (!hash.startsWith('#adj=')) return;
    const compressed = hash.slice(5);
    history.replaceState(null, '', location.pathname + location.search);
    if (typeof LZString === 'undefined') return;
    try {
        const bundle = JSON.parse(LZString.decompressFromEncodedURIComponent(compressed));
        if (!bundle?.version || !bundle?.teams) return;
        if (!confirm(`Import adjustments for ${bundle.eventKey} from shared link?\nThis merges ignored matches, ceilings, and notes without overwriting your raw data.`)) return;
        await applyAdjBundle(bundle);
        alert('Adjustments imported.');
    } catch {
        // malformed or expired link — silently ignore
    }
}
