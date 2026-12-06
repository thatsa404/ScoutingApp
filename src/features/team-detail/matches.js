// Team detail Matches tab: the per-match residual chart (each match against the team's OPR,
// EPA and scouting estimates, with ignore toggles), the RP timeline and the match table,
// built from the watch list's state.wlDetailCache. Writes state.wlMatchesRenderedFor as its
// render memo. Registers window.setMatchChartYMode.

import { state } from '../../core/state.js';
import { destroyChart, replaceChart } from '../../core/charts.js';
import { wlSimulateMatch } from '../../analytics/watchlist.js';
import { db } from '../../core/db.js';
import { getGameConfig } from '../../../games/registry.js';
import { getTeamIgnoredKeys } from '../../analytics/ignored.js';
import { renderWatchList } from '../watchlist/panel.js';

export async function renderWLMatchesTab(teamNumber) {
    if (state.wlMatchesRenderedFor === teamNumber) return;
    const tableContainer = document.getElementById('matches-tab-table');
    if (!tableContainer) return;

    if (!state.wlDetailCache) {
        tableContainer.innerHTML = `<p style="color:#64748b;font-style:italic;margin-top:24px;text-align:center;">Computing predictions…</p>`;
        await renderWatchList();   // populates wlDetailCache as a side effect
        if (!state.wlDetailCache) {
            tableContainer.innerHTML = `<p style="color:#64748b;font-style:italic;margin-top:24px;text-align:center;">No schedule loaded — sync TBA matches first.</p>`;
            destroyChart('rpTimeline');
            return;
        }
    }

    const { allMatches, matchPredictions, baseRP, playedMatches, effectiveThresholds,
            tbaMap, allTeamNums, relResiduals, diffResiduals, fuelOPRCache, gameConfig } = state.wlDetailCache;
    const tnStr = String(teamNumber);
    const playedKeys = new Set(playedMatches.map(m => m.key));
    const thresholds = effectiveThresholds.filter(r => r.threshold != null);

    const teamMatches = allMatches
        .filter(m => !m.compLevel || m.compLevel === 'qm')
        .filter(m => m.red?.includes(tnStr) || m.blue?.includes(tnStr))
        .sort((a, b) => a.matchNumber - b.matchNumber);

    if (!teamMatches.length) {
        tableContainer.innerHTML = `<p style="color:#64748b;font-style:italic;margin-top:24px;text-align:center;">No matches found for team ${teamNumber}.</p>`;
        return;
    }

    // Per-match performance chart (above RP timeline)
    await renderMatchesTab(teamNumber, 'matches-tab-perf-chart');

    // Build predictions for ALL matches (played + unplayed) so we can chart expected RP
    const allPredictions = { ...matchPredictions };
    for (const m of teamMatches) {
        if (!allPredictions[m.key]) {
            allPredictions[m.key] = wlSimulateMatch(
                m, tbaMap, state.wlDetailCache.teamsMap, allTeamNums,
                relResiduals, diffResiduals, gameConfig, effectiveThresholds, playedMatches, fuelOPRCache
            );
        }
    }

    // ── RP Timeline Chart ─────────────────────────────────────────────────────
    const labels = teamMatches.map(m => `Q${m.matchNumber}`);
    let cumDiff = 0;
    const diffData = [];
    for (const m of teamMatches) {
        const isRed  = m.red?.includes(tnStr);
        const pred   = allPredictions[m.key];
        const winP   = pred ? (isRed ? pred.redProb : pred.blueProb) : 0.5;
        const tieP   = pred?.tieProb ?? 0;
        const rpProbs = pred ? (isRed ? pred.rpProbs.red : pred.rpProbs.blue) : {};
        const expRP  = winP * 3 + tieP * 1 + thresholds.reduce((s, r) => s + (rpProbs[r.rpField] ?? 0), 0);

        if (playedKeys.has(m.key)) {
            const bd  = isRed ? m.redBreakdown : m.blueBreakdown;
            const myS = isRed ? m.redScore : m.blueScore;
            const opS = isRed ? m.blueScore : m.redScore;
            const winRP  = myS > opS ? 3 : myS === opS ? 1 : 0;
            const bonusRP = thresholds.filter(r => bd?.[r.rpField]).length;
            cumDiff += (winRP + bonusRP) - expRP;
            diffData.push(+cumDiff.toFixed(2));
        } else {
            diffData.push(null);
        }
    }

    destroyChart('rpTimeline');
    const canvas = document.getElementById('rpTimelineChart');
    if (canvas) {
        replaceChart('rpTimeline', canvas.getContext('2d'), {
            type: 'line',
            data: {
                labels,
                datasets: [{
                    label: 'RP vs. Expected',
                    data: diffData,
                    borderColor: diffData.at(diffData.filter(v => v !== null).length - 1) >= 0 ? '#22c55e' : '#ef4444',
                    backgroundColor: 'rgba(100,116,139,0.08)',
                    borderWidth: 2,
                    pointRadius: 3,
                    tension: 0.2,
                    spanGaps: false,
                    fill: { target: { value: 0 }, above: 'rgba(34,197,94,0.1)', below: 'rgba(239,68,68,0.1)' },
                }],
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: { labels: { color: '#94a3b8', font: { size: 11 } } },
                    tooltip: { mode: 'index', intersect: false },
                },
                scales: {
                    x: { ticks: { color: '#64748b', font: { size: 10 } }, grid: { color: '#1e293b' } },
                    y: {
                        ticks: { color: '#64748b' },
                        grid: {
                            color: ctx => ctx.tick.value === 0 ? '#475569' : '#1e293b',
                        },
                        title: { display: true, text: 'Cumulative RP vs. Expected', color: '#64748b', font: { size: 10 } },
                    },
                },
            },
        });
    }

    // ── Match Table ───────────────────────────────────────────────────────────
    const thHeaders = thresholds.map(r =>
        `<th style="padding:4px 8px;text-align:center;">${r.label.replace(' RP', '')}</th>`).join('');

    const preMatchPreds = state.wlPreEventCache?.matchPredictions ?? {};

    let totalWins = 0, totalActRP = 0, totalExpRP = 0;
    const rows = teamMatches.map(m => {
        const isRed  = m.red?.includes(tnStr);
        const allies = (isRed ? m.red : m.blue).filter(t => t !== tnStr).join(' · ');
        const label  = isRed ? 'RED' : 'BLU';
        const lColor = isRed ? '#ef4444' : '#60a5fa';
        const pred   = allPredictions[m.key];
        const prePred = preMatchPreds[m.key];
        const preWinP = prePred ? (isRed ? prePred.redProb : prePred.blueProb) : null;
        const preWinPct = preWinP != null ? Math.round(preWinP * 100) : null;
        const preLine = preWinPct != null
            ? `<div style="font-size:0.75em;color:#475569;margin-top:1px;" title="Pre-event baseline — frozen at first load using EPA only. May differ from live if data was re-synced or OPR became available.">pre: ${preWinPct}%</div>`
            : '';
        const winP   = pred ? (isRed ? pred.redProb : pred.blueProb) : null;
        const rpProbs = pred ? (isRed ? pred.rpProbs.red : pred.rpProbs.blue) : {};
        const expWinRP   = pred ? (winP * 3 + pred.tieProb * 1) : null;
        const expBonusRP = pred ? thresholds.reduce((s, r) => s + (rpProbs[r.rpField] ?? 0), 0) : null;
        const expTotal   = expWinRP != null ? expWinRP + expBonusRP : null;
        const winPct = winP != null ? Math.round(winP * 100) : null;
        if (expTotal != null) totalExpRP += expTotal;

        const pColor = (pct) => pct >= 60 ? '#22c55e' : pct >= 35 ? '#f59e0b' : '#64748b';

        if (playedKeys.has(m.key)) {
            const bd   = isRed ? m.redBreakdown : m.blueBreakdown;
            const myS  = isRed ? m.redScore  : m.blueScore;
            const opS  = isRed ? m.blueScore : m.redScore;
            const won  = myS > opS, tied = myS === opS;
            const winRP   = won ? 3 : tied ? 1 : 0;
            const bonusRP = thresholds.filter(r => bd?.[r.rpField]).length;
            const actTotal = winRP + bonusRP;
            if (won) totalWins++;
            totalActRP += actTotal;
            const resultMark = won ? '✓' : tied ? '–' : '✗';
            const resultColor = won ? '#22c55e' : tied ? '#f59e0b' : '#64748b';
            const winCell = `<td style="padding:4px 8px;text-align:center;">
                ${winPct != null ? `<span style="color:${pColor(winPct)}">${winPct}%</span> ` : ''}
                <span style="color:${resultColor};font-weight:700;">${resultMark}</span>
                ${preLine}
            </td>`;
            const thCells = thresholds.map(r => {
                const p   = rpProbs[r.rpField];
                const hit = bd?.[r.rpField];
                const pStr = p != null ? `<span style="color:${pColor(Math.round(p*100))};font-size:0.8em;">${Math.round(p*100)}%</span> ` : '';
                return `<td style="padding:4px 8px;text-align:center;">${pStr}<span style="color:${hit ? '#22c55e' : '#475569'};font-weight:700;">${hit ? '✓' : '✗'}</span></td>`;
            }).join('');
            const expStr = expTotal != null ? `${expTotal.toFixed(1)} ` : '';
            return `<tr style="border-bottom:1px solid #1e293b;">
                <td style="padding:4px 8px;text-align:center;color:#94a3b8;">Q${m.matchNumber}</td>
                <td style="padding:4px 8px;text-align:center;font-size:0.8em;font-weight:700;color:${lColor};">${label}</td>
                <td style="padding:4px 8px;color:#94a3b8;font-size:0.82em;">${allies}</td>
                ${winCell}${thCells}
                <td style="padding:4px 8px;text-align:center;">${expStr}<span style="color:#64748b;">(${actTotal})</span></td>
            </tr>`;
        } else {
            const thCells = thresholds.map(r => {
                const p = rpProbs[r.rpField];
                const pct = p != null ? Math.round(p * 100) : null;
                return `<td style="padding:4px 8px;text-align:center;${pct != null ? `color:${pColor(pct)};` : 'color:#475569;'}">${pct != null ? pct + '%' : '—'}</td>`;
            }).join('');
            return `<tr style="border-bottom:1px solid #1e293b;">
                <td style="padding:4px 8px;text-align:center;color:#94a3b8;">Q${m.matchNumber}</td>
                <td style="padding:4px 8px;text-align:center;font-size:0.8em;font-weight:700;color:${lColor};">${label}</td>
                <td style="padding:4px 8px;color:#94a3b8;font-size:0.82em;">${allies}</td>
                <td style="padding:4px 8px;text-align:center;${winPct != null ? `color:${pColor(winPct)};` : 'color:#475569;'}">${winPct != null ? winPct + '%' : '—'}${preLine}</td>
                ${thCells}
                <td style="padding:4px 8px;text-align:center;color:#94a3b8;">${expTotal != null ? expTotal.toFixed(1) : '—'}</td>
            </tr>`;
        }
    }).join('');

    const playedCount = teamMatches.filter(m => playedKeys.has(m.key)).length;
    const footerColSpan = 3 + thresholds.length;
    const tfoot = playedCount > 0 ? `
        <tfoot><tr style="border-top:2px solid #334155;color:#f8fafc;font-weight:600;">
            <td colspan="${footerColSpan}" style="padding:6px 8px;text-align:right;color:#64748b;font-size:0.82em;">TOTAL</td>
            <td style="padding:6px 8px;text-align:center;">${totalWins}W</td>
            <td style="padding:6px 8px;text-align:center;">${totalExpRP.toFixed(1)} <span style="color:#64748b;">(${totalActRP})</span></td>
        </tr></tfoot>` : '';

    tableContainer.innerHTML = `
        <div style="overflow-x:auto;">
            <table style="width:100%;border-collapse:collapse;font-size:0.85em;">
                <thead><tr style="color:#64748b;font-size:0.78em;text-transform:uppercase;letter-spacing:0.04em;border-bottom:1px solid #334155;">
                    <th style="padding:4px 8px;text-align:center;">Match</th>
                    <th style="padding:4px 8px;text-align:center;">Side</th>
                    <th style="padding:4px 8px;">Allies</th>
                    <th style="padding:4px 8px;text-align:center;">Win%</th>
                    ${thHeaders}
                    <th style="padding:4px 8px;text-align:center;">Exp. RP</th>
                </tr></thead>
                <tbody>${rows}</tbody>
                ${tfoot}
            </table>
        </div>`;
    state.wlMatchesRenderedFor = teamNumber;
}

window.setMatchChartYMode = function(mode) {
    localStorage.setItem('matchChartYMode', mode);
    if (state.activeTeamNumber) renderMatchesTab(state.activeTeamNumber, 'matches-tab-perf-chart');
};

export async function renderMatchesTab(teamNumber, containerId = 'matches-tab-perf-chart') {
    const container = document.getElementById(containerId);
    if (!container) return;

    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    if (!eventKey) {
        container.innerHTML = '<p style="color:#64748b;font-style:italic;margin-top:24px;text-align:center;">Set an event key on the Home tab.</p>';
        return;
    }

    const teamStr = String(teamNumber);
    const [allMatches, allTBATeams, allStatTeams] = await Promise.all([
        db.matches.toArray(), db.tbaTeams.toArray(), db.teams.toArray(),
    ]);

    const oprMap     = Object.fromEntries(allTBATeams.map(t => [String(t.teamNumber), t.opr ?? 0]));
    const teamOPR    = oprMap[teamStr] ?? 0;
    const evEPAMap   = Object.fromEntries(allStatTeams.map(t => [
        String(t.teamNumber),
        t.epa?.total_points?.mean ?? t.epa?.end ?? t.epa?.mean
            ?? (typeof t.currentEPA === 'number' ? t.currentEPA : null),
    ]));
    const teamEvEPA  = evEPAMap[teamStr] ?? null;

    const fusedCache  = (() => { try { return JSON.parse(localStorage.getItem(`scoutingFusedStats_${eventKey}`)); } catch { return null; } })();
    const fusedTeam   = fusedCache?.teams?.[teamStr];
    const fusedByMatch = fusedTeam?.fusedByMatch ?? {};
    const gameConfig  = getGameConfig(eventKey);
    const avgFusedEPA = (fusedTeam?.available && gameConfig?.computeFusedEPABreakdown)
        ? gameConfig.computeFusedEPABreakdown(fusedTeam.stats).total : null;

    // Statbotics series: eventEPA residual (same structure as OPR, Statbotics coefficients)
    // deviation = (allianceScore − sum(partner eventEPAs)) − team eventEPA

    const tbaTeamEntry   = allTBATeams.find(t => String(t.teamNumber) === teamStr) ?? null;
    const teamIgnoredKeys = new Set(getTeamIgnoredKeys(tbaTeamEntry));

    const globalIgnored  = new Set(allMatches.filter(m => m.globallyIgnored).map(m => m.key));

    // All scheduled qual matches for this team — used for x-axis
    const allQualTeamMatches = allMatches
        .filter(m => !m.compLevel || m.compLevel === 'qm')
        .filter(m => m.red?.includes(teamStr) || m.blue?.includes(teamStr))
        .sort((a, b) => a.matchNumber - b.matchNumber);

    if (!allQualTeamMatches.length) {
        container.innerHTML = '<p style="color:#64748b;font-style:italic;margin-top:24px;text-align:center;">No match data — sync TBA matches first.</p>';
        return;
    }

    const playedKeys = new Set(
        allQualTeamMatches
            .filter(m => (m.redScore ?? -1) >= 0 && !globalIgnored.has(m.key))
            .map(m => m.key)
    );

    const labels     = [];
    const oprData    = [];
    const scoutData  = [];
    const statEvData = [];
    const ignoredColIndices       = new Set(); // per-team ignored (red shade)
    const globalIgnoredColIndices = new Set(); // globally ignored (amber shade)

    for (const m of allQualTeamMatches) {
        const isPlayed       = playedKeys.has(m.key);
        const hasScore       = (m.redScore ?? -1) >= 0;
        const isGlobIgnored  = globalIgnored.has(m.key);

        if (isGlobIgnored && hasScore) globalIgnoredColIndices.add(labels.length);

        if (isPlayed) {
            const isRed      = m.red?.includes(teamStr);
            const alliance   = isRed ? m.red : m.blue;
            const allyScore  = isRed ? m.redScore : m.blueScore;
            const partnerSum = alliance.filter(t => t !== teamStr).reduce((s, t) => s + (oprMap[t] ?? 0), 0);
            oprData.push(parseFloat(((allyScore - partnerSum) - teamOPR).toFixed(2)));

            const matchFused = fusedByMatch[m.matchNumber];
            const scoutDev   = (matchFused && avgFusedEPA != null && gameConfig?.computeFusedEPABreakdown)
                ? parseFloat((gameConfig.computeFusedEPABreakdown(matchFused).total - avgFusedEPA).toFixed(2))
                : null;
            scoutData.push(scoutDev);

            const evPartnerSum = alliance.filter(t => t !== teamStr).reduce((s, t) => s + (evEPAMap[t] ?? 0), 0);
            statEvData.push(teamEvEPA != null ? parseFloat(((allyScore - evPartnerSum) - teamEvEPA).toFixed(2)) : null);

            if (teamIgnoredKeys.has(m.key)) ignoredColIndices.add(labels.length);
        } else {
            oprData.push(null);
            scoutData.push(null);
            statEvData.push(null);
        }

        labels.push(`Q${m.matchNumber}`);
    }

    // Per-match average across all non-null series (for the white reference line)
    const avgData = labels.map((_, i) => {
        const vals = [oprData[i], scoutData[i], statEvData[i]].filter(v => v != null);
        return vals.length > 0 ? parseFloat((vals.reduce((s, v) => s + v, 0) / vals.length).toFixed(2)) : null;
    });

    const hasScout  = scoutData.some(v => v != null);
    const hasStatEv = statEvData.some(v => v != null);

    // Hatched canvas patterns distinguish the Statbotics series (///) from solid OPR/scouting bars.
    const makeHatch = color => {
        const sz = 10, c = document.createElement('canvas');
        c.width = sz; c.height = sz;
        const cx = c.getContext('2d');
        cx.strokeStyle = color; cx.lineWidth = 2.5; cx.beginPath();
        cx.moveTo(0, sz); cx.lineTo(sz, 0);
        cx.stroke();
        return cx.createPattern(c, 'repeat');
    };

    const evPosH = makeHatch('#fbbf24'); const evNegH = makeHatch('#a78bfa');

    // Y-axis mode: 'global' (same limits across all teams) or 'team' (auto-fit per team)
    const yMode = localStorage.getItem('matchChartYMode') || 'global';
    let yMin, yMax;
    if (yMode === 'global') {
        // Compute max positive and negative residuals across all teams using already-loaded data
        let maxPos = 0, maxNeg = 0;
        for (const m of allMatches) {
            if ((!m.compLevel || m.compLevel === 'qm') && (m.redScore ?? -1) >= 0 && !globalIgnored.has(m.key)) {
                for (const side of [m.red, m.blue]) {
                    if (!side) continue;
                    const score = side === m.red ? m.redScore : m.blueScore;
                    for (const tn of side) {
                        const opr = oprMap[tn] ?? 0;
                        const partnerOPR = side.filter(t => t !== tn).reduce((s, t) => s + (oprMap[t] ?? 0), 0);
                        const r1 = (score - partnerOPR) - opr;
                        maxPos = Math.max(maxPos, r1); maxNeg = Math.max(maxNeg, -r1);
                        const evEPA = evEPAMap[tn];
                        if (evEPA != null) {
                            const partnerEPA = side.filter(t => t !== tn).reduce((s, t) => s + (evEPAMap[t] ?? 0), 0);
                            const r2 = (score - partnerEPA) - evEPA;
                            maxPos = Math.max(maxPos, r2); maxNeg = Math.max(maxNeg, -r2);
                        }
                    }
                }
            }
        }
        const maxAbs = Math.max(maxPos, maxNeg);
        if (maxAbs > 0) {
            // Shared step ≈ 20% of largest deviation, snapped to a nice number (1/2/2.5/5/10 per decade)
            const rawStep = maxAbs * 0.2;
            const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
            const norm = rawStep / mag;
            const niceFactor = norm < 1.5 ? 1 : norm < 2.25 ? 2 : norm < 3.75 ? 2.5 : norm < 7.5 ? 5 : 10;
            const step = niceFactor * mag;
            // Snap each bound independently — step is shared so tick spacing stays consistent
            yMax =  Math.ceil(maxPos / step) * step;
            yMin = -Math.ceil(maxNeg / step) * step;
        } else {
            yMax = 50; yMin = -50;
        }
    }

    const btnStyle = (active) => active
        ? 'background:#1e3a5f;color:#93c5fd;border:1px solid #2563eb;border-radius:4px;padding:2px 10px;font-size:0.78em;cursor:pointer;'
        : 'background:transparent;color:#475569;border:1px solid #334155;border-radius:4px;padding:2px 10px;font-size:0.78em;cursor:pointer;';

    const statEvLine = teamEvEPA != null ? ` · Stat event EPA = ${teamEvEPA.toFixed(1)}` : '';
    container.innerHTML = `
        <div style="margin-top:16px;background:#0f172a;border:1px solid #1e293b;border-radius:10px;padding:16px;">
            <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:4px;flex-wrap:wrap;gap:6px;">
                <h3 style="margin:0;font-size:0.95em;font-weight:700;color:#f1f5f9;">Per-Match Performance vs. Average</h3>
                <span style="color:#475569;font-size:0.78em;">
                    OPR avg = ${teamOPR.toFixed(1)}${avgFusedEPA != null ? ` · scout avg = ${avgFusedEPA.toFixed(1)}` : ''}${statEvLine}
                </span>
            </div>
            <div style="display:flex;align-items:center;gap:6px;margin-bottom:8px;">
                <span style="color:#64748b;font-size:0.78em;">Y-axis:</span>
                <button onclick="window.setMatchChartYMode('global')" style="${btnStyle(yMode === 'global')}">All teams</button>
                <button onclick="window.setMatchChartYMode('team')" style="${btnStyle(yMode === 'team')}">This team</button>
            </div>
            <p style="margin:0 0 12px;font-size:0.78em;color:#475569;">Bars above zero = outperformed average; below = underperformed. All series share the same zero baseline.</p>
            <div style="overflow-x:auto;">
                <div style="min-width:${Math.max(360, allQualTeamMatches.length * 54)}px;">
                    <div style="display:flex;margin-bottom:2px;padding:0 2px;" id="matchesChartIgnoreBtns"></div>
                    <div style="position:relative;height:320px;"><canvas id="matchesChart"></canvas></div>
                    <div style="display:flex;margin-top:6px;padding:0 2px;" id="matchesChartLinks"></div>
                </div>
            </div>
        </div>
    `;

    // Populate per-match ignore-toggle row (above chart) and detail-link row (below chart)
    const ignoreBtnsRow = document.getElementById('matchesChartIgnoreBtns');
    if (ignoreBtnsRow) {
        ignoreBtnsRow.innerHTML = allQualTeamMatches.map(m => {
            const hasScore      = (m.redScore ?? -1) >= 0;
            const isGlobIgnored = globalIgnored.has(m.key);
            const isTeamIgnored = teamIgnoredKeys.has(m.key);
            if (!hasScore) return `<div style="flex:1;"></div>`;
            if (isGlobIgnored) {
                return `<div style="flex:1;display:flex;justify-content:center;align-items:center;">
                    <span title="Globally ignored" style="font-size:0.6em;font-weight:700;color:#d97706;letter-spacing:0.03em;line-height:1;padding:1px 3px;border:1px solid #92400e;border-radius:3px;">GLOBAL</span>
                </div>`;
            }
            const active = isTeamIgnored;
            return `<div style="flex:1;display:flex;justify-content:center;align-items:center;">
                <button onclick="setIgnoredMatch(${teamNumber},'${m.key}')"
                    title="${active ? 'Restore Q' + m.matchNumber + ' for this team' : 'Ignore Q' + m.matchNumber + ' for this team'}"
                    style="background:none;border:1px solid ${active ? '#92400e' : 'transparent'};border-radius:3px;color:${active ? '#d97706' : '#334155'};font-size:0.72em;cursor:pointer;padding:1px 5px;line-height:1.4;transition:all 0.15s;"
                    onmouseover="this.style.borderColor='${active ? '#d97706' : '#475569'}';this.style.color='${active ? '#fbbf24' : '#94a3b8'}'"
                    onmouseout="this.style.borderColor='${active ? '#92400e' : 'transparent'}';this.style.color='${active ? '#d97706' : '#334155'}'">
                    ${active ? '↩' : '✕'}
                </button>
            </div>`;
        }).join('');
    }
    const linksRow = document.getElementById('matchesChartLinks');
    if (linksRow) {
        linksRow.innerHTML = allQualTeamMatches.map(m => {
            const played = playedKeys.has(m.key);
            return `<div style="flex:1;display:flex;justify-content:center;">${played
                ? `<button onclick="viewMatchDetail('${m.key}')" title="Open Q${m.matchNumber} detail"
                    style="background:none;border:none;color:#334155;font-size:0.7em;cursor:pointer;padding:2px 4px;line-height:1;border-radius:3px;transition:color 0.15s;"
                    onmouseover="this.style.color='#94a3b8'" onmouseout="this.style.color='#334155'">↗</button>`
                : ''}</div>`;
        }).join('');
    }

    destroyChart('teamMatches');

    // Align the button/link rows to chart columns by reading chartArea after render.
    const alignLinksPlugin = {
        id: 'matchesAlignLinks',
        afterRender(chart) {
            const { left, right } = chart.chartArea;
            const colWidth = (right - left) / labels.length;
            for (const rowId of ['matchesChartIgnoreBtns', 'matchesChartLinks']) {
                const row = document.getElementById(rowId);
                if (!row || !labels.length) continue;
                row.style.paddingLeft  = `${left}px`;
                row.style.paddingRight = `${chart.canvas.offsetWidth - right}px`;
                row.querySelectorAll('div').forEach(div => {
                    div.style.width    = `${colWidth}px`;
                    div.style.minWidth = `${colWidth}px`;
                    div.style.flex     = 'none';
                });
            }
        },
    };

    // Shade ignored match columns: amber for global ignore, red for per-team ignore.
    const ignoredColBgPlugin = {
        id: 'matchesIgnoredBg',
        beforeDraw(chart) {
            const { ctx: c, chartArea, scales } = chart;
            if (!chartArea) return;
            const count = labels.length;
            const step  = count > 0 ? scales.x.width / count : 0;
            c.save();
            for (const i of globalIgnoredColIndices) {
                const cx = scales.x.getPixelForValue(i);
                c.fillStyle = 'rgba(217,119,6,0.18)';
                c.fillRect(cx - step / 2, chartArea.top, step, chartArea.bottom - chartArea.top);
            }
            for (const i of ignoredColIndices) {
                const cx = scales.x.getPixelForValue(i);
                c.fillStyle = 'rgba(239,68,68,0.12)';
                c.fillRect(cx - step / 2, chartArea.top, step, chartArea.bottom - chartArea.top);
            }
            c.restore();
        },
    };

    const chartCtx = document.getElementById('matchesChart').getContext('2d');
    replaceChart('teamMatches', chartCtx, {
        type: 'bar',
        data: {
            labels,
            datasets: [
                {
                    label: 'OPR-implied vs avg',
                    data: oprData,
                    backgroundColor: oprData.map(v => v >= 0 ? 'rgba(56,189,248,0.65)' : 'rgba(248,113,113,0.65)'),
                    borderColor:     oprData.map(v => v >= 0 ? '#38bdf8' : '#f87171'),
                    borderWidth: 1,
                    borderRadius: 3,
                    order: 1,
                },
                ...(hasScout ? [{
                    label: 'Scout EPA vs avg',
                    data: scoutData,
                    backgroundColor: scoutData.map(v => v == null ? 'transparent' : v >= 0 ? 'rgba(74,222,128,0.65)' : 'rgba(251,146,60,0.65)'),
                    borderColor:     scoutData.map(v => v == null ? 'transparent' : v >= 0 ? '#4ade80' : '#fb923c'),
                    borderWidth: 1,
                    borderRadius: 3,
                    order: 1,
                }] : []),
                ...(hasStatEv ? [{
                    label: 'Stat event EPA residual (///)',
                    data: statEvData,
                    backgroundColor: statEvData.map(v => v == null ? 'transparent' : v >= 0 ? evPosH : evNegH),
                    borderColor:     statEvData.map(v => v == null ? 'transparent' : v >= 0 ? '#fbbf24' : '#a78bfa'),
                    borderWidth: 1,
                    borderRadius: 3,
                    order: 1,
                }] : []),
                {
                    label: 'Series avg',
                    type: 'line',
                    data: avgData,
                    showLine: false,
                    pointStyle: 'line',
                    pointRadius: 10,
                    pointBorderWidth: 2.5,
                    pointBorderColor: '#ffffff',
                    backgroundColor: 'transparent',
                    borderColor: 'transparent',
                    order: 0,
                },
            ],
        },
        options: {
            animation: false,
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { labels: { color: '#94a3b8', font: { size: 11 }, boxWidth: 12 } },
                tooltip: {
                    callbacks: {
                        label: ctx => {
                            const v = ctx.raw;
                            if (v == null) return `${ctx.dataset.label}: N/A`;
                            return `${ctx.dataset.label}: ${v >= 0 ? '+' : ''}${v.toFixed(1)}`;
                        },
                    },
                },
            },
            scales: {
                x: {
                    ticks: { color: '#64748b', font: { size: 10 } },
                    grid:  { color: '#1e293b' },
                },
                y: {
                    ...(yMin != null ? { min: yMin, max: yMax } : {}),
                    ticks: { color: '#64748b', font: { size: 10 } },
                    grid:  {
                        color: ctx => ctx.tick.value === 0 ? '#94a3b8' : '#1e293b',
                        lineWidth: ctx => ctx.tick.value === 0 ? 2 : 1,
                    },
                    title: { display: true, text: 'Δ from average', color: '#475569', font: { size: 10 } },
                },
            },
        },
        plugins: [ignoredColBgPlugin, alignLinksPlugin],
    });
}
