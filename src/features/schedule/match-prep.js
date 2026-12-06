// Match prep view (#matchPrepView): both alliances' team cards, the prep chart, prep notes
// and the scouting breakdown, plus focused-team highlighting across schedule and prep.
// Writes window.currentFocusedTeam. Registers window.viewMatchPrep, closePrepView,
// highlightTeam, refreshPrepHighlight, open/closeScoutingBreakdown, togglePrepNote,
// togglePrepNoteView, showPrepNoteEditor, savePrepNote, cancelPrepNoteEditor, deletePrepNote.

import { db } from '../../core/db.js';
import { OWN_TEAM, epaRankTier, tierBadge, ownStar } from '../../ui/team-chips.js';
import { pushCurrentRightPanel, pushNavState, popRightPanel } from '../../core/nav.js';
import { getTeamNote, NOTE_BTN, noteDisplayText, allNoteDisplayLines, NOTE_TA_STYLE, saveTeamNote } from '../scouting/notes.js';
import { escapeMobileText } from '../../core/format.js';
import { processScoutingData, indexObservationsByMatch, fuseScoutingWithTBA } from '../../../games/registry.js';
import { getScoutingColumnOverrides } from '../../api/sheets.js';
import { destroyChart, replaceChart, getChart } from '../../core/charts.js';
import { deduplicateTeamRows } from '../scouting/fusion.js';
import { applyScheduleFilter } from './schedule.js';
import { localEpaBadge } from '../event/local-epa.js';
import { switchView } from '../shell.js';
import { renderWatchList } from '../watchlist/panel.js';

let currentPrepMatch = null;

export async function viewMatchPrep(matchKey) {
    const match = await db.matches.get(matchKey);
    if (!match) return;
    currentPrepMatch = match;

    document.getElementById('prepMatchLabel').innerText = `Match Prep: Qual ${match.matchNumber}`;
    const ownAlliance = (match.red || []).map(String).includes(OWN_TEAM) ? 'red' : (match.blue || []).map(String).includes(OWN_TEAM) ? 'blue' : null;
    const prepContainer = document.querySelector('#matchPrepView .prep-container');
    prepContainer?.classList.toggle('own-blue', ownAlliance === 'blue');
    prepContainer?.classList.toggle('own-red', ownAlliance === 'red');
    const redHeader = document.querySelector('#matchPrepView .red-prep .alliance-header-large');
    const blueHeader = document.querySelector('#matchPrepView .blue-prep .alliance-header-large');
    if (redHeader) redHeader.textContent = ownAlliance === 'red' ? 'Red Alliance · You' : 'Red Alliance';
    if (blueHeader) blueHeader.textContent = ownAlliance === 'blue' ? 'Blue Alliance · You' : 'Blue Alliance';
    const isSplit = document.body.classList.contains('split-ui');
    if (isSplit) {
        pushCurrentRightPanel();
        document.getElementById('splitRightPanel').style.display = 'none';
        document.getElementById('matchPrepView').style.display = 'block';
    } else {
        switchView('matchPrepView');
        pushNavState('matchPrep');
    }

    // Preload all teams to compute overall tiers
    const allTeamsForTier = await db.teams.toArray();
    const overallTierOf = (team) => {
        const myVal = team.analysis?.ceiling != null ? parseFloat(team.analysis.ceiling) : (team.currentEPA || 0);
        return epaRankTier(allTeamsForTier, myVal,
            t => t.analysis?.ceiling != null ? parseFloat(t.analysis.ceiling) : (t.currentEPA || 0));
    };

    // Helper to get team data and return a stats object
    const getTeamStats = async (teamNum) => {
        const team = await db.teams.get(parseInt(teamNum));
        return {
            number: teamNum,
            total: team?.currentEPA || 0,
            auto: team?.autoEPA || 0,
            teleop: team?.teleopEPA || 0,
            endgame: team?.endgameEPA || 0
        };
    };

    // 1. Calculate Alliance Totals
    const redTeamsData = await Promise.all(match.red.map(num => getTeamStats(num)));
    const blueTeamsData = await Promise.all(match.blue.map(num => getTeamStats(num)));

    // 2. Render the Comparison Chart
    renderPrepChart(redTeamsData, blueTeamsData);

    // 2. Helper function to build a team card
    const createTeamCard = async (teamNum, matchNumber = null) => {
        const team = await db.teams.get(parseInt(teamNum));

        // 1. DATA CLEANUP: Force both to strings and trim any whitespace
        const globalFocus = (window.currentFocusedTeam || "").toString().trim();
        const currentCardTeam = (teamNum || "").toString().trim();

        // 2. THE CHECK:
        const isFocused = (globalFocus !== "" && globalFocus === currentCardTeam);

        // 3. LOGGING: Keep this in for one refresh to see the truth in the console
        console.log(`Comparing: [${globalFocus}] to [${currentCardTeam}] -> Result: ${isFocused}`);

        const focusClass = isFocused ? 'highlight-active' : '';

        // Fallback if team data hasn't been synced yet
        if (!team) {
            const encoded = encodeURIComponent(String(teamNum));
            const tba = await db.tbaTeams.get(parseInt(teamNum, 10));
            const fallbackStat = tba?.opr != null ? ` · OPR ${Number(tba.opr).toFixed(1)}` : '';
            return `<div class="prep-team-card">
                <button class="prep-missing-team" onclick="openMobileTeamProfile('${encoded}')">Team ${escapeMobileText(teamNum)}${fallbackStat}</button>
                <p>No Statbotics profile is cached. Open available match and TBA information.</p>
            </div>`;
        }

        const tier = overallTierOf(team);
        const hasNote = !!getTeamNote(teamNum, matchNumber)?.text;
        const qmArg = matchNumber != null ? matchNumber : 'null';

        const autoEPA = Number(team.autoEPA || 0).toFixed(1);
        const teleopEPA = Number(team.teleopEPA || 0).toFixed(1);
        const endgameEPA = Number(team.endgameEPA || 0).toFixed(1);
        return `
        <div class="prep-team-card ${focusClass}" id="prep-card-${teamNum}">
            <div class="prep-card-header" onclick="openMobileTeamProfile('${encodeURIComponent(String(teamNum))}')" style="cursor:pointer;">
                <div class="header-left">
                    <span class="prep-team-number">${teamNum}</span>
                    <div class="prep-team-meta">
                        <span style="color:#cbd5e1;font-size:0.82em;font-weight:600;">${escapeMobileText(team.teamName || `Team ${teamNum}`)}</span>
                        <span style="color:#94a3b8;font-size:0.78em;font-weight:600;">EPA ${Number(team.currentEPA || 0).toFixed(1)}${localEpaBadge(team)}</span>
                    </div>
                </div>
                ${tierBadge(tier, 'prep-tier-badge', 'Tier')}
            </div>
            <div class="prep-quick-stats"><span>Auto ${autoEPA}</span><span>Teleop ${teleopEPA}</span><span>Endgame ${endgameEPA}</span></div>

            <div class="prep-action-btns" style="display:flex;gap:8px;margin-top:10px;">
                <button onclick="viewTeamDetail(${teamNum})" style="flex:1;background:#1e293b;color:#94a3b8;border:1px solid #334155;border-radius:6px;padding:7px;font-size:0.82em;font-weight:600;cursor:pointer;">View Profile</button>
                <button id="note-toggle-btn-${teamNum}" onclick="togglePrepNote('${teamNum}')" style="flex:1;background:#1e293b;color:#94a3b8;border:1px solid ${hasNote ? '#3b82f6' : '#334155'};border-radius:6px;padding:7px;font-size:0.82em;font-weight:600;cursor:pointer;">${hasNote ? 'Note ▾' : 'Notes ▾'}</button>
            </div>
            <div id="prep-note-section-${teamNum}" data-view-all="false" style="display:none;margin-top:8px;">
                <div style="display:flex;justify-content:flex-end;margin-bottom:5px;">
                    <button id="note-view-toggle-${teamNum}" onclick="togglePrepNoteView('${teamNum}', ${qmArg})" style="background:none;border:1px solid #334155;color:#64748b;border-radius:4px;padding:2px 8px;font-size:0.72em;cursor:pointer;">Show All</button>
                </div>
                <div id="prep-note-content-${teamNum}">
                    ${renderPrepNoteSection(teamNum, matchNumber)}
                </div>
            </div>
        </div>
    `;
    };

    // 3. Populate Red and Blue Lists
    const redCards = await Promise.all(match.red.map(num => createTeamCard(num, match.matchNumber)));
    const blueCards = await Promise.all(match.blue.map(num => createTeamCard(num, match.matchNumber)));

    document.getElementById('redPrepList').innerHTML = redCards.join('');
    document.getElementById('bluePrepList').innerHTML = blueCards.join('');
}
window.viewMatchPrep = viewMatchPrep;

window.openScoutingBreakdown = async function () {
    if (!currentPrepMatch) return;
    const modal   = document.getElementById('scoutingBreakdownModal');
    const content = document.getElementById('scoutingBreakdownContent');
    modal.style.display = 'block';
    pushNavState('scoutingBreakdown');
    content.innerHTML = '<p style="color:#64748b;text-align:center;margin-top:40px;">Loading…</p>';

    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    const rawStr   = localStorage.getItem(`scoutingData_${eventKey}`);
    if (!rawStr) {
        content.innerHTML = '<p style="color:#64748b;padding:20px;">No scouting data synced for this event.</p>';
        return;
    }
    const processed = processScoutingData(eventKey, JSON.parse(rawStr), getScoutingColumnOverrides(eventKey));
    if (!processed || !processed.config.displayFields) {
        content.innerHTML = '<p style="color:#64748b;padding:20px;">No scouting comparison available for this game.</p>';
        return;
    }

    const { config, byTeam } = processed;
    const redTeams  = currentPrepMatch.red  || [];
    const blueTeams = currentPrepMatch.blue || [];
    const allTeams  = [...redTeams, ...blueTeams];

    const tbaMatches = await db.matches.where('eventKey').equals(eventKey).toArray();
    const tbaByMatch = {};
    const hasTBABreakdowns = tbaMatches.some(m => m.redBreakdown);
    if (hasTBABreakdowns && config.enrichAggregateWithTBA) {
        for (const m of tbaMatches) tbaByMatch[m.matchNumber] = m;
    }

    const teamStats = {};
    for (const tn of allTeams) {
        const rows = byTeam[String(tn)];
        if (rows?.length) {
            const { rows: deduped } = deduplicateTeamRows(rows);
            const stats = config.aggregateTeam(deduped);
            if (hasTBABreakdowns && config.enrichAggregateWithTBA) {
                config.enrichAggregateWithTBA(String(tn), deduped, stats, tbaByMatch);
            }
            teamStats[tn] = stats;
        } else {
            teamStats[tn] = null;
        }
    }

    const fmtVal = (stats, field) => {
        if (!stats) return '<span style="color:#334155;">N/A</span>';
        const v = stats[field.key];
        if (v == null) return '<span style="color:#475569;">—</span>';
        if (field.suffix === '%') return `${Math.round(v)}%`;
        if (field.decimals != null) return v.toFixed(field.decimals);
        return String(Math.round(v));
    };

    // ── Radar chart ───────────────────────────────────────────────────────────
    // Fuse each team to get autoFuelFused, then combine with autoClimbPts for auto EPA.
    const allByMatch = indexObservationsByMatch(processed.observations);
    const teamEPABreakdown = {};
    const teamAutoEPA = {};
    for (const tn of allTeams) {
        const agg  = teamStats[tn];
        if (!agg) { teamAutoEPA[tn] = 0; teamEPABreakdown[tn] = { total: 0 }; continue; }
        const rows = byTeam[String(tn)];
        const { rows: deduped } = deduplicateTeamRows(rows);
        const fused = hasTBABreakdowns
            ? fuseScoutingWithTBA(String(tn), deduped, allByMatch, tbaMatches, config)
            : { available: false };
        const fs = fused.available ? fused.stats : {};
        const merged = { ...agg, ...fs };
        const bd = config.computeFusedEPABreakdown?.(merged) ?? { auto: agg.autoClimbPts ?? 0, total: 0 };
        teamAutoEPA[tn] = bd.auto;
        teamEPABreakdown[tn] = bd;
    }
    const redPred  = redTeams.reduce((s, tn)  => s + (teamEPABreakdown[tn]?.total ?? 0), 0);
    const bluePred = blueTeams.reduce((s, tn) => s + (teamEPABreakdown[tn]?.total ?? 0), 0);
    const maxAutoEPA = Math.max(...Object.values(teamAutoEPA), 1);

    const radarAxes = [
        { label: 'Auto EPA',      fn: (s, tn) => teamAutoEPA[tn] / maxAutoEPA * 100 },
        { label: 'Endgame Climb', fn: (s)     => s?.climbPct ?? 0 },
        { label: 'Scoring Eff',   fn: (s)     => s?.avgScoringEff   != null ? (s.avgScoringEff   - 1) / 9 * 100 : 0 },
        { label: 'Shuttling Eff', fn: (s)     => s?.avgPassingSkill != null ? (s.avgPassingSkill - 1) / 9 * 100 : 0 },
        { label: 'Defense Eff',   fn: (s)     => s?.avgDefenseSkill != null ? (s.avgDefenseSkill - 1) / 9 * 100 : 0 },
        { label: 'Reliability',   fn: (s)     => 100 - (s?.pctDied ?? 0) },
    ];

    const redPalette  = ['rgba(239,68,68',  'rgba(248,113,113', 'rgba(252,165,165'];
    const bluePalette = ['rgba(59,130,246', 'rgba(96,165,250',  'rgba(147,197,253'];

    const makeDatasets = (teams, palette) => teams.map((tn, i) => {
        const stats = teamStats[tn];
        const c = palette[i];
        return {
            label: `${tn}${String(tn) === OWN_TEAM ? ' ★' : ''}`,
            data: radarAxes.map(ax => ax.fn(stats, tn)),
            borderColor: `${c},1)`,
            backgroundColor: `${c},0.08)`,
            pointBackgroundColor: `${c},1)`,
            pointRadius: 3,
            borderWidth: 2,
        };
    });

    // ── Table ─────────────────────────────────────────────────────────────────
    const thBase = 'padding:8px 10px;text-align:center;font-weight:700;font-size:0.82em;white-space:nowrap;border-bottom:2px solid';
    let tableHtml = `<div style="overflow-x:auto;"><table style="width:100%;border-collapse:collapse;">
        <thead><tr>
            <th style="padding:8px 10px;text-align:left;color:#475569;font-size:0.72em;border-bottom:2px solid #334155;"></th>
            ${redTeams.map(t  => `<th style="${thBase} #7f1d1d;color:#fca5a5;">${t}${ownStar(t)}</th>`).join('')}
            ${blueTeams.map(t => `<th style="${thBase} #1e3a8a;color:#93c5fd;">${t}${ownStar(t)}</th>`).join('')}
        </tr></thead>
        <tbody>`;

    for (const field of config.displayFields) {
        if (field.group) {
            tableHtml += `<tr style="background:#1e293b;">
                <td colspan="${1 + allTeams.length}" style="padding:5px 10px;color:#64748b;font-size:0.7em;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;">${field.group}</td>
            </tr>`;
            continue;
        }
        tableHtml += `<tr style="border-bottom:1px solid #1e293b;">
            <td style="padding:5px 10px;color:#94a3b8;font-size:0.8em;white-space:nowrap;">${field.label}</td>
            ${redTeams.map(t  => `<td style="padding:5px 10px;text-align:center;font-size:0.82em;">${fmtVal(teamStats[t],  field)}</td>`).join('')}
            ${blueTeams.map(t => `<td style="padding:5px 10px;text-align:center;font-size:0.82em;">${fmtVal(teamStats[t], field)}</td>`).join('')}
        </tr>`;
    }

    tableHtml += `</tbody></table></div>`;

    content.innerHTML = `
        <div style="display:flex;justify-content:center;gap:32px;margin-bottom:16px;font-weight:700;">
            <div style="text-align:center;">
                <div style="font-size:0.7em;font-weight:700;color:#fca5a5;letter-spacing:0.06em;margin-bottom:2px;">RED PREDICTED</div>
                <div style="font-size:1.6em;color:#f87171;">${Math.round(redPred)}</div>
            </div>
            <div style="align-self:center;color:#475569;font-size:0.9em;">vs</div>
            <div style="text-align:center;">
                <div style="font-size:0.7em;font-weight:700;color:#93c5fd;letter-spacing:0.06em;margin-bottom:2px;">BLUE PREDICTED</div>
                <div style="font-size:1.6em;color:#60a5fa;">${Math.round(bluePred)}</div>
            </div>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:16px;margin-bottom:20px;">
            <div style="flex:1;min-width:260px;text-align:center;">
                <div style="font-size:0.75em;font-weight:700;color:#fca5a5;letter-spacing:0.06em;margin-bottom:6px;">RED ALLIANCE</div>
                <canvas id="breakdownRadarRed"></canvas>
            </div>
            <div style="flex:1;min-width:260px;text-align:center;">
                <div style="font-size:0.75em;font-weight:700;color:#93c5fd;letter-spacing:0.06em;margin-bottom:6px;">BLUE ALLIANCE</div>
                <canvas id="breakdownRadarBlue"></canvas>
            </div>
        </div>
        ${tableHtml}
    `;

    // Render both radars after DOM is updated
    destroyChart('breakdownRadarRed');
    destroyChart('breakdownRadarBlue');

    const radarOptions = {
        responsive: true,
        aspectRatio: 1,
        layout: { padding: 0 },
        scales: {
            r: {
                min: 0, max: 100,
                ticks: { stepSize: 25, color: '#475569', backdropColor: 'transparent', font: { size: 10 } },
                grid:        { color: '#1e293b' },
                angleLines:  { color: '#334155' },
                pointLabels: {
                    color: '#94a3b8',
                    font: { size: 10 },
                    padding: 4,
                    callback: label => label.includes(' ') ? label.split(' ') : label,
                },
            },
        },
        plugins: {
            legend: {
                position: 'bottom',
                labels: { color: '#94a3b8', boxWidth: 12, font: { size: 11 }, padding: 8 },
            },
            tooltip: {
                callbacks: { label: ctx => `${ctx.dataset.label}: ${Math.round(ctx.raw)}` },
            },
        },
    };

    const axisLabels = radarAxes.map(a => a.label);
    replaceChart('breakdownRadarRed', document.getElementById('breakdownRadarRed').getContext('2d'), { type: 'radar', data: { labels: axisLabels, datasets: makeDatasets(redTeams,  redPalette)  }, options: radarOptions });
    replaceChart('breakdownRadarBlue', document.getElementById('breakdownRadarBlue').getContext('2d'), { type: 'radar', data: { labels: axisLabels, datasets: makeDatasets(blueTeams, bluePalette) }, options: radarOptions });
};

window.closeScoutingBreakdown = function () {
    document.getElementById('scoutingBreakdownModal').style.display = 'none';
    destroyChart('breakdownRadarRed');
    destroyChart('breakdownRadarBlue');
};

export function renderPrepChart(redTeams, blueTeams) {
    const ctx = document.getElementById('allianceComparisonChart').getContext('2d');

    destroyChart('prep');

    const redShades = ['#b91c1c', '#ef4444', '#f87171'];
    const blueShades = ['#1e3a8a', '#3b82f6', '#93c5fd'];

    const datasets = [
        ...redTeams.map((team, i) => {
            // Check if this specific team segment should be highlighted
            const isFocused = (window.currentFocusedTeam === team.number.toString());
            return {
                label: `Team ${team.number}`,
                data: [team.total, team.auto, team.teleop, team.endgame],
                backgroundColor: isFocused ? '#fde047' : redShades[i],
                borderColor: isFocused ? '#000' : 'transparent',
                borderWidth: isFocused ? 2 : 0,
                stack: 'Red'
            };
        }),
        ...blueTeams.map((team, i) => {
            const isFocused = (window.currentFocusedTeam === team.number.toString());
            return {
                label: `Team ${team.number}`,
                data: [team.total, team.auto, team.teleop, team.endgame],
                backgroundColor: isFocused ? '#fde047' : blueShades[i],
                borderColor: isFocused ? '#000' : 'transparent',
                borderWidth: isFocused ? 2 : 0,
                stack: 'Blue'
            };
        })
    ];

    replaceChart('prep', ctx, {
        type: 'bar',
        data: { labels: ['Total EPA', 'Auto', 'Teleop', 'Endgame'], datasets: datasets },
        options: {
            indexAxis: 'y',
            responsive: true,
            maintainAspectRatio: false,
            scales: {
                x: { stacked: true, grid: { color: '#334155' }, ticks: { color: '#94a3b8' } },
                y: { stacked: true, grid: { display: false }, ticks: { color: '#f8fafc', font: { weight: 'bold' } } }
            },
            plugins: {
                legend: { display: true, position: 'bottom', labels: { color: '#f8fafc', boxWidth: 12 } }
            }
        }
    });
}

window.closePrepView = function () {
    if (document.body.classList.contains('split-ui')) {
        document.getElementById('matchPrepView').style.display = 'none';
        if (!popRightPanel()) {
            document.getElementById('splitRightPanel').style.display = 'flex';
        }
    } else {
        switchView('scheduleView');
    }
};

export function renderPrepNoteSection(teamNum, qm) {
    const note = getTeamNote(teamNum, qm);
    const qmArg = qm != null ? qm : 'null';
    if (note?.text) {
        return `<div class="prep-note-display" style="color:#94a3b8;font-size:0.82em;line-height:1.4;padding:6px 8px;background:#0f172a;border-radius:4px;border-left:2px solid #3b82f6;white-space:pre-wrap;margin-bottom:6px;">${noteDisplayText(teamNum, qm)}</div>
            <div style="display:flex;gap:6px;">
                ${NOTE_BTN('Edit', '#334155', `showPrepNoteEditor('${teamNum}', ${qmArg})`)}
                ${NOTE_BTN('Delete', '#7f1d1d', `deletePrepNote('${teamNum}', ${qmArg})`)}
            </div>`;
    }
    const label = qm != null ? ` for QM ${qm}` : '';
    return `<div style="color:#475569;font-size:0.82em;margin-bottom:6px;font-style:italic;">No note${label}.</div>
        ${NOTE_BTN('Add Note', '#3b82f6', `showPrepNoteEditor('${teamNum}', ${qmArg})`)}`;
}

window.togglePrepNote = function (teamNum) {
    const section = document.getElementById(`prep-note-section-${teamNum}`);
    const btn = document.getElementById(`note-toggle-btn-${teamNum}`);
    if (!section) return;
    const opening = section.style.display === 'none';
    section.style.display = opening ? 'block' : 'none';
    if (btn) btn.textContent = btn.textContent.replace(/[▾▴]/, opening ? '▴' : '▾');
};

window.togglePrepNoteView = function (teamNum, qm) {
    const section = document.getElementById(`prep-note-section-${teamNum}`);
    const viewBtn = document.getElementById(`note-view-toggle-${teamNum}`);
    const content = document.getElementById(`prep-note-content-${teamNum}`);
    if (!section || !content) return;
    const showingAll = section.dataset.viewAll === 'true';
    if (showingAll) {
        section.dataset.viewAll = 'false';
        if (viewBtn) viewBtn.textContent = 'Show All';
        content.innerHTML = renderPrepNoteSection(teamNum, qm);
    } else {
        section.dataset.viewAll = 'true';
        if (viewBtn) viewBtn.textContent = 'This Match';
        const lines = allNoteDisplayLines(teamNum);
        content.innerHTML = lines.length
            ? `<div class="prep-note-display" style="color:#94a3b8;font-size:0.82em;line-height:1.6;white-space:pre-wrap;">${lines.join('\n')}</div>`
            : `<div style="color:#475569;font-size:0.82em;font-style:italic;">No notes for this team yet.</div>`;
    }
};

window.showPrepNoteEditor = function (teamNum, qm) {
    const content = document.getElementById(`prep-note-content-${teamNum}`);
    if (!content) return;
    const qmArg = qm != null ? qm : 'null';
    const existing = getTeamNote(teamNum, qm);
    content.innerHTML = `<textarea id="note-ta-${teamNum}" style="${NOTE_TA_STYLE}">${existing?.text ?? ''}</textarea>
        <div style="display:flex;gap:6px;margin-top:6px;">
            ${NOTE_BTN('Save', '#3b82f6', `savePrepNote('${teamNum}', ${qmArg})`)}
            ${NOTE_BTN('Cancel', '#334155', `cancelPrepNoteEditor('${teamNum}', ${qmArg})`)}
        </div>`;
    document.getElementById(`note-ta-${teamNum}`)?.focus();
};

window.savePrepNote = function (teamNum, qm) {
    const text = document.getElementById(`note-ta-${teamNum}`)?.value || '';
    saveTeamNote(teamNum, text, qm);
    const section = document.getElementById(`prep-note-section-${teamNum}`);
    const content = document.getElementById(`prep-note-content-${teamNum}`);
    if (section) section.dataset.viewAll = 'false';
    const viewBtn = document.getElementById(`note-view-toggle-${teamNum}`);
    if (viewBtn) viewBtn.textContent = 'Show All';
    if (content) content.innerHTML = renderPrepNoteSection(teamNum, qm);
    _updateNoteToggleBtn(teamNum, qm);
};

window.cancelPrepNoteEditor = function (teamNum, qm) {
    const content = document.getElementById(`prep-note-content-${teamNum}`);
    if (content) content.innerHTML = renderPrepNoteSection(teamNum, qm);
};

window.deletePrepNote = function (teamNum, qm) {
    saveTeamNote(teamNum, '', qm);
    const section = document.getElementById(`prep-note-section-${teamNum}`);
    const content = document.getElementById(`prep-note-content-${teamNum}`);
    if (section) section.dataset.viewAll = 'false';
    const viewBtn = document.getElementById(`note-view-toggle-${teamNum}`);
    if (viewBtn) viewBtn.textContent = 'Show All';
    if (content) content.innerHTML = renderPrepNoteSection(teamNum, qm);
    _updateNoteToggleBtn(teamNum, qm);
};

export function _updateNoteToggleBtn(teamNum, qm) {
    const btn = document.getElementById(`note-toggle-btn-${teamNum}`);
    if (!btn) return;
    const hasNote = !!getTeamNote(teamNum, qm)?.text;
    const isOpen = document.getElementById(`prep-note-section-${teamNum}`)?.style.display !== 'none';
    btn.textContent = `${hasNote ? 'Note' : 'Notes'} ${isOpen ? '▴' : '▾'}`;
    btn.style.borderColor = hasNote ? '#3b82f6' : '#334155';
}

window.highlightTeam = function (teamNumber) {
    const allCells = document.querySelectorAll('.red-cell, .blue-cell');
    const allRows = document.querySelectorAll('#scheduleBody tr');

    // 1. Clear previous
    allCells.forEach(cell => cell.classList.remove('highlight-active'));
    document.querySelectorAll('.mobile-team-chip').forEach(cell => cell.classList.remove('highlight-active'));
    allRows.forEach(row => row.classList.remove('row-highlight'));
    document.querySelectorAll('.mobile-match-card').forEach(card => card.classList.remove('is-focused'));

    // 2. Toggle check (using window.currentFocusedTeam)
    if (window.currentFocusedTeam === teamNumber.toString()) {
        window.currentFocusedTeam = null;
        window.refreshPrepHighlight(); // Keep these in sync
        if (document.getElementById('schedule-sub-watchlist')?.style.display !== 'none') renderWatchList();
        return;
    }

    // 3. Apply new
    const targets = document.querySelectorAll(`[data-team="${teamNumber}"]`);
    if (targets.length > 0) {
        targets.forEach(cell => {
            cell.classList.add('highlight-active');
            const parentRow = cell.closest('tr');
            if (parentRow) parentRow.classList.add('row-highlight');
            const card = cell.closest('.mobile-match-card');
            if (card) card.classList.add('is-focused');
        });

        window.currentFocusedTeam = teamNumber.toString();
    }

    // 4. Update the Prep cards if they are currently visible
    window.refreshPrepHighlight();
    applyScheduleFilter();
    if (document.getElementById('schedule-sub-watchlist')?.style.display !== 'none') renderWatchList();
};

window.refreshPrepHighlight = function () {
    const allCards = document.querySelectorAll('.prep-team-card');

    // 1. Update the Team Cards
    allCards.forEach(card => {
        const teamNumEl = card.querySelector('.prep-card-header .prep-team-number');
        if (!teamNumEl) return;
        const teamNum = teamNumEl.innerText;
        if (window.currentFocusedTeam === teamNum) {
            card.classList.add('highlight-active');
        } else {
            card.classList.remove('highlight-active');
        }
    });

    // 2. Update the Chart segments
    if (getChart('prep')) {
        const redShades = ['#b91c1c', '#ef4444', '#f87171'];
        const blueShades = ['#1e3a8a', '#3b82f6', '#93c5fd'];

        getChart('prep').data.datasets.forEach((dataset, index) => {
            // Extract the team number from the label "Team 1768"
            const teamNum = dataset.label.replace('Team ', '');
            const isFocused = (window.currentFocusedTeam === teamNum);

            if (dataset.stack === 'Red') {
                dataset.backgroundColor = isFocused ? '#fde047' : redShades[index % 3];
            } else {
                // Blue teams are the 4th, 5th, and 6th datasets
                dataset.backgroundColor = isFocused ? '#fde047' : blueShades[(index - 3) % 3];
            }

            // Add a border to the highlighted segment to make it "pop"
            dataset.borderColor = isFocused ? '#000' : 'transparent';
            dataset.borderWidth = isFocused ? 2 : 0;
        });

        getChart('prep').update();
    }
};
