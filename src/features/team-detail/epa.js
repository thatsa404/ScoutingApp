// Team detail, EPA side: the EPA timeline chart ('performance', coloured per event), the
// current-EPA card, and refreshEPADisplays, which re-renders every EPA/OPR surface after a
// change. Also per-team match ignores, which rewrite state.activeTBAData.
// Also the manual ceiling fit (runManualAnalysis).
// Registers window.setIgnoredMatch, setScoutingIgnore, runManualAnalysis.

import { state } from '../../core/state.js';
import { db } from '../../core/db.js';
import { getTeamIgnoredKeys } from '../../analytics/ignored.js';
import { computeLocalOPR } from '../../analytics/opr.js';
import { fitExponentialGrowth, getBootstrappedCeiling } from '../../analytics/ceiling.js';
import { destroyChart, replaceChart } from '../../core/charts.js';
import { renderMatchesTab } from './matches.js';
import { renderOverview } from './overview.js';
import { renderScoutingTab } from './scouting.js';
import { renderTBADetail } from './tba.js';
import { renderAtAGlance, displayTBATeams, displayTeams } from '../home/dashboard.js';
import { isLocalEpaEnabled, teamHasSbEventData, computeLocalEPA } from '../event/local-epa.js';
import { renderPickList } from '../picks/picklist.js';
import { renderDraft } from '../picks/draft.js';
import { displayScoutingTeams } from '../scouting/data-tab.js';

export function refreshDetailEpaCard(team) {
    const card = document.getElementById('detailEpaCard');
    if (!card || !team) return;
    card.innerHTML = `
        <label style="color:#888; font-size:0.8em;">${isLocalEpaEnabled() && !teamHasSbEventData(team) ? 'LOCAL EPA' : 'CURRENT EPA'}</label>
        <div style="font-size:1.5em; font-weight:bold;">${team.currentEPA != null ? team.currentEPA.toFixed(1) : '0'}</div>
    `;
}

export async function refreshEPADisplays(teamNumber) {
    await Promise.all([
        displayTeams(),
        displayTBATeams(),
        displayScoutingTeams(),
        renderAtAGlance(),
        renderPickList(),
        renderDraft(),
        teamNumber != null ? renderTBADetail(String(teamNumber), state.activeTBAData) : Promise.resolve(),
        teamNumber != null ? renderScoutingTab(String(teamNumber))               : Promise.resolve(),
        teamNumber != null && state.activeTeamData
            ? renderOverview(state.activeTeamData, state.activeTBAData) : Promise.resolve(),
    ]);
    refreshDetailEpaCard(state.activeTeamData);
}

// Toggle a match key in/out of a team's individual ignore list.
// matchKey === null clears all ignored keys.
window.setIgnoredMatch = async function (teamNumber, matchKey) {
    const pk = parseInt(teamNumber);
    const current = await db.tbaTeams.get(pk);
    let keys = getTeamIgnoredKeys(current);

    if (matchKey === null) {
        keys = [];
    } else if (keys.includes(matchKey)) {
        keys = keys.filter(k => k !== matchKey);
    } else {
        keys = [...keys, matchKey];
    }

    let adjustedOPR = null;
    if (keys.length > 0) {
        const allTBATeams = await db.tbaTeams.toArray();
        const allMatches  = await db.matches.toArray();
        const allTeamNums = allTBATeams.map(t => t.teamNumber);
        const globalIgnored = new Set(allMatches.filter(m => m.globallyIgnored).map(m => m.key));
        const keySet = new Set(keys);
        const subset = allMatches.filter(m =>
            (m.redScore ?? -1) >= 0 && (m.blueScore ?? -1) >= 0 &&
            !globalIgnored.has(m.key) && !keySet.has(m.key)
        );
        const result = computeLocalOPR(subset, allTeamNums);
        const idx = allTeamNums.findIndex(n => n === pk);
        if (result && idx !== -1) adjustedOPR = result[idx];
    }

    await db.tbaTeams.update(pk, {
        ignoredMatchKeys: keys.length > 0 ? keys : null,
        ignoredMatchKey:  null,
        adjustedOPR:      keys.length > 0 ? adjustedOPR : null,
    });
    state.activeTBAData = await db.tbaTeams.get(pk);
    if (isLocalEpaEnabled()) {
        await computeLocalEPA(); // recomputes for all local teams; calls refreshEPADisplays internally
    } else {
        await refreshEPADisplays(teamNumber);
    }
    // Refresh the performance chart if the matches tab is currently open for this team
    if (state.lastDetailTab === 'matches' && state.activeTeamData?.teamNumber === pk) {
        await renderMatchesTab(pk, 'matches-tab-perf-chart');
    }
};

window.setScoutingIgnore = async function (teamNumber, active) {
    const pk = parseInt(teamNumber);
    await db.tbaTeams.update(pk, { scoutingIgnoreActive: active || null });
    state.activeTBAData = await db.tbaTeams.get(pk);
    await refreshEPADisplays(teamNumber);
};

export function renderChart(team) {
    const ctx = document.getElementById('performanceChart').getContext('2d');
    destroyChart('performance');

    const playedMatches = (team.rawStatboticsData || []).filter(m => m.epa?.post);
    const epaData = playedMatches.map(m => m.epa.post);
    const eventLabels = playedMatches.map(m => m.event);

    const isMobile = document.body.classList.contains('mobile-ui');

    // Use the currently-active event key (from the input field) rather than team.eventKey,
    // which can be stale when statbotics fails to update the record for the current year.
    const activeEventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase() || team.eventKey;
    const localTimeline = isLocalEpaEnabled() ? (team.localEPATimeline || []) : [];
    const showLocalPoints = isLocalEpaEnabled() && activeEventKey &&
        !teamHasSbEventData(team) &&
        (localTimeline.length > 0 || team.currentEPA != null);
    const localColor = showLocalPoints ? getEventColor(activeEventKey) : null;

    const chartLabels = epaData.map((_, i) => `M${i + 1}`);
    if (showLocalPoints) {
        if (localTimeline.length > 0) {
            localTimeline.forEach(pt => chartLabels.push(pt.label));
        } else {
            chartLabels.push(activeEventKey.toUpperCase()); // pre-event baseline, no matches yet
        }
    }

    const datasets = [{
        label: 'Match EPA',
        data: epaData,
        showLine: false,
        pointRadius: isMobile ? 2.5 : 5,
        pointHoverRadius: isMobile ? 4 : 7,
        pointBackgroundColor: eventLabels.map(ev => getEventColor(ev)),
        pointBorderColor: eventLabels.map(ev => getEventColor(ev))
    }];

    if (showLocalPoints) {
        const localData = new Array(epaData.length).fill(null);
        if (localTimeline.length > 0) {
            localTimeline.forEach(pt => localData.push(pt.epa));
        } else {
            localData.push(team.currentEPA); // pre-event baseline dot
        }
        datasets.push({
            label: `${activeEventKey.toUpperCase()} (Est)`,
            data: localData,
            showLine: false,
            pointRadius: isMobile ? 2.5 : 4,
            pointHoverRadius: isMobile ? 4 : 6,
            pointBackgroundColor: 'transparent',
            pointBorderColor: localColor,
            pointBorderWidth: 3,
        });
    }

    if (team.analysis && team.analysis.rawParams) {
        const trendData = new Array(epaData.length).fill(null);
        const { A, B, k } = team.analysis.rawParams;
        const startIndex = team.analysis.startIndex;

        // How many matches are in our specific selection?
        const selectionLength = team.analysis.rawParams.n;

        // We use x = i + 1 to match the new "Preferred" math engine
        for (let i = 0; i < selectionLength; i++) {
            const x = i + 1;
            const y = A - B * Math.exp(-k * x);
            trendData[startIndex + i] = y;
        }

        datasets.push({
            label: 'Projected Ceiling (Range)',
            data: trendData,
            borderColor: '#4ade80',
            borderDash: [5, 5],
            pointRadius: 0,
            fill: false,
            spanGaps: false // Keeps the line strictly within the range
        });
    }

    replaceChart('performance', ctx, {
        type: 'line',
        data: {
            labels: chartLabels,
            datasets: datasets
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            layout: { padding: { bottom: 8 } },
            plugins: {
                legend: {
                    labels: {
                        // Custom legend to show event colors
                        generateLabels: (chart) => {
                            const playedMatches = (team.rawStatboticsData || []).filter(m => m.epa?.post);
                            const uniqueEvents = [...new Set(playedMatches.map(m => m.event))];

                            const labels = uniqueEvents.map(ev => ({
                                text: ev.toUpperCase(),
                                fillStyle: getEventColor(ev),
                                strokeStyle: getEventColor(ev),
                                lineWidth: 0,
                                fontColor: '#f8fafc'
                            }));

                            if (showLocalPoints) {
                                labels.push({
                                    text: `${activeEventKey.toUpperCase()} (Est)`,
                                    fillStyle: 'transparent',
                                    strokeStyle: localColor,
                                    lineWidth: 2,
                                    fontColor: '#f8fafc'
                                });
                            }

                            return labels;
                        }
                    }
                }
            },
            scales: {
                y: { grid: { color: '#333' }, ticks: { color: '#aaa' } },
                x: { grid: { display: false }, ticks: { color: '#aaa' } }
            }
        }
    });
}

// Global color map to keep event colors consistent across the app
export const eventColorCache = {};

export const palette = ['#3b82f6', '#f59e0b', '#ef4444', '#10b981', '#8b5cf6', '#ec4899', '#06b6d4'];

export function getEventColor(eventKey) {
    if (!eventColorCache[eventKey]) {
        // If we haven't seen this event yet, pick the next color from the palette
        const index = Object.keys(eventColorCache).length % palette.length;
        eventColorCache[eventKey] = palette[index];
    }
    return eventColorCache[eventKey];
}

// The team detail's "Calculate Ceiling" button: fits the ceiling over a chosen match range
// of the team's EPA timeline, stores it on the team and redraws.
export async function runManualAnalysis() {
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
}
window.runManualAnalysis = runManualAnalysis;
