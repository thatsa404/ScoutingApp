// Tools > Draft (alliance selection simulator, mock or real, saved in localStorage) and
// Tools > Alliances (predicted strength of TBA or drafted alliances). Exported lets are the
// draft settings and undo history. Registers window.draftPick, draftUndo, resetDraft,
// setDraftMode, saveDraftConfig, saveDraftWeights, loadTBAAlliances.

import { fetchTBA } from '../../api/tba.js';
import { getGameConfig, processScoutingData, allianceRP } from '../../../games/registry.js';
import { db } from '../../core/db.js';
import { wlCollectResiduals, wlStd, getEffectiveThresholds, wlAlliancePredictedScore, wlAllianceSigmaRel } from '../../analytics/watchlist.js';
import { OWN_TEAM } from '../../ui/team-chips.js';
import { btNormalCDF } from '../../analytics/calibration.js';
import { getScoutingColumnOverrides } from '../../api/sheets.js';
import { getTeamIgnoredKeys } from '../../analytics/ignored.js';
import { deduplicateTeamRows, refilteredFusedStats } from '../scouting/fusion.js';
import { localEpaBadge } from '../event/local-epa.js';

export const DRAFT_ALLIANCE_COLORS = [
    { solid: '#ef4444', bg: 'rgba(239,68,68,0.10)' },
    { solid: '#f97316', bg: 'rgba(249,115,22,0.10)' },
    { solid: '#eab308', bg: 'rgba(234,179,8,0.10)' },
    { solid: '#22c55e', bg: 'rgba(34,197,94,0.10)' },
    { solid: '#06b6d4', bg: 'rgba(6,182,212,0.10)' },
    { solid: '#3b82f6', bg: 'rgba(59,130,246,0.10)' },
    { solid: '#8b5cf6', bg: 'rgba(139,92,246,0.10)' },
    { solid: '#ec4899', bg: 'rgba(236,72,153,0.10)' },
];

export let draftRPRankedTeams = [];

export let draftHistory = [];

export let draftMode = localStorage.getItem('draftMode') || 'mock';

export function loadDraftWeights() {
    try {
        const w = JSON.parse(localStorage.getItem('draftEPAWeights'));
        if (w && typeof w.scout === 'number') return w;
    } catch {}
    return { scout: 50, statbotics: 25, opr: 25 };
}

export let draftWeights = loadDraftWeights();

export let draftNumAlliances = Math.max(2, parseInt(localStorage.getItem('draftNumAlliances')) || 8);

export let draftPicksPerAlliance = Math.max(1, parseInt(localStorage.getItem('draftPicksPerAlliance')) || 2);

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

export function loadDraftState() {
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

export function saveDraftState(s) { localStorage.setItem(`${draftMode}DraftState`, JSON.stringify(s)); }

export function freshDraftState() {
    return {
        alliances: Array.from({ length: draftNumAlliances }, () => ({ captain: null, picks: Array(draftPicksPerAlliance).fill(null) })),
        currentAlliance: 0,
        currentRound: 1,
    };
}

export function buildDraftPickedSet(alliances) {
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

export function draftFillCaptain(state) {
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

export async function renderAlliancesTab() {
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

export async function renderDraft() {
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
