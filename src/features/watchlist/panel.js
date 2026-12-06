// Watch List (Schedule > Watch List): match predictions, standings simulation and impact,
// its controls (cutoff, RP thresholds, sections) and the frozen pre-event snapshot. Owns
// state.wlDetailCache (team detail Matches reads it), wlPreEventCache, wlCalibrationBeta,
// watchListCutoff, watchListDirty, wl*Collapsed. Registers window.renderWatchList, toggleWLSection,
// setWatchListCutoff, saveWatchRPThreshold, resetWatchRPThresholds, resetPreEventSnapshot, applyWLCalibration.

import { wlSimulateStandings, wlSimulateMatch, getEffectiveThresholds, wlCollectResiduals, wlComputeActualRP, wlComputeFuelOPR, wlComputeImpact } from '../../analytics/watchlist.js';
import { state } from '../../core/state.js';
import { getGameConfig } from '../../../games/registry.js';
import { db } from '../../core/db.js';
import { OWN_TEAM, ownStar } from '../../ui/team-chips.js';
import { runBacktest } from './backtest.js';

export function computePreEventSnapshot(eventKey, allMatches, teamsMap, tbaMap, allTeamNums, gameConfig, effectiveThresholds) {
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

export function _setSnapshotStale(stale) {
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

export function buildWLControlsHTML(eventKey, effectiveThresholds, totalMatchCount) {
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

export function showWatchListStale() {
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

export async function renderWatchList() {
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
window.renderWatchList = renderWatchList;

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
