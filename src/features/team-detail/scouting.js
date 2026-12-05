// Team detail Data > Scouting sub-tab: this team's fused (scouting + TBA) or raw scouting
// stats, stat groups and per-match table, honouring its scouting-ignore setting.
// Registers no window handlers.

import { getScoutingColumnOverrides } from '../../api/sheets.js';
import { processScoutingData, indexObservationsByMatch, fuseScoutingWithTBA } from '../../../games/registry.js';
import { deduplicateTeamRows } from '../scouting/fusion.js';
import { state } from '../../core/state.js';
import { db } from '../../core/db.js';
import { getTeamIgnoredKeys } from '../../analytics/ignored.js';

export async function renderScoutingTab(teamNumber) {
    const container = document.getElementById('tab-scouting');
    if (!container) return;

    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    if (!eventKey) {
        container.innerHTML = '<p style="color:#64748b;font-style:italic;margin-top:24px;text-align:center;">Set an event key on the Home tab to see scouting data.</p>';
        return;
    }

    const rawStr = localStorage.getItem(`scoutingData_${eventKey}`);
    if (!rawStr) {
        container.innerHTML = '<p style="color:#64748b;font-style:italic;margin-top:24px;text-align:center;">No scouting data. Sync scouting data on the Home tab.</p>';
        return;
    }

    const rawRows = JSON.parse(rawStr);
    const overrides = getScoutingColumnOverrides(eventKey);
    const processed = processScoutingData(eventKey, rawRows, overrides);
    if (!processed) {
        container.innerHTML = '<p style="color:#64748b;font-style:italic;margin-top:24px;text-align:center;">No game config found for this event.</p>';
        return;
    }

    const { config, byTeam } = processed;
    const rawTeamRows = byTeam[String(teamNumber)] || [];
    if (rawTeamRows.length === 0) {
        container.innerHTML = '<p style="color:#64748b;font-style:italic;margin-top:24px;text-align:center;">No scouting observations for this team at this event.</p>';
        return;
    }

    let { rows: teamRows, duplicated } = deduplicateTeamRows(rawTeamRows);

    // If the user opted to exclude ignored matches from scouting, filter them out.
    const tbaTeamForFilter = state.activeTBAData?.teamNumber === teamNumber ? state.activeTBAData
        : await db.tbaTeams.get(parseInt(teamNumber));
    const scoutIgnoreKeys = getTeamIgnoredKeys(tbaTeamForFilter);
    const scoutIgnoreActive = tbaTeamForFilter?.scoutingIgnoreActive && scoutIgnoreKeys.length > 0;
    let scoutExcludedCount = 0;
    if (scoutIgnoreActive) {
        const tbaMatchesAll = await db.matches.toArray();
        const ignoredMatchNums = new Set(
            tbaMatchesAll.filter(m => scoutIgnoreKeys.includes(m.key)).map(m => m.matchNumber)
        );
        const before = teamRows.length;
        teamRows = teamRows.filter(r => !ignoredMatchNums.has(r.matchNumber));
        scoutExcludedCount = before - teamRows.length;
    }

    const rawStats = config.aggregateTeam(teamRows);

    // Inject raw fallbacks for robot stats (computed from scouting aggregates)
    if (config.robotFuseStats) {
        for (const stat of config.robotFuseStats) {
            const vals = teamRows.filter(r => !r.noShow).map(r => stat.scout(r));
            rawStats[stat.key] = vals.length > 0 ? vals.reduce((s, v) => s + v, 0) / vals.length : null;
        }
    }

    const tbaMatches = await db.matches.where('eventKey').equals(eventKey).toArray();

    // Overwrite unconditional shift percentages with hub-active-conditional versions.
    if (config.enrichAggregateWithTBA && tbaMatches.some(m => m.redBreakdown)) {
        const tbaByMatch = {};
        for (const m of tbaMatches) tbaByMatch[m.matchNumber] = m;
        config.enrichAggregateWithTBA(String(teamNumber), teamRows, rawStats, tbaByMatch);
    }

    const allByMatch = indexObservationsByMatch(processed.observations);
    const fused = fuseScoutingWithTBA(teamNumber, teamRows, allByMatch, tbaMatches, config);

    const fusedByMatch = fused.fusedByMatch ?? {};
    const fusedStats = fused.available ? { ...fused.stats } : {};

    // Derive fused totals by summing fused components
    if (fused.available) {
        config?.deriveFusedTotals?.(fusedStats);
    }

    const getValue = (key) => fusedStats[key] != null ? fusedStats[key] : rawStats[key];
    const isFused  = (key) => fusedStats[key] != null;

    // Compute scoutingEPA from weighted sum; mark fused if any component came from TBA
    if (config.scoringWeights) {
        const epa = Object.entries(config.scoringWeights)
            .reduce((sum, [key, w]) => sum + (getValue(key) ?? 0) * w, 0);
        rawStats.scoutingEPA = epa;
        const anyFused = Object.keys(config.scoringWeights).some(isFused);
        if (anyFused) fusedStats.scoutingEPA = epa;
    }

    let html = '';

    // Scouting exclusion banner
    if (scoutIgnoreActive) {
        html += `<div style="background:#1a1505;border:1px solid #854d0e;border-radius:6px;padding:9px 14px;margin-bottom:12px;font-size:0.8em;color:#fbbf24;">
            Excluding ${scoutExcludedCount} scouting observation${scoutExcludedCount !== 1 ? 's' : ''} from OPR-ignored match${scoutIgnoreKeys.length !== 1 ? 'es' : ''} · toggle in EPA/OPR tab</div>`;
    }

    // Fusion status banner
    if (fused.available) {
        const { total, withTBA } = fused.coverage;
        html += `
        <div style="background:#0f1f0f;border:1px solid #166534;border-radius:6px;padding:10px 14px;margin-bottom:16px;display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <span style="color:#4ade80;font-size:0.75em;font-weight:700;">TBA FUSED</span>
            <span style="color:#64748b;font-size:0.75em;">${withTBA}/${total} matches fused · ${fused.reportingMode} reporting</span>
            <span style="color:#475569;font-size:0.72em;margin-left:auto;">● fused &nbsp; ○ scout-only</span>
        </div>`;
    } else if (tbaMatches.some(m => m.redBreakdown)) {
        html += `<div style="background:#1a1a1a;border-radius:6px;padding:10px 14px;margin-bottom:16px;font-size:0.78em;color:#64748b;">TBA fusion unavailable — showing scouting data only.</div>`;
    } else {
        html += `<div style="background:#1e1a0a;border:1px solid #854d0e;border-radius:6px;padding:10px 14px;margin-bottom:16px;font-size:0.78em;color:#ca8a04;">Run "Sync TBA Matches" to enable TBA-fused estimates. Showing scouting data only.</div>`;
    }

    // Build event-wide breakdown pool so renderScoutingDetail can rank tiers relatively.
    let allScoutBreakdowns = [];
    if (config.computeEPABreakdown || config.computeFusedEPABreakdown) {
        const eventFusedCache = (() => { try { return JSON.parse(localStorage.getItem(`scoutingFusedStats_${eventKey}`)); } catch { return null; } })();
        for (const [tn, rawRows] of Object.entries(byTeam)) {
            const { rows: deduped } = deduplicateTeamRows(rawRows);
            const agg = config.aggregateTeam(deduped);
            const fusedResult = eventFusedCache?.teams?.[tn];
            const hasFused = !!(fusedResult?.available && config.computeFusedEPABreakdown);
            const bd = hasFused
                ? config.computeFusedEPABreakdown(fusedResult.stats)
                : (config.computeEPABreakdown?.(agg) ?? {});
            allScoutBreakdowns.push({
                teamNumber: tn,
                ...bd,
                teleFuelFused:  hasFused ? (fusedResult.stats.teleFuelFused  ?? null) : null,
                avgScoringEff: agg.avgScoringEff ?? null,
            });
        }
    }

    const rankTier = (vals, myVal) => {
        const sorted = vals.filter(v => v != null && !isNaN(v)).sort((a, b) => b - a);
        const rank = sorted.findIndex(v => v <= myVal + 0.001);
        const r = rank < 0 ? sorted.length : rank;
        return r < 8 ? 'S' : r < 20 ? 'A' : r < 32 ? 'B' : 'C';
    };

    // Stat groups — game-specific rich detail or generic displayFields grid
    if (config.renderScoutingDetail) {
        html += config.renderScoutingDetail({ rawStats, fusedStats, getValue, isFused, teamRows, fusedByMatch, fused, allScoutBreakdowns, rankTier });
    } else {
        const GROUP_COLORS = {
            'Overview':              { accent: '#64748b', bg: 'rgba(100,116,139,0.07)' },
            'Auto Coral':            { accent: '#f59e0b', bg: 'rgba(245,158,11,0.08)'  },
            'Auto Algae':            { accent: '#f59e0b', bg: 'rgba(245,158,11,0.08)'  },
            'Teleop Coral':          { accent: '#3b82f6', bg: 'rgba(59,130,246,0.08)'  },
            'Teleop Algae':          { accent: '#3b82f6', bg: 'rgba(59,130,246,0.08)'  },
            'Endgame & Reliability': { accent: '#10b981', bg: 'rgba(16,185,129,0.08)'  },
            'Qualitative':           { accent: '#a78bfa', bg: 'rgba(167,139,250,0.08)' },
        };
        const DEFAULT_COLOR = { accent: '#64748b', bg: 'rgba(100,116,139,0.07)' };

        let currentGroup = null;
        let currentColor = DEFAULT_COLOR;
        let groupCells = [];

        const flushGroup = () => {
            if (!currentGroup || groupCells.length === 0) return;
            const { accent } = currentColor;
            html += `
            <div style="margin-bottom:20px;border-left:3px solid ${accent};padding-left:12px;">
                <div style="color:${accent};font-size:0.7em;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;margin-bottom:8px;">${currentGroup}</div>
                <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(88px,1fr));gap:8px;">
                    ${groupCells.join('')}
                </div>
            </div>`;
            groupCells = [];
        };

        for (const field of config.displayFields) {
            if (field.group) {
                flushGroup();
                currentGroup = field.group;
                currentColor = GROUP_COLORS[field.group] || DEFAULT_COLOR;
                continue;
            }
            const val = getValue(field.key);
            if (val == null) continue;

            let display;
            if (field.suffix === '%') display = `${Math.round(val)}%`;
            else if (field.decimals != null) display = val.toFixed(field.decimals);
            else display = String(Math.round(val));

            const dot = isFused(field.key)
                ? `<span title="TBA-fused" style="display:inline-block;width:6px;height:6px;border-radius:50%;background:#4ade80;margin-left:5px;vertical-align:middle;flex-shrink:0;"></span>`
                : '';

            groupCells.push(`
                <div style="background:${currentColor.bg};border:1px solid rgba(255,255,255,0.04);border-radius:6px;padding:10px;text-align:center;">
                    <div style="color:#94a3b8;font-size:0.65em;margin-bottom:4px;">${field.label}</div>
                    <div style="font-size:1.05em;font-weight:700;display:flex;align-items:center;justify-content:center;">${display}${dot}</div>
                </div>`);
        }
        flushGroup();
    }

    // Per-match detail table
    const teamStr = String(teamNumber);
    const played = teamRows.filter(r => !r.noShow).sort((a, b) => a.matchNumber - b.matchNumber);
    const scoutedNums = new Set(played.map(r => r.matchNumber));

    // TBA matches where this team appears but has no scouting row
    const unscoutedTBA = tbaMatches
        .filter(m => (m.red?.includes(teamStr) || m.blue?.includes(teamStr)) && !scoutedNums.has(m.matchNumber))
        .map(m => ({ matchNumber: m.matchNumber, row: null }));

    const allEntries = [
        ...played.map(r => ({ matchNumber: r.matchNumber, row: r })),
        ...unscoutedTBA,
    ].sort((a, b) => a.matchNumber - b.matchNumber);

    if (allEntries.length > 0) {
        const hasFusedMatches = Object.keys(fusedByMatch).length > 0;

        const _cols = config?.matchBreakdownColumns ?? [];

        // Fused view shows: Auto Fuel | Tele Fuel | Endgame Fuel | Total Fuel.
        // Raw view shows the full _cols set + Endgame position column.
        const fusedFuelCols = [
            ..._cols.filter(c => c.label === 'Auto Fuel' || c.label === 'Tele Fuel'),
            { label: 'Endgame Fuel', fused: f => f.endgameFuelFused ?? null, raw: r => null },
        ];

        const buildMatchRow = (matchNumber, row, mode) => {
            const dupBadge = duplicated.has(matchNumber)
                ? `<span style="color:#ef4444;font-size:0.75em;font-weight:700;margin-left:4px;">2x</span>`
                : '';
            if (!row) {
                const span = mode === 'fused' ? fusedFuelCols.length + 1 : _cols.length + 1;
                return `<tr style="border-bottom:1px solid #1e293b;opacity:0.45;">
                    <td style="text-align:left;padding:4px 8px;color:#60a5fa;white-space:nowrap;">QM ${matchNumber}</td>
                    <td colspan="${span}" style="padding:4px 8px;color:#475569;font-style:italic;white-space:nowrap;">No scouting data</td>
                </tr>`;
            }
            if (mode === 'fused') {
                const f = fusedByMatch[matchNumber];
                const fmt = v => v != null && v > 0 ? v.toFixed(1).replace(/\.0$/, '') : '—';
                if (!f) {
                    return `<tr style="border-bottom:1px solid #1e293b;opacity:0.5;">
                        <td style="text-align:left;padding:4px 8px;color:#60a5fa;white-space:nowrap;">QM ${matchNumber}${dupBadge}</td>
                        ${fusedFuelCols.map(c => { const v = c.raw(row); return `<td style="text-align:right;padding:4px 6px;font-style:italic;white-space:nowrap;">${typeof v === 'number' && v > 0 ? v.toFixed(1).replace(/\.0$/, '') : (v || '—')}</td>`; }).join('')}
                        <td style="text-align:right;padding:4px 6px;color:#475569;font-style:italic;white-space:nowrap;">no TBA</td>
                    </tr>`;
                }
                const totalFuel = (f.autoFuelFused ?? 0) + (f.teleFuelFused ?? 0) + (f.endgameFuelFused ?? 0);
                return `<tr style="border-bottom:1px solid #1e293b;">
                    <td style="text-align:left;padding:4px 8px;color:#60a5fa;white-space:nowrap;">QM ${matchNumber}${dupBadge}</td>
                    ${fusedFuelCols.map(c => `<td style="text-align:right;padding:4px 6px;color:#4ade80;white-space:nowrap;">${fmt(c.fused(f))}</td>`).join('')}
                    <td style="text-align:right;padding:4px 6px;color:#4ade80;font-weight:700;white-space:nowrap;">${fmt(totalFuel)}</td>
                </tr>`;
            }
            // raw mode
            return `<tr style="border-bottom:1px solid #1e293b;">
                <td style="text-align:left;padding:4px 8px;color:#60a5fa;white-space:nowrap;">QM ${matchNumber}${dupBadge}</td>
                ${_cols.map(c => { const v = c.raw(row); return `<td style="text-align:right;padding:4px 6px;white-space:nowrap;">${typeof v === 'number' && v > 0 ? v.toFixed(1).replace(/\.0$/, '') : (v || '—')}</td>`; }).join('')}
                <td style="text-align:right;padding:4px 6px;color:#94a3b8;white-space:nowrap;">${row.endPosition || '—'}</td>
            </tr>`;
        };

        const tableHtml = (mode) => {
            const headers = mode === 'fused'
                ? [...fusedFuelCols.map(c => c.label), 'Total Fuel']
                : [..._cols.map(c => c.label), 'End'];
            return `
            <table style="width:100%;border-collapse:collapse;font-size:0.78em;">
                <thead><tr style="color:#64748b;border-bottom:1px solid #334155;">
                    <th style="text-align:left;padding:4px 8px;white-space:nowrap;">Match</th>
                    ${headers.map(h => `<th style="text-align:right;padding:4px 6px;white-space:nowrap;">${h}</th>`).join('')}
                </tr></thead>
                <tbody>
                ${allEntries.map(({ matchNumber, row }) => buildMatchRow(matchNumber, row, mode)).join('')}
                </tbody>
            </table>`;
        };

        const toggleHtml = hasFusedMatches ? `
            <div style="display:flex;gap:0;border:1px solid #334155;border-radius:5px;overflow:hidden;">
                <button id="scoutMatchToggleFused"
                    onclick="document.getElementById('scoutMatchTableFused').style.display='';document.getElementById('scoutMatchTableRaw').style.display='none';document.getElementById('scoutMatchToggleFused').style.cssText+='background:#1e293b;color:#4ade80;';document.getElementById('scoutMatchToggleRaw').style.cssText+='background:transparent;color:#64748b;';"
                    style="background:#1e293b;color:#4ade80;border:none;padding:4px 12px;font-size:0.72em;cursor:pointer;font-weight:600;">Fused</button>
                <button id="scoutMatchToggleRaw"
                    onclick="document.getElementById('scoutMatchTableRaw').style.display='';document.getElementById('scoutMatchTableFused').style.display='none';document.getElementById('scoutMatchToggleRaw').style.cssText+='background:#1e293b;color:#f8fafc;';document.getElementById('scoutMatchToggleFused').style.cssText+='background:transparent;color:#64748b;';"
                    style="background:transparent;color:#64748b;border:none;padding:4px 12px;font-size:0.72em;cursor:pointer;font-weight:600;">Raw</button>
            </div>` : '';

        html += `
        <div style="margin-bottom:20px;">
            <div style="display:flex;align-items:center;gap:12px;margin-bottom:8px;">
                <div style="color:#64748b;font-size:0.7em;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;">Per-Match Detail</div>
                ${toggleHtml}
            </div>
            <div style="overflow-x:auto;">
                <div id="scoutMatchTableRaw" ${hasFusedMatches ? 'style="display:none;"' : ''}>${tableHtml('raw')}</div>
                ${hasFusedMatches ? `<div id="scoutMatchTableFused">${tableHtml('fused')}</div>` : ''}
            </div>
        </div>`;
    }

    container.innerHTML = html;
}
