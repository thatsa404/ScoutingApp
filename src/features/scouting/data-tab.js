// Data screen: its tab switcher (Statbotics/TBA/Scouting/Routes/Algorithms), the chart
// show/hide toggle, the Home tab's scouting-sheet setup card (renderScoutingSection) and the
// Scouting tab's team table, chart and sub-tabs. Exported lets are UI state; rtrack reads
// dataChartVisible. Registers window.switchDataTab, toggleDataChart, switchScoutingSubTab,
// displayScoutingTeams, sortScoutingBy, setScoutingTableView, setScoutingTableFormat.

import { getScoutingSource, getPitSource, getScoutingColumnOverrides } from '../../api/sheets.js';
import { getGameConfig, processScoutingData } from '../../../games/registry.js';
import { updateOBEStatus } from './archive.js';
import { positionMobileSubTabs } from '../../core/ui-prefs.js';
import { renderRouteMetricsTab } from '../rtrack/route-metrics.js';
import { destroyChart, replaceChart } from '../../core/charts.js';
import { db } from '../../core/db.js';
import { getTeamIgnoredKeys } from '../../analytics/ignored.js';
import { deduplicateTeamRows, refilteredFusedStats, computeScoutingFusion } from './fusion.js';
import { TIER_STYLE, tierBadge, ownStar } from '../../ui/team-chips.js';
import { renderCurationTab } from './curation.js';
import { renderNotesTab } from './notes.js';

export function renderScoutingSection() {
    const container = document.getElementById('scouting-data-section');
    if (!container) return;
    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();

    if (!eventKey) {
        container.innerHTML = `<p style="color:#475569;font-size:0.85em;margin:0;">Enter an event key above to configure scouting data.</p>`;
        return;
    }

    const source    = getScoutingSource(eventKey);
    const isLive    = source?.startsWith('http');
    const hasData   = !!localStorage.getItem(`scoutingData_${eventKey}`);
    const lastSync  = localStorage.getItem('lastSync_scoutingData');
    const gameConfig = getGameConfig(eventKey);
    const noConfig  = !gameConfig;

    const pitSource = getPitSource(eventKey);

    if (!source) {
        const hasPitData  = !!localStorage.getItem(`pitData_${eventKey}`);
        const pitLastSync = localStorage.getItem('lastSync_pitData');
        const pitSyncStatus = pitLastSync && hasPitData ? `Last sync: ${pitLastSync}` : hasPitData ? 'Data loaded' : 'No data yet';
        const pitSectionHtml = pitSource
            ? `<div>
                   <div style="color:#94a3b8;font-size:0.75em;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;margin-bottom:6px;">Pit Scouting</div>
                   <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px;">
                       <span style="color:#34d399;font-size:0.78em;font-weight:700;">● Configured</span>
                   </div>
                   <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;">
                       <button id="btn-syncPitData" onclick="syncPitData()">Sync Pit Data</button>
                       <span id="pit-sync-status" style="color:#475569;font-size:0.78em;">${pitSyncStatus}</span>
                   </div>
               </div>`
            : `<div>
                   <div style="color:#94a3b8;font-size:0.75em;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;margin-bottom:6px;">Pit Scouting</div>
                   <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                       <input type="text" id="pitUrlInput" placeholder="Sheet ID or Google Sheets URL"
                           style="flex:1;min-width:260px;padding:8px 10px;border-radius:4px;border:1px solid #334155;background:#0f172a;color:#f8fafc;font-size:0.85em;">
                       <button onclick="savePitSheetUrl()">Save</button>
                   </div>
               </div>`;
        container.innerHTML = `
            <p style="color:#64748b;font-size:0.85em;margin:0 0 10px;">No match sheet configured for <strong style="color:#f8fafc;">${eventKey}</strong>.</p>
            <div style="display:flex;flex-direction:column;gap:10px;">
                <div>
                    <div style="color:#94a3b8;font-size:0.75em;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;margin-bottom:6px;">Match Scouting</div>
                    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                        <input type="text" id="scoutingUrlInput" placeholder="Sheet ID or Google Sheets URL"
                            style="flex:1;min-width:260px;padding:8px 10px;border-radius:4px;border:1px solid #334155;background:#0f172a;color:#f8fafc;font-size:0.85em;">
                        <button onclick="saveScoutingSheetUrl()">Save</button>
                    </div>
                </div>
                ${pitSectionHtml}
            </div>`;
        return;
    }

    const matchBadge = isLive
        ? `<span style="color:#34d399;font-size:0.78em;font-weight:700;">● Live Sheet</span>`
        : `<span style="color:#60a5fa;font-size:0.78em;font-weight:700;">● Archive</span>`;
    const gameLabel = noConfig
        ? `<span style="color:#fbbf24;font-size:0.78em;">⚠ No game config for ${eventKey.match(/^\d{4}/)?.[0] ?? '?'}</span>`
        : `<span style="color:#64748b;font-size:0.78em;">Game: <strong style="color:#94a3b8;">${gameConfig.name} ${gameConfig.year}</strong></span>`;

    const hasPitData   = !!localStorage.getItem(`pitData_${eventKey}`);
    const pitLastSync  = localStorage.getItem('lastSync_pitData');
    const syncStatus    = lastSync && hasData ? `Last sync: ${lastSync}` : hasData ? 'Data loaded' : 'No data yet';
    const pitSyncStatus = pitLastSync && hasPitData ? `Last sync: ${pitLastSync}` : hasPitData ? 'Data loaded' : 'No data yet';

    const pitBlock = pitSource
        ? `<div style="display:flex;flex-direction:column;gap:6px;margin-top:10px;padding-top:10px;border-top:1px solid #1e293b;">
               <div style="display:flex;align-items:center;gap:8px;">
                   <span style="color:#64748b;font-size:0.85em;min-width:100px;">Pit Scouting</span>
                   <span style="color:#34d399;font-size:0.78em;font-weight:700;">● Configured</span>
               </div>
               <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;">
                   <button id="btn-syncPitData" onclick="syncPitData()">Sync Pit Data</button>
                   <span id="pit-sync-status" style="color:#475569;font-size:0.78em;">${pitSyncStatus}</span>
               </div>
           </div>`
        : `<div style="margin-top:10px;padding-top:10px;border-top:1px solid #1e293b;">
               <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                   <span style="color:#64748b;font-size:0.85em;min-width:100px;">Pit Scouting</span>
                   <input type="text" id="pitUrlInput" placeholder="Sheet ID or Google Sheets URL"
                       style="flex:1;min-width:220px;padding:8px 10px;border-radius:4px;border:1px solid #334155;background:#0f172a;color:#f8fafc;font-size:0.85em;">
                   <button onclick="savePitSheetUrl()">Save</button>
               </div>
           </div>`;

    container.innerHTML = `
        <div style="margin-bottom:12px;">
            <div style="display:flex;flex-direction:column;gap:6px;">
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                    <span style="color:#64748b;font-size:0.85em;min-width:100px;">Match Scouting</span>
                    ${matchBadge}
                    ${gameLabel}
                    <button onclick="changeScoutingSheetUrl()" style="background:transparent;border:1px solid #334155;color:#94a3b8;font-size:0.75em;padding:3px 8px;">Change link</button>
                    ${localStorage.getItem(`scoutingSheetUrl_${eventKey}`)
                        ? `<button onclick="removeScoutingSheetUrl()" style="background:transparent;border:1px solid #334155;color:#f87171;font-size:0.75em;padding:3px 8px;">Remove</button>`
                        : ''}
                </div>
                <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;">
                    <button id="btn-syncScoutingData" onclick="syncScoutingData()">Sync Match Data</button>
                    <span id="scouting-sync-status" style="color:#475569;font-size:0.78em;">${syncStatus}</span>
                </div>
            </div>
            ${pitBlock}
        </div>
        ${isLive ? `
        <div style="padding-top:10px;border-top:1px solid #1e293b;">
            <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
                <button id="scoutingAutoSyncBtn" onclick="toggleScoutingAutoSync()" style="background:#059669;">Start Auto-Sync</button>
                <select id="scoutingAutoSyncInterval" style="padding:7px 10px;border-radius:4px;border:1px solid #334155;background:#1e293b;color:#f8fafc;font-size:0.9rem;cursor:pointer;">
                    <option value="5">Every 5 min</option>
                    <option value="7">Every 7 min</option>
                    <option value="10">Every 10 min</option>
                </select>
                <span id="scoutingAutoSyncStatus" style="color:#94a3b8;font-size:0.85em;font-variant-numeric:tabular-nums;"></span>
            </div>
        </div>` : ''}`;

    updateOBEStatus(eventKey);
}

let currentDataTab = 'statbotics';

export let dataChartVisible = true;

window.toggleDataChart = function () {
    dataChartVisible = !dataChartVisible;
    const display = dataChartVisible ? '' : 'none';
    const label   = dataChartVisible ? 'Hide Chart' : 'Show Chart';
    ['statboticsChartContainer', 'tbaChartContainer', 'scoutingChartContainer', 'dashboardChartContainer', 'routeQuadrantContainer']
        .forEach(id => { const el = document.getElementById(id); if (el) el.style.display = display; });
    ['dataChartToggleBtn', 'dashboardChartToggleBtn']
        .forEach(id => { const el = document.getElementById(id); if (el) el.textContent = label; });
};

window.switchDataTab = function (tab) {
    currentDataTab = tab;
    // In button order: the active-state toggle below matches buttons to this by index.
    const DATA_TABS = ['statbotics', 'tba', 'scouting', 'routes', 'algorithms'];
    DATA_TABS.forEach(t => {
        document.getElementById(`data-tab-${t}`).style.display = t === tab ? 'block' : 'none';
    });
    document.querySelectorAll('#dataTabs .detail-tab-btn').forEach((btn, i) => {
        btn.classList.toggle('active', DATA_TABS[i] === tab);
    });
    positionMobileSubTabs();
    if (tab === 'routes') renderRouteMetricsTab();
    if (tab === 'scouting') {
        displayScoutingTeams();   // immediate render from cache or raw scouting
        computeScoutingFusion();  // async — re-renders when fusion completes
    }
};

let scoutingSortCol = 'total';

let scoutingSortDir = 1;

let scoutingTableView   = 'epa';    // 'epa' | 'functional'

let scoutingTableFormat = 'tiered'; // 'tiered' | 'gradient'

window.sortScoutingBy = function (col) {
    if (scoutingSortCol === col) scoutingSortDir *= -1;
    else { scoutingSortCol = col; scoutingSortDir = col === 'teamNumber' ? -1 : 1; }
    displayScoutingTeams();
};

window.setScoutingTableView = function (view) {
    scoutingTableView = view;
    displayScoutingTeams();
};

window.setScoutingTableFormat = function (fmt) {
    scoutingTableFormat = fmt;
    displayScoutingTeams();
};

export function renderScoutingChart(rows) {
    const ctx = document.getElementById('scoutingComparisonChart').getContext('2d');
    destroyChart('scouting');
    const isMobile = document.body.classList.contains('mobile-ui');
    const labels = rows.map(r => r.teamNumber);
    replaceChart('scouting', ctx, {
        type: 'bar',
        data: {
            labels,
            datasets: [
                { label: 'Auto',    data: rows.map(r => r.auto.toFixed(1)),    backgroundColor: '#f59e0b', stack: 'epa' },
                { label: 'Teleop',  data: rows.map(r => r.teleop.toFixed(1)),  backgroundColor: '#3b82f6', stack: 'epa' },
                { label: 'Endgame', data: rows.map(r => r.endgame.toFixed(1)), backgroundColor: '#10b981', stack: 'epa' },
            ],
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            scales: {
                x: { stacked: true, grid: { display: false }, ticks: { color: '#94a3b8', font: { size: 10 } } },
                y: { stacked: true, beginAtZero: true, grid: { color: '#334155' }, ticks: { color: '#94a3b8' },
                     title: { display: true, text: 'Scouting EPA (pts/match)', color: '#94a3b8' } },
            },
            plugins: {
                legend: { position: 'top', labels: { color: '#f8fafc', usePointStyle: true } },
                tooltip: { mode: 'index', intersect: false },
            },
        },
    });
}

export async function displayScoutingTeams() {
    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    const table = document.getElementById('scoutingTeamTable');
    const body  = document.getElementById('scoutingTeamBody');
    if (!table || !body) return;

    const rawStr = localStorage.getItem(`scoutingData_${eventKey}`);
    if (!rawStr) { table.style.display = 'none'; return; }

    const processed = processScoutingData(eventKey, JSON.parse(rawStr), getScoutingColumnOverrides(eventKey));
    if (!processed || !processed.config.computeEPABreakdown) { table.style.display = 'none'; return; }

    const { config, byTeam } = processed;

    // Load cached fusion results if available
    const fusedCache = (() => {
        try { return JSON.parse(localStorage.getItem(`scoutingFusedStats_${eventKey}`)); } catch { return null; }
    })();

    const statusEl = document.getElementById('scouting-fusion-status');
    if (fusedCache && statusEl && !statusEl.textContent.includes('fused')) {
        const fusedCount = Object.values(fusedCache.teams).filter(r => r.available).length;
        statusEl.textContent = `${fusedCount}/${Object.keys(byTeam).length} teams fused · ${fusedCache.computed}`;
    }

    // When fusion data is present, filter to teams that appear in TBA match alliances.
    // Typo'd team numbers won't appear in any alliance and are excluded.
    let knownTeams = null;
    if (fusedCache) {
        const tbaMatches = await db.matches.where('eventKey').equals(eventKey).toArray();
        if (tbaMatches.length > 0) {
            knownTeams = new Set();
            for (const m of tbaMatches) {
                for (const t of [...(m.red || []), ...(m.blue || [])]) knownTeams.add(t);
            }
        }
    }

    // Load TBA team records so we can respect per-team scouting exclusions
    const allTBATeamsForScout = await db.tbaTeams.toArray();
    const tbaTeamMapForScout  = Object.fromEntries(allTBATeamsForScout.map(t => [String(t.teamNumber), t]));
    const allMatchesForScout  = await db.matches.toArray();

    // Build rows: use fused EPA breakdown when available, raw scouting otherwise
    let rows = Object.entries(byTeam)
        .filter(([teamNumber]) => !knownTeams || knownTeams.has(teamNumber))
        .map(([teamNumber, rawRows]) => {
        const tbaEntry = tbaTeamMapForScout[teamNumber];
        const scoutIgnoreKeys = tbaEntry?.scoutingIgnoreActive ? getTeamIgnoredKeys(tbaEntry) : [];
        let { rows: deduped } = deduplicateTeamRows(rawRows);
        let ignoredMatchNums = new Set();
        if (scoutIgnoreKeys.length > 0) {
            ignoredMatchNums = new Set(allMatchesForScout.filter(m => scoutIgnoreKeys.includes(m.key)).map(m => m.matchNumber));
            deduped = deduped.filter(r => !ignoredMatchNums.has(r.matchNumber));
        }
        const rawStats = config.aggregateTeam(deduped);
        const fusedResult = fusedCache?.teams?.[teamNumber];
        const effectiveFused = (fusedResult?.available && ignoredMatchNums.size > 0)
            ? refilteredFusedStats(fusedResult, ignoredMatchNums) : fusedResult;
        const isFused = effectiveFused?.available && config.computeFusedEPABreakdown;
        const breakdown = isFused
            ? config.computeFusedEPABreakdown(effectiveFused.stats)
            : config.computeEPABreakdown(rawStats);
        const funcVals = {};
        if (config.functionalColumns) {
            for (const col of config.functionalColumns) {
                funcVals[col.sortKey] = col.getValue(rawStats, effectiveFused) ?? null;
            }
        }
        return { teamNumber, matches: rawStats.matches, isFused, ...breakdown, ...funcVals };
    });

    // Sort
    rows.sort((a, b) => {
        const va = scoutingSortCol === 'teamNumber' ? parseInt(a.teamNumber) : (a[scoutingSortCol] ?? 0);
        const vb = scoutingSortCol === 'teamNumber' ? parseInt(b.teamNumber) : (b[scoutingSortCol] ?? 0);
        return (vb - va) * scoutingSortDir;
    });

    // Tier by scout EPA rank
    const sorted = [...rows].sort((a, b) => b.total - a.total);
    const tierOf = (tn) => {
        const i = sorted.findIndex(r => r.teamNumber === tn);
        return i < 8 ? 'S' : i < 20 ? 'A' : i < 32 ? 'B' : 'C';
    };

    renderScoutingChart([...rows].sort((a, b) => b.total - a.total));
    table.style.display = 'table';

    // Inject view + format toggles
    const toggleEl = document.getElementById('scouting-table-toggle');
    if (toggleEl) {
        const isEpa  = scoutingTableView === 'epa';
        const isTier = scoutingTableFormat === 'tiered';
        const btn = (label, onclick, active, activeColor = '#f8fafc') =>
            `<button onclick="${onclick}" style="border:none;padding:4px 12px;font-size:0.72em;cursor:pointer;font-weight:600;${active?`background:#1e293b;color:${activeColor}`:'background:transparent;color:#64748b'}">${label}</button>`;
        const viewPart = config.functionalColumns
            ? `<div style="display:inline-flex;gap:0;border:1px solid #334155;border-radius:5px;overflow:hidden;">
                   ${btn('EPA Breakdown', "window.setScoutingTableView('epa')",        isEpa,  '#f8fafc')}
                   ${btn('Functional',    "window.setScoutingTableView('functional')", !isEpa, '#60a5fa')}
               </div>`
            : '';
        const fmtPart = `<div style="display:inline-flex;gap:0;border:1px solid #334155;border-radius:5px;overflow:hidden;">
                   ${btn('Tiered',   "window.setScoutingTableFormat('tiered')",   isTier,  '#f8fafc')}
                   ${btn('Gradient', "window.setScoutingTableFormat('gradient')", !isTier, '#a78bfa')}
               </div>`;
        toggleEl.innerHTML = `<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">${viewPart}${fmtPart}</div>`;
    }

    // Update column headers to match view
    const theadRow = document.querySelector('#scoutingTeamTable thead tr');
    if (theadRow) {
        if (scoutingTableView === 'functional' && config.functionalColumns) {
            theadRow.innerHTML =
                `<th></th><th onclick="sortScoutingBy('teamNumber')" style="cursor:pointer;">Team ↕</th>` +
                config.functionalColumns.map(c =>
                    `<th onclick="sortScoutingBy('${c.sortKey}')" style="cursor:pointer;">${c.label} ↕</th>`
                ).join('') +
                `<th onclick="sortScoutingBy('matches')" style="cursor:pointer;">Matches ↕</th>`;
        } else {
            theadRow.innerHTML =
                `<th></th><th onclick="sortScoutingBy('teamNumber')" style="cursor:pointer;">Team ↕</th>` +
                `<th onclick="sortScoutingBy('total')" style="cursor:pointer;">Scout EPA ↕</th>` +
                `<th onclick="sortScoutingBy('auto')" style="cursor:pointer;">Auto ↕</th>` +
                `<th onclick="sortScoutingBy('teleop')" style="cursor:pointer;">Teleop ↕</th>` +
                `<th onclick="sortScoutingBy('endgame')" style="cursor:pointer;">Endgame ↕</th>` +
                `<th onclick="sortScoutingBy('matches')" style="cursor:pointer;">Matches ↕</th>`;
        }
    }

    const isFuncView  = scoutingTableView === 'functional' && config.functionalColumns;
    const isGradient  = scoutingTableFormat === 'gradient';

    // Per-column min/max for gradient shading
    const gradCols = isFuncView
        ? config.functionalColumns.map(c => c.sortKey)
        : ['total', 'auto', 'teleop', 'endgame'];
    const colMin = {}, colMax = {};
    if (isGradient) {
        for (const col of gradCols) {
            const vals = rows.map(r => r[col]).filter(v => v != null && isFinite(v));
            colMin[col] = vals.length > 0 ? Math.min(...vals) : 0;
            colMax[col] = vals.length > 0 ? Math.max(...vals) : 1;
        }
    }
    // Returns a CSS background declaration for a cell given its value and column key.
    // Interpolates hue green(142)→amber(42)→red(0) as value goes from best to worst.
    const gradBg = (val, col) => {
        if (!isGradient || val == null) return '';
        const range = colMax[col] - colMin[col];
        const t = range > 0 ? 1 - (val - colMin[col]) / range : 0.5;
        // RGB interpolation avoids hue-space paths that pass through unwanted colors.
        // Anchors: green rgb(35,67,47) → bg rgb(15,23,42) → red rgb(67,35,35)
        const p = t < 0.5 ? t * 2 : (t - 0.5) * 2;
        const r = t < 0.5 ? Math.round(35 - 20 * p) : Math.round(15 + 52 * p);
        const g = t < 0.5 ? Math.round(67 - 44 * p) : Math.round(23 + 12 * p);
        const b = t < 0.5 ? Math.round(47 -  5 * p) : Math.round(42 -  7 * p);
        return `background:rgb(${r},${g},${b});`;
    };

    body.innerHTML = rows.map(r => {
        const tier = tierOf(r.teamNumber);
        const rowStyle = isGradient
            ? `background:#0f172a;border-left:3px solid #334155;cursor:pointer;`
            : `background:${TIER_STYLE[tier].bg};border-left:6px solid ${TIER_STYLE[tier].color};cursor:pointer;`;
        const tierCell = isGradient
            ? `<td style="color:#475569;font-size:0.75em;font-weight:700;padding:4px 6px;">${tier}</td>`
            : `<td>${tierBadge(tier)}</td>`;

        if (isFuncView) {
            return `<tr style="${rowStyle}" onclick="viewTeamDetail(${r.teamNumber}, 'scouting')">
                ${tierCell}
                <td style="white-space:nowrap;"><strong>${r.teamNumber}</strong>${ownStar(r.teamNumber)}</td>
                ${config.functionalColumns.map(c => {
                    const val = r[c.sortKey];
                    const display = val == null ? '—'
                        : c.suffix === '%' ? Math.round(val) + '%'
                        : c.decimals != null ? val.toFixed(c.decimals)
                        : String(Math.round(val));
                    return `<td style="${gradBg(val, c.sortKey)}">${display}</td>`;
                }).join('')}
                <td style="color:#64748b;">${r.matches}</td>
            </tr>`;
        }
        const fusedDot = r.isFused
            ? `<span title="TBA-fused" style="display:inline-block;width:6px;height:6px;border-radius:50%;background:#4ade80;margin-left:5px;vertical-align:middle;"></span>`
            : '';
        return `<tr style="${rowStyle}" onclick="viewTeamDetail(${r.teamNumber}, 'scouting')">
            ${tierCell}
            <td style="white-space:nowrap;"><strong>${r.teamNumber}</strong>${ownStar(r.teamNumber)}</td>
            <td style="${gradBg(r.total,'total')}white-space:nowrap;"><strong>${r.total.toFixed(1)}</strong>${fusedDot}</td>
            <td style="${gradBg(r.auto,'auto')}color:#f59e0b;">${r.auto.toFixed(1)}</td>
            <td style="${gradBg(r.teleop,'teleop')}color:#3b82f6;">${r.teleop.toFixed(1)}</td>
            <td style="${gradBg(r.endgame,'endgame')}color:#10b981;">${r.endgame.toFixed(1)}</td>
            <td style="color:#64748b;">${r.matches}</td>
        </tr>`;
    }).join('');
}
window.displayScoutingTeams = displayScoutingTeams;

let currentScoutingSubTab = 'teams';

window.switchScoutingSubTab = function (tab) {
    currentScoutingSubTab = tab;
    ['teams', 'curation', 'notes'].forEach(t => {
        document.getElementById(`scouting-subtab-${t}`).style.display = t === tab ? 'block' : 'none';
    });
    document.querySelectorAll('#scoutingSubTabs .detail-tab-btn').forEach((btn, i) => {
        btn.classList.toggle('active', ['teams', 'curation', 'notes'][i] === tab);
    });
    if (tab === 'curation') renderCurationTab();
    if (tab === 'notes') renderNotesTab();
};
