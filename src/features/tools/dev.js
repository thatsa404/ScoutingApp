// Tools > Dev tab: data-source inspector, local EPA and fusion debug tables, the backtest
// panel's markup, and test hooks (notifications, stream seek, and a time machine that rolls
// the event back to a match number, resetting the state.wl* caches and watchListDirty).
// Registers window.refreshLocalEPADebug, refreshFusionDebug, devTestNotif,
// devApplyStreamSeekTest, devResetStreamSeekTest, applyTimeMachineSnapshot.

import { db } from '../../core/db.js';
import { getTeamIgnoredKeys } from '../../analytics/ignored.js';
import { periodActuals, getGameConfig } from '../../../games/registry.js';
import { wlCollectResiduals, wlStd, wlTeamFusionStats } from '../../analytics/watchlist.js';
import { state } from '../../core/state.js';
import { QUIP_TIERS, logFractionToTier } from '../../../teamQuips.js';
import { buildWLControlsHTML } from '../watchlist/panel.js';

window.refreshLocalEPADebug = async function () {
    const el = document.getElementById('local-epa-debug-content');
    if (!el) return;
    el.innerHTML = `<div style="color:#64748b;font-size:0.85em;">Computing…</div>`;

    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    if (!eventKey) { el.innerHTML = `<div style="color:#64748b;font-size:0.85em;">No event key set.</div>`; return; }

    const [teams, matches, tbaTeamsDebug] = await Promise.all([
        db.teams.where('eventKey').equals(eventKey).toArray(),
        db.matches.where('eventKey').equals(eventKey).toArray(),
        db.tbaTeams.toArray(),
    ]);
    if (!teams.length) { el.innerHTML = `<div style="color:#64748b;font-size:0.85em;">No teams for ${eventKey}.</div>`; return; }

    // Mirror ignore maps from computeLocalEPA
    const dbGlobalIgnoredKeys = new Set(matches.filter(m => m.globallyIgnored).map(m => m.key));
    const dbTeamIgnoredKeys = {};
    for (const t of tbaTeamsDebug) {
        const keys = getTeamIgnoredKeys(t);
        if (keys.length) dbTeamIgnoredKeys[t.teamNumber] = new Set(keys);
    }

    // Partition: local vs statbotics (same logic as computeLocalEPA)
    const sbTeams = [], localTeams = [];
    for (const t of teams) {
        const sbEventMatches = (t.rawStatboticsData || [])
            .filter(m => m.event === eventKey && m.epa?.post)
            .sort((a, b) => (a.time || 0) - (b.time || 0));
        if (sbEventMatches.length > 0) {
            sbTeams.push({ ...t, _sbLastEPA: sbEventMatches[sbEventMatches.length - 1].epa.post });
        } else {
            localTeams.push(t);
        }
    }

    const played = matches
        .filter(m => (m.redScore ?? -1) >= 0 && (m.blueScore ?? -1) >= 0 && !dbGlobalIgnoredKeys.has(m.key))
        .sort((a, b) => (a.actualTime || a.predictedTime || 0) - (b.actualTime || b.predictedTime || 0));

    // Replay computation, capturing debug info per team per match
    const epaState = {};
    const debugLog = {};  // tn -> [{matchLabel, n, K, predAlliance, actual, errorPerTeam, delta}]

    for (const t of localTeams) {
        const careerN = (t.rawStatboticsData || []).filter(m => m.epa?.post).length;
        epaState[t.teamNumber] = {
            current: t.preEventEPA ?? t.currentEPA ?? 0,
            auto:    t.preEventAutoEPA ?? t.autoEPA ?? 0,
            endgame: t.preEventEndgameEPA ?? t.endgameEPA ?? 0,
            n: careerN,
            careerN,
            preEventEPA: t.preEventEPA ?? t.currentEPA ?? 0,
        };
        debugLog[t.teamNumber] = [];
    }
    const getE = tn => epaState[tn];

    for (const m of played) {
        const label = (!m.compLevel || m.compLevel === 'qm') ? `Q${m.matchNumber}` : `P${m.matchNumber}`;
        for (const [alliance, score, bd] of [
            [m.red  || [], m.redScore,  m.redBreakdown],
            [m.blue || [], m.blueScore, m.blueBreakdown],
        ]) {
            const members = alliance.map(t => String(t).replace(/^frc/i, ''))
                .filter(t => epaState[t]);
            if (!members.length) continue;
            const predTotal = members.reduce((s, t) => s + getE(t).current, 0);
            const N = members.length;
            for (const t of members) {
                if (dbTeamIgnoredKeys[parseInt(t)]?.has(m.key)) continue;
                const e = getE(t);
                e.n++;
                const prev = Math.min(0.5, Math.max(0.3, 0.5 - (0.2 / 6) * (e.n - 6)));
                const K = (2 / 3) * prev;
                const errorPerTeam = (score - predTotal) / N;
                const delta = K * errorPerTeam;
                debugLog[t].push({
                    label, n: e.n, K, predAlliance: predTotal, actual: score, errorPerTeam, delta,
                    epaBefore: e.current,
                });
                e.current += delta;
                const { auto: autoActual, endgame: endgameActual } = periodActuals(m.key, bd);
                if (autoActual    != null) e.auto    += K * (autoActual    - members.reduce((s, t2) => s + getE(t2).auto,    0)) / N;
                if (endgameActual != null) e.endgame += K * (endgameActual - members.reduce((s, t2) => s + getE(t2).endgame, 0)) / N;
            }
        }
    }

    const fmtNum = (v, d = 1) => v != null && isFinite(v) ? v.toFixed(d) : '—';
    const sign = v => v >= 0 ? `+${v.toFixed(2)}` : v.toFixed(2);
    const deltaColor = v => v > 1 ? '#4ade80' : v < -1 ? '#f87171' : '#94a3b8';

    const kBar = (K) => {
        const pct = Math.round((K / 0.333) * 100);
        const color = K >= 0.32 ? '#4ade80' : K >= 0.25 ? '#fbbf24' : '#f87171';
        return `<div style="display:inline-flex;align-items:center;gap:4px;">
            <div style="width:32px;height:7px;background:#1e293b;border-radius:3px;overflow:hidden;">
                <div style="width:${pct}%;height:100%;background:${color};border-radius:3px;"></div>
            </div>
            <span style="font-size:0.78em;color:${color};">${K.toFixed(3)}</span>
        </div>`;
    };

    const teamSections = localTeams.map(t => {
        const tn = t.teamNumber;
        const e  = epaState[tn];
        const log = debugLog[tn] || [];
        const finalEPA = e?.current ?? null;
        const preEPA   = e?.preEventEPA ?? null;
        const delta    = (finalEPA != null && preEPA != null) ? finalEPA - preEPA : null;
        const kValues  = log.map(r => r.K);
        const kMin = kValues.length ? Math.min(...kValues) : null;
        const kMax = kValues.length ? Math.max(...kValues) : null;
        const careerN  = e?.careerN ?? 0;

        const matchRows = log.map(r => `
            <tr style="border-bottom:1px solid #0f172a;">
                <td style="padding:4px 8px;color:#94a3b8;font-size:0.82em;">${r.label}</td>
                <td style="padding:4px 8px;text-align:right;color:#64748b;font-size:0.82em;">${r.n}</td>
                <td style="padding:4px 8px;">${kBar(r.K)}</td>
                <td style="padding:4px 8px;text-align:right;color:#94a3b8;font-size:0.82em;">${fmtNum(r.predAlliance)}</td>
                <td style="padding:4px 8px;text-align:right;color:#e2e8f0;font-size:0.82em;">${fmtNum(r.actual)}</td>
                <td style="padding:4px 8px;text-align:right;color:${deltaColor(r.errorPerTeam)};font-size:0.82em;">${sign(r.errorPerTeam)}</td>
                <td style="padding:4px 8px;text-align:right;font-size:0.82em;">
                    <span style="color:${deltaColor(r.delta)};">${sign(r.delta)}</span>
                    <span style="color:#334155;font-size:0.8em;margin-left:3px;">${fmtNum(r.epaBefore + r.delta)}</span>
                </td>
            </tr>`).join('');

        const kRangeStr = kValues.length === 0 ? '—'
            : kMin === kMax ? kMax.toFixed(3)
            : `${kMin.toFixed(3)} – ${kMax.toFixed(3)}`;

        return `
        <details style="background:#1e293b;border-radius:6px;margin-bottom:6px;border:1px solid #334155;overflow:hidden;">
            <summary style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:8px 12px;background:#162032;cursor:pointer;user-select:none;">
                <span style="color:#f1f5f9;font-weight:700;min-width:52px;">${tn}</span>
                <span style="color:#64748b;font-size:0.78em;">career N: ${careerN}</span>
                <span style="color:#64748b;font-size:0.78em;">${log.length} event match${log.length !== 1 ? 'es' : ''}</span>
                <span style="color:#64748b;font-size:0.78em;">K: ${kRangeStr}</span>
                <span style="margin-left:auto;display:flex;gap:10px;align-items:center;">
                    <span style="font-size:0.82em;color:#94a3b8;">Pre: ${fmtNum(preEPA)}</span>
                    <span style="font-size:0.82em;color:#60a5fa;font-weight:600;">Now: ${fmtNum(finalEPA)}</span>
                    ${delta != null ? `<span style="font-size:0.82em;color:${deltaColor(delta)};font-weight:600;">${sign(delta)}</span>` : ''}
                </span>
            </summary>
            ${log.length ? `
            <div style="overflow-x:auto;">
            <table style="border-collapse:collapse;width:100%;">
                <thead><tr style="color:#475569;font-size:0.75em;border-bottom:1px solid #334155;">
                    <th style="padding:4px 8px;text-align:left;">Match</th>
                    <th style="padding:4px 8px;text-align:right;">n</th>
                    <th style="padding:4px 8px;text-align:left;">K</th>
                    <th style="padding:4px 8px;text-align:right;">Pred</th>
                    <th style="padding:4px 8px;text-align:right;">Actual</th>
                    <th style="padding:4px 8px;text-align:right;">Err/team</th>
                    <th style="padding:4px 8px;text-align:right;">ΔEPA → new</th>
                </tr></thead>
                <tbody>${matchRows}</tbody>
            </table>
            </div>` : `<div style="padding:10px 12px;color:#475569;font-size:0.82em;">No scored matches yet.</div>`}
        </details>`;
    }).join('');

    const sbNote = sbTeams.length
        ? `<div style="color:#64748b;font-size:0.82em;margin-top:10px;padding:8px 12px;background:#0f172a;border-radius:6px;border:1px solid #1e293b;">
               ${sbTeams.length} team${sbTeams.length !== 1 ? 's' : ''} using Statbotics event data (not estimated locally):
               ${sbTeams.map(t => `<span style="color:#475569;">${t.teamNumber}</span>`).join(', ')}
           </div>`
        : '';

    const summary = `
        <div style="display:flex;gap:16px;flex-wrap:wrap;margin-bottom:14px;font-size:0.82em;color:#94a3b8;">
            <span>Local EPA: <strong style="color:#4ade80;">${localTeams.length} teams</strong></span>
            <span>Statbotics: <strong style="color:#60a5fa;">${sbTeams.length} teams</strong></span>
            <span>Played matches: <strong style="color:#e2e8f0;">${played.length}</strong></span>
        </div>`;

    el.innerHTML = summary
        + (localTeams.length ? teamSections : `<div style="color:#64748b;font-size:0.85em;">All teams have Statbotics event data — local estimation not active.</div>`)
        + sbNote;
};

window.refreshFusionDebug = async function () {
    const el = document.getElementById('fusion-debug-content');
    if (!el) return;
    el.innerHTML = `<div style="color:#64748b;font-size:0.85em;">Computing…</div>`;

    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    if (!eventKey) { el.innerHTML = `<div style="color:#64748b;font-size:0.85em;">No event key set.</div>`; return; }

    const [allTeamsArr, tbaTeamsArr, matchesArr] = await Promise.all([
        db.teams.where('eventKey').equals(eventKey).toArray(),
        db.tbaTeams.toArray(),
        db.matches.where('eventKey').equals(eventKey).toArray(),
    ]);
    if (!allTeamsArr.length && !tbaTeamsArr.length) {
        el.innerHTML = `<div style="color:#64748b;font-size:0.85em;">No data for ${eventKey}.</div>`; return;
    }

    const teamsMap = Object.fromEntries(allTeamsArr.map(t => [t.teamNumber, t]));
    const tbaMap   = Object.fromEntries(tbaTeamsArr.map(t => [t.teamNumber, t]));
    const played   = matchesArr.filter(m => (m.redScore ?? -1) >= 0);
    const { relResiduals } = wlCollectResiduals(played, tbaMap, teamsMap);
    const oprSigmaRel = wlStd(relResiduals);

    // Event-level summary
    const meanAbsRes = relResiduals.length
        ? (relResiduals.reduce((s, v) => s + Math.abs(v), 0) / relResiduals.length * 100).toFixed(1)
        : null;
    const eventSummary = `
        <div style="display:flex;gap:16px;flex-wrap:wrap;margin-bottom:14px;font-size:0.82em;color:#94a3b8;">
            <span>Residuals: <strong style="color:#e2e8f0;">${relResiduals.length}</strong></span>
            <span>OPR CV: <strong style="color:${isFinite(oprSigmaRel) ? '#4ade80' : '#f87171'};">${isFinite(oprSigmaRel) ? (oprSigmaRel * 100).toFixed(1) + '%' : '— (no data)'}</strong></span>
            ${meanAbsRes != null ? `<span>Mean |residual|: <strong style="color:#e2e8f0;">${meanAbsRes}%</strong></span>` : ''}
            <span>Played matches: <strong style="color:#e2e8f0;">${played.length}</strong></span>
        </div>`;

    // Collect all team numbers (union of EPA + OPR)
    const allTNs = new Set([
        ...allTeamsArr.map(t => t.teamNumber),
        ...tbaTeamsArr.map(t => t.teamNumber),
    ]);

    const rows = [...allTNs].map(tn => wlTeamFusionStats(tn, tbaMap, teamsMap, oprSigmaRel))
        .filter(r => r.fused != null)
        .sort((a, b) => (b.fused ?? 0) - (a.fused ?? 0));

    const fmtNum = (v, d = 1) => v != null ? v.toFixed(d) : '—';
    const bar = (pct) => {
        if (pct == null) return '—';
        const w = Math.round(pct);
        const color = pct >= 60 ? '#4ade80' : pct >= 25 ? '#fbbf24' : '#60a5fa';
        return `<div style="display:flex;align-items:center;gap:5px;">
            <div style="flex:1;height:8px;background:#1e293b;border-radius:4px;overflow:hidden;min-width:40px;">
                <div style="width:${w}%;height:100%;background:${color};border-radius:4px;"></div>
            </div>
            <span style="font-size:0.78em;color:#94a3b8;min-width:28px;text-align:right;">${w}%</span>
        </div>`;
    };

    const th = (label, title = '') =>
        `<th title="${title}" style="padding:5px 8px;text-align:right;color:#475569;font-size:0.75em;font-weight:600;white-space:nowrap;border-bottom:1px solid #334155;">${label}</th>`;
    const thL = (label) =>
        `<th style="padding:5px 8px;text-align:left;color:#475569;font-size:0.75em;font-weight:600;border-bottom:1px solid #334155;">${label}</th>`;
    const td = (v, color = '#cbd5e1') =>
        `<td style="padding:5px 8px;text-align:right;color:${color};font-size:0.82em;white-space:nowrap;">${v}</td>`;
    const tdL = (v) =>
        `<td style="padding:5px 8px;text-align:left;font-size:0.82em;">${v}</td>`;

    const tableRows = rows.map(r => {
        const adjBadge = r.hasAdj ? `<span style="font-size:0.7em;color:#fbbf24;margin-left:3px;">ADJ</span>` : '';
        const sigmaEpaStr = r.sigmaEpa != null
            ? `${fmtNum(r.sigmaEpa)} <span style="color:#475569;font-size:0.75em;">(${fmtNum(r.sigmaEpaEst)}/${fmtNum(r.sigmaEpaGen)})</span>`
            : '—';
        const sigmaOprStr = isFinite(r.sigmaOpr) ? fmtNum(r.sigmaOpr) : '<span style="color:#475569;">∞</span>';
        return `<tr style="border-bottom:1px solid #0f172a;">
            ${tdL(`<span style="color:#f1f5f9;font-weight:600;">${r.tn}</span>${adjBadge}`)}
            ${td(fmtNum(r.epa))}
            ${td(sigmaEpaStr, '#94a3b8')}
            ${td(fmtNum(r.opr))}
            ${td(sigmaOprStr, '#94a3b8')}
            ${td(`<strong style="color:#60a5fa;">${fmtNum(r.fused)}</strong>`)}
            <td style="padding:5px 8px;min-width:90px;">${bar(r.oprWeightPct)}</td>
        </tr>`;
    }).join('');

    el.innerHTML = eventSummary + `
        <div style="overflow-x:auto;">
        <table style="border-collapse:collapse;width:100%;font-size:0.85em;">
            <thead><tr>
                ${thL('Team')}
                ${th('EPA', 'Statbotics current EPA')}
                ${th('σ_EPA (est/gen)', 'EPA uncertainty: √(σ_est² + σ_gen²). est = SD/√matchCount, gen = 12% floor')}
                ${th('OPR', 'TBA OPR (or adjusted OPR if active)')}
                ${th('σ_OPR', 'OPR uncertainty: OPR × CV(relResiduals). ∞ = no event residuals yet')}
                ${th('Fused', 'Inverse-variance weighted estimate')}
                ${th('OPR wt', 'OPR share of total weight')}
            </tr></thead>
            <tbody>${tableRows}</tbody>
        </table>
        </div>
        <p style="color:#334155;font-size:0.75em;margin-top:10px;line-height:1.5;">
            σ_EPA = √(σ_est² + σ_gen²) where σ_est = SD/√N and σ_gen = 12% EPA.
            σ_OPR = CV × |OPR| where CV = std(relative residuals on played matches).
            Weight = 1/σ². OPR wt% = 0 pre-event, grows as residuals accumulate.
        </p>`;
};

export async function renderDevTab() {
    const el = document.getElementById('tools-tab-dev');
    if (!el) return;
    el.innerHTML = `<div style="color:#94a3b8;padding:12px;">Loading…</div>`;
    const eventKey = (document.getElementById('eventKeyInput')?.value ?? '').trim().toLowerCase();
    const sources = [];

    const teams    = await db.teams.toArray();
    const tbaTeams = await db.tbaTeams.toArray();
    const matches  = await db.matches.toArray();
    if (teams.length)    sources.push({ name: `db.teams (${teams.length} records)`,    ex: teams[0] });
    if (tbaTeams.length) sources.push({ name: `db.tbaTeams (${tbaTeams.length} records)`, ex: tbaTeams[0] });
    if (matches.length)  sources.push({ name: `db.matches (${matches.length} records)`,  ex: matches[0] });

    if (eventKey) {
        for (const [lsKey, label] of [
            [`scoutingData_${eventKey}`, 'Scouting data'],
            [`pitData_${eventKey}`, 'Pit data'],
        ]) {
            try {
                const rows = JSON.parse(localStorage.getItem(lsKey) ?? 'null');
                if (Array.isArray(rows) && rows.length) sources.push({ name: `${label} (${rows.length} rows)`, ex: rows[0] });
            } catch {}
        }
    }

    const renderValue = (v, depth = 0) => {
        if (v == null) return '<span style="color:#475569;">—</span>';
        if (typeof v !== 'object') return `<span style="color:#64748b;">${String(v)}</span>`;
        const entries = Object.entries(v);
        if (!entries.length) return '<span style="color:#475569;">{}</span>';
        const preview = JSON.stringify(v);
        const short = preview.length <= 60 ? `<span style="color:#475569;font-size:0.9em;">${preview}</span>` : `<span style="color:#475569;font-size:0.9em;">${preview.slice(0, 60)}…</span>`;
        const indent = 4 + depth * 4;
        const inner = entries.map(([k2, v2]) => `
            <tr style="border-bottom:1px solid #0a0f1a;">
                <td style="padding:2px 8px 2px ${indent}px;color:#64748b;white-space:nowrap;font-size:13px;">${k2}</td>
                <td style="padding:2px 8px;font-size:13px;font-family:monospace;word-break:break-all;max-width:340px;">${renderValue(v2, depth + 1)}</td>
            </tr>`).join('');
        return `<details style="display:inline-block;max-width:100%;">
            <summary style="cursor:pointer;color:#475569;font-size:0.85em;list-style:none;white-space:nowrap;">▶ ${short}</summary>
            <table style="border-collapse:collapse;width:100%;background:#040810;">${inner}</table>
        </details>`;
    };
    const renderSource = ({ name, ex }) => {
        const rows = Object.entries(ex).map(([k, v]) => `
            <tr style="border-bottom:1px solid #0f172a;">
                <td style="padding:3px 8px;color:#94a3b8;white-space:nowrap;font-size:14px;">${k}</td>
                <td style="padding:3px 8px;font-size:14px;font-family:monospace;word-break:break-all;max-width:360px;">${renderValue(v)}</td>
            </tr>`).join('');
        return `<details style="margin-bottom:8px;border:1px solid #1e293b;border-radius:6px;overflow:hidden;">
            <summary style="cursor:pointer;color:#e2e8f0;font-weight:600;padding:8px 12px;background:#0f172a;font-size:0.9em;">
                ${name}
            </summary>
            <div style="overflow-x:auto;">
                <table style="border-collapse:collapse;min-width:320px;background:#080d16;">${rows}</table>
            </div>
        </details>`;
    };

    const fieldExplorerHtml = `
        <details style="margin-bottom:16px;border:1px solid #1e293b;border-radius:8px;overflow:hidden;">
            <summary style="cursor:pointer;color:#e2e8f0;font-weight:700;padding:10px 14px;background:#0f172a;font-size:1em;letter-spacing:0.02em;">
                Field Explorer
            </summary>
            <div style="padding:10px;">
                ${sources.length ? sources.map(renderSource).join('') : '<div style="color:#64748b;padding:4px 0;">No data loaded yet. Sync data first.</div>'}
            </div>
        </details>`;

    const tmInputId  = 'devTimeMachineInput';
    const tmStatusId = 'devTimeMachineStatus';
    const timeMachineHtml = `
        <details open style="border:1px solid #1e293b;border-radius:8px;overflow:hidden;">
            <summary style="cursor:pointer;color:#e2e8f0;font-weight:700;padding:10px 14px;background:#0f172a;font-size:1em;letter-spacing:0.02em;">
                Time Machine
            </summary>
            <div style="padding:14px;">
                <p style="color:#94a3b8;font-size:0.85em;margin:0 0 12px;line-height:1.6;">
                    Roll data back to the state after a specific qual match completed.
                    Scrubs scores and breakdowns for later matches from TBA, filters Statbotics
                    match history, and trims scouting entries. The schedule stays intact.
                    <strong style="color:#fbbf24;">You will need to re-sync all sources afterward.</strong>
                </p>
                <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                    <label style="color:#94a3b8;font-size:0.85em;">After qual match #</label>
                    <input id="${tmInputId}" type="number" min="1" step="1" placeholder="e.g. 12"
                        style="width:80px;padding:4px 8px;background:#0f172a;border:1px solid #334155;color:#f8fafc;border-radius:4px;font-size:0.9em;">
                    <button onclick="applyTimeMachineSnapshot()"
                        style="padding:5px 14px;background:#334155;color:#f8fafc;border:1px solid #475569;border-radius:5px;cursor:pointer;font-size:0.85em;font-weight:600;">
                        Roll back
                    </button>
                </div>
                <div id="${tmStatusId}" style="margin-top:10px;font-size:0.82em;color:#64748b;"></div>
            </div>
        </details>`;

    const wlControlsHtml = `
        <details style="margin-bottom:16px;border:1px solid #1e293b;border-radius:8px;overflow:hidden;" open>
            <summary style="cursor:pointer;color:#e2e8f0;font-weight:700;padding:10px 14px;background:#0f172a;font-size:1em;letter-spacing:0.02em;">
                Watch List Settings
            </summary>
            <div style="padding:10px 14px;" id="dev-wl-controls-content">
                ${state.wlDetailCache
                    ? buildWLControlsHTML(
                        (document.getElementById('eventKeyInput')?.value ?? '').trim().toLowerCase(),
                        state.wlDetailCache.effectiveThresholds,
                        state.wlDetailCache.allMatches.length)
                    : '<div style="color:#64748b;font-size:0.85em;">Open the Watch List tab first to load settings.</div>'}
            </div>
        </details>`;

    const calibrationHtml = `
        <details style="margin-bottom:16px;border:1px solid #1e293b;border-radius:8px;overflow:hidden;">
            <summary style="cursor:pointer;color:#e2e8f0;font-weight:700;padding:10px 14px;background:#0f172a;font-size:1em;letter-spacing:0.02em;">
                Watch List — Model Calibration
            </summary>
            <div style="padding:14px;">
                <p style="color:#94a3b8;font-size:0.85em;line-height:1.6;margin:0 0 14px;">
                    Tests the simulation model against the current event's played matches.
                    Each match is predicted using only data from preceding matches — exactly as the model sees it live.
                    Results show how well the predicted probabilities are calibrated against actual outcomes.
                </p>
                <div style="display:flex;gap:8px;align-items:center;margin-bottom:10px;flex-wrap:wrap;">
                    <label style="color:#94a3b8;font-size:0.84em;white-space:nowrap;font-weight:600;">Event keys</label>
                    <input id="bt-event-keys" type="text" value="${eventKey}"
                        placeholder="e.g. 2026necmp1, 2026mane"
                        style="flex:1;min-width:180px;background:#0f172a;border:1px solid #334155;border-radius:5px;color:#f1f5f9;padding:6px 10px;font-size:0.83em;">
                    <button onclick="runBacktest()" style="background:#1e3a5f;color:#93c5fd;border:1px solid #2563eb;border-radius:6px;padding:6px 16px;font-size:0.85em;font-weight:600;cursor:pointer;white-space:nowrap;">
                        Run Backtest
                    </button>
                </div>
                <p style="color:#475569;font-size:0.79em;margin:-2px 0 12px;line-height:1.5;">
                    Comma-separated. Other events are fetched from TBA + Statbotics and cached for the session.
                </p>
                <div id="algo-backtest-results"></div>
            </div>
        </details>`;

    // ── Quip Tier Breakdown ─────────────────────────────────────────────────
    const quipsEnabled = localStorage.getItem('quipsEnabled') === 'true';
    let quipTierHtml = `<label style="display:flex;align-items:center;gap:7px;font-size:0.8em;color:#475569;cursor:pointer;margin-bottom:14px;">
        <input type="checkbox" onchange="toggleQuipsEnabled()" ${quipsEnabled ? 'checked' : ''} style="cursor:pointer;accent-color:#4ade80;">
        Show team quips
    </label>`;
    if (quipsEnabled) {
        const eventTeams = eventKey ? await db.teams.where('eventKey').equals(eventKey).toArray() : [];
        if (eventTeams.length > 0) {
            const fusedCache = (() => { try { return JSON.parse(localStorage.getItem(`scoutingFusedStats_${eventKey}`)); } catch { return null; } })();
            const gameConfig = getGameConfig(eventKey);
            const getEPA = t => {
                const fr = fusedCache?.teams?.[String(t.teamNumber)];
                if (fr?.available && gameConfig?.computeFusedEPABreakdown) {
                    return gameConfig.computeFusedEPABreakdown(fr.stats).total;
                }
                return t.currentEPA ?? 0;
            };
            const epas = eventTeams.map(getEPA);
            const logMin = Math.log(Math.max(Math.min(...epas), 0.1));
            const logMax = Math.log(Math.max(Math.max(...epas), 0.1));
            const getLogFrac = t => logMax > logMin
                ? Math.max(0, Math.min(1, (Math.log(Math.max(getEPA(t), 0.1)) - logMin) / (logMax - logMin)))
                : 0.5;

            // Count teams per tier and collect their numbers
            const tierBuckets = Object.fromEntries(QUIP_TIERS.map(({ name }) => [name, []]));
            for (const t of eventTeams) {
                const tier = logFractionToTier(getLogFrac(t));
                tierBuckets[tier].push({ tn: t.teamNumber, frac: getLogFrac(t) });
            }

            const tierColors = { Elite: '#f59e0b', S: '#4ade80', A: '#a78bfa', B: '#60a5fa', C: '#94a3b8' };
            const rows = QUIP_TIERS.map(({ name, min }, i) => {
                const next = QUIP_TIERS[i - 1];
                const range = next ? `${(min * 100).toFixed(0)}–${(next.min * 100).toFixed(0)}%` : `${(min * 100).toFixed(0)}–100%`;
                const bucket = tierBuckets[name] ?? [];
                bucket.sort((a, b) => b.frac - a.frac);
                const chips = bucket.map(({ tn, frac }) =>
                    `<span style="display:inline-block;padding:1px 6px;border-radius:10px;background:${tierColors[name]}22;border:1px solid ${tierColors[name]}55;color:${tierColors[name]};font-size:0.75em;margin:1px;">${tn} <span style="opacity:0.6;">${(frac * 100).toFixed(1)}%</span></span>`
                ).join('');
                return `<tr style="border-bottom:1px solid #1e293b;">
                    <td style="padding:5px 8px;font-weight:700;color:${tierColors[name]};">${name}</td>
                    <td style="padding:5px 8px;color:#64748b;font-size:0.82em;">${range}</td>
                    <td style="padding:5px 8px;text-align:center;color:#e2e8f0;font-weight:600;">${bucket.length}</td>
                    <td style="padding:5px 8px;">${chips}</td>
                </tr>`;
            }).join('');

            quipTierHtml += `
            <details style="margin-bottom:16px;border:1px solid #1e293b;border-radius:8px;overflow:hidden;">
                <summary style="cursor:pointer;color:#e2e8f0;font-weight:700;padding:10px 14px;background:#0f172a;font-size:1em;letter-spacing:0.02em;">
                    Quip Tier Breakdown <span style="color:#475569;font-weight:400;font-size:0.85em;margin-left:8px;">${eventTeams.length} teams · ${eventKey}</span>
                </summary>
                <div style="padding:10px;overflow-x:auto;">
                    <table style="border-collapse:collapse;width:100%;font-size:0.85em;">
                        <thead><tr style="color:#475569;font-size:0.78em;border-bottom:1px solid #334155;">
                            <th style="padding:4px 8px;text-align:left;">Tier</th>
                            <th style="padding:4px 8px;text-align:left;">Log-fraction range</th>
                            <th style="padding:4px 8px;text-align:center;">Count</th>
                            <th style="padding:4px 8px;text-align:left;">Teams (fraction)</th>
                        </tr></thead>
                        <tbody>${rows}</tbody>
                    </table>
                </div>
            </details>`;
        }
    }

    // ── Stream Seek Test ────────────────────────────────────────────────────
    let streamSeekStreams = [];
    try {
        streamSeekStreams = JSON.parse(localStorage.getItem(`webcasts_${eventKey}`) || '[]')
            .filter(w => w.type === 'youtube' && w.startTimestamp)
            .sort((a, b) => a.startTimestamp - b.startTimestamp);
    } catch {}

    const streamSeekTestHtml = `
        <details style="margin-bottom:16px;border:1px solid #1e293b;border-radius:8px;overflow:hidden;">
            <summary style="cursor:pointer;color:#e2e8f0;font-weight:700;padding:10px 14px;background:#0f172a;font-size:1em;letter-spacing:0.02em;">
                Stream Seek Test
            </summary>
            <div style="padding:14px;">
                <p style="color:#94a3b8;font-size:0.85em;margin:0 0 10px;line-height:1.6;">
                    Sets Match 1's <code style="color:#93c5fd;">actualTime</code> to N minutes after the matching stream starts.
                    The stream is selected by date — large N values will cross into the next day's stream automatically.
                    Open Match 1 afterward to verify the embed seeks to the right spot.
                </p>
                ${streamSeekStreams.length
                    ? `<div style="margin-bottom:12px;">${streamSeekStreams.map(s => {
                        const startLocal = new Date(s.startTimestamp * 1000).toLocaleString();
                        return `<div style="color:#64748b;font-size:0.82em;margin-bottom:2px;">📺 ${s.date} — started ${startLocal}</div>`;
                    }).join('')}</div>`
                    : `<div style="color:#64748b;font-size:0.82em;margin-bottom:12px;">No stream start times — sync schedule with <code style="color:#93c5fd;">VITE_YOUTUBE_KEY</code> set.</div>`
                }
                <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                    <label style="color:#94a3b8;font-size:0.85em;">Minutes into stream</label>
                    <input id="dev-stream-minutes" type="number" min="0" step="1" value="30"
                        style="width:80px;padding:4px 8px;background:#0f172a;border:1px solid #334155;color:#f8fafc;border-radius:4px;font-size:0.9em;">
                    <button onclick="devApplyStreamSeekTest()"
                        style="padding:5px 14px;background:#1e3a5f;color:#93c5fd;border:1px solid #2563eb;border-radius:5px;cursor:pointer;font-size:0.85em;font-weight:600;">
                        Apply
                    </button>
                    <button onclick="devResetStreamSeekTest()"
                        style="padding:5px 14px;background:#334155;color:#f8fafc;border:1px solid #475569;border-radius:5px;cursor:pointer;font-size:0.85em;font-weight:600;">
                        Reset
                    </button>
                </div>
                <div id="dev-stream-status" style="margin-top:10px;font-size:0.82em;color:#64748b;"></div>
            </div>
        </details>`;

    // ── Notification Tester ──────────────────────────────────────────────────
    const notifPerm = ('Notification' in window) ? Notification.permission : 'unsupported';
    const permColor = { granted: '#4ade80', denied: '#f87171', default: '#fbbf24', unsupported: '#64748b' }[notifPerm] ?? '#64748b';
    const notifTesterHtml = `
        <details style="margin-bottom:16px;border:1px solid #1e293b;border-radius:8px;overflow:hidden;">
            <summary style="cursor:pointer;color:#e2e8f0;font-weight:700;padding:10px 14px;background:#0f172a;font-size:1em;letter-spacing:0.02em;">
                Notification Tester
            </summary>
            <div style="padding:14px;">
                <div style="display:flex;align-items:center;gap:8px;margin-bottom:12px;">
                    <span style="font-size:0.82em;color:#64748b;">Permission:</span>
                    <span style="font-size:0.82em;font-weight:700;color:${permColor};">${notifPerm}</span>
                    ${notifPerm === 'default' ? `<button onclick="Notification.requestPermission().then(()=>renderDevTab())"
                        style="margin-left:6px;padding:3px 10px;background:#1e3a5f;color:#93c5fd;border:1px solid #2563eb;border-radius:5px;cursor:pointer;font-size:0.8em;">
                        Request
                    </button>` : ''}
                </div>
                <p style="color:#94a3b8;font-size:0.82em;margin:0 0 12px;line-height:1.5;">
                    Fires a notification directly, bypassing the enabled toggle. Use this to verify permission and OS delivery.
                </p>
                <div style="display:flex;gap:8px;flex-wrap:wrap;">
                    <button onclick="devTestNotif('warn')"
                        style="padding:5px 14px;background:#1e3a5f;color:#93c5fd;border:1px solid #2563eb;border-radius:5px;cursor:pointer;font-size:0.85em;font-weight:600;">
                        Test: Match Warning
                    </button>
                    <button onclick="devTestNotif('score')"
                        style="padding:5px 14px;background:#1e3a5f;color:#93c5fd;border:1px solid #2563eb;border-radius:5px;cursor:pointer;font-size:0.85em;font-weight:600;">
                        Test: Score Posted
                    </button>
                    <button onclick="devTestNotif('title')"
                        style="padding:5px 14px;background:#334155;color:#f8fafc;border:1px solid #475569;border-radius:5px;cursor:pointer;font-size:0.85em;font-weight:600;">
                        Test: Tab Title
                    </button>
                </div>
                <div id="dev-notif-status" style="margin-top:10px;font-size:0.82em;color:#64748b;"></div>
            </div>
        </details>`;

    const fusionDebugHtml = `
        <details style="margin-bottom:16px;border:1px solid #1e293b;border-radius:8px;overflow:hidden;"
                 ontoggle="if(this.open) refreshFusionDebug()">
            <summary style="cursor:pointer;color:#e2e8f0;font-weight:700;padding:10px 14px;background:#0f172a;font-size:1em;letter-spacing:0.02em;">
                EPA/OPR Fusion Debug
                <span style="color:#475569;font-weight:400;font-size:0.82em;margin-left:8px;">per-team σ &amp; weights</span>
            </summary>
            <div id="fusion-debug-content" style="padding:14px;">
                <div style="color:#64748b;font-size:0.85em;">Expand to compute.</div>
            </div>
        </details>`;

    const localEPADebugHtml = `
        <details style="margin-bottom:16px;border:1px solid #1e293b;border-radius:8px;overflow:hidden;"
                 ontoggle="if(this.open) refreshLocalEPADebug()">
            <summary style="cursor:pointer;color:#e2e8f0;font-weight:700;padding:10px 14px;background:#0f172a;font-size:1em;letter-spacing:0.02em;">
                Local EPA Gain Debug
                <span style="color:#475569;font-weight:400;font-size:0.82em;margin-left:8px;">K per match · error · ΔEPA</span>
            </summary>
            <div id="local-epa-debug-content" style="padding:14px;">
                <div style="color:#64748b;font-size:0.85em;">Expand to compute.</div>
            </div>
        </details>`;

    el.innerHTML = `<div style="padding:12px;">${quipTierHtml}${wlControlsHtml}${fusionDebugHtml}${localEPADebugHtml}${calibrationHtml}${notifTesterHtml}${streamSeekTestHtml}${fieldExplorerHtml}${timeMachineHtml}</div>`;
}

window.devTestNotif = function (type) {
    const statusEl = document.getElementById('dev-notif-status');
    const perm = ('Notification' in window) ? Notification.permission : 'unsupported';

    if (perm === 'unsupported') {
        if (statusEl) statusEl.textContent = 'Notifications are not supported in this browser.';
        return;
    }
    if (perm !== 'granted') {
        if (statusEl) statusEl.textContent = 'Permission not granted — click Request above first.';
        return;
    }

    if (type === 'title') {
        document.title = '🔔 Test notification — 1768 Scouting';
        if (statusEl) statusEl.textContent = 'Tab title updated. Switch to another tab and back to see it reset.';
        return;
    }

    let title, body, tag;
    if (type === 'warn') {
        title = 'QM 12 in ~3 min';
        body  = '254, 1114, 1678 vs 2056, 118, 148';
        tag   = 'dev-warn-test';
    } else {
        title = 'QM 12 scored — Red wins';
        body  = '72–41 · Red: 254, 1114, 1678 · Blue: 2056, 118, 148';
        tag   = 'dev-score-test';
    }

    new Notification(title, { body, tag, icon: '/favicon.ico' });
    if (statusEl) statusEl.textContent = `Fired: "${title}"`;
};

window.devApplyStreamSeekTest = async function () {
    const statusEl = document.getElementById('dev-stream-status');
    const minutes = parseFloat(document.getElementById('dev-stream-minutes')?.value ?? '');
    if (isNaN(minutes) || minutes < 0) { statusEl.textContent = 'Enter a valid number of minutes (≥ 0).'; return; }

    const eventKey = (document.getElementById('eventKeyInput')?.value ?? '').trim().toLowerCase();
    let webcasts = [];
    try { webcasts = JSON.parse(localStorage.getItem(`webcasts_${eventKey}`) || '[]'); } catch {}

    const streams = webcasts
        .filter(w => w.type === 'youtube' && w.startTimestamp)
        .sort((a, b) => a.startTimestamp - b.startTimestamp);
    if (!streams.length) { statusEl.textContent = 'No stream start times — sync schedule with VITE_YOUTUBE_KEY set.'; return; }

    const offsetSecs = Math.round(minutes * 60);
    // Pick the stream whose date still contains the offset time; fall back to last stream.
    const chosenStream = streams.find(s =>
        new Date((s.startTimestamp + offsetSecs) * 1000).toISOString().slice(0, 10) === s.date
    ) ?? streams[streams.length - 1];

    const testActualTime = chosenStream.startTimestamp + offsetSecs;

    const allMatches = await db.matches.toArray();
    if (!allMatches.length) { statusEl.textContent = 'No matches in DB — sync schedule first.'; return; }
    allMatches.sort((a, b) => a.matchNumber - b.matchNumber);
    const firstMatch = allMatches[0];
    await db.matches.update(firstMatch.key, { actualTime: testActualTime });

    const seekMins = Math.floor(offsetSecs / 60);
    const seekSecs = String(offsetSecs % 60).padStart(2, '0');
    statusEl.innerHTML = `Match ${firstMatch.matchNumber} → ${new Date(testActualTime * 1000).toLocaleString()} · stream: ${chosenStream.date} · offset: ${seekMins}m${seekSecs}s. <a href="#" onclick="viewMatchDetail('${firstMatch.key}');return false;" style="color:#60a5fa;text-decoration:none;">Open match →</a>`;
};

window.devResetStreamSeekTest = async function () {
    const statusEl = document.getElementById('dev-stream-status');
    const allMatches = await db.matches.toArray();
    if (!allMatches.length) { if (statusEl) statusEl.textContent = 'No matches in DB.'; return; }
    allMatches.sort((a, b) => a.matchNumber - b.matchNumber);
    const firstMatch = allMatches[0];
    await db.matches.update(firstMatch.key, { actualTime: null });
    if (statusEl) statusEl.textContent = `Match ${firstMatch.matchNumber} actualTime cleared. Re-sync schedule to fully restore.`;
};

window.applyTimeMachineSnapshot = async function () {
    const statusEl = document.getElementById('devTimeMachineStatus');
    const inputEl  = document.getElementById('devTimeMachineInput');
    const cutoff   = parseInt(inputEl?.value ?? '');
    if (isNaN(cutoff) || cutoff < 0) {
        if (statusEl) statusEl.innerHTML = '<span style="color:#f87171;">Enter a valid match number (≥ 0).</span>';
        return;
    }
    const eventKey = (document.getElementById('eventKeyInput')?.value ?? '').trim().toLowerCase();
    if (!eventKey) {
        if (statusEl) statusEl.innerHTML = '<span style="color:#f87171;">Set an event key first.</span>';
        return;
    }
    if (statusEl) statusEl.innerHTML = '<span style="color:#94a3b8;">Applying…</span>';

    let matchesReset = 0, teamsUpdated = 0, scoutRows = 0, timesUpdated = 0;

    // ── 1. Roll back db.matches: erase scores for qual matches > cutoff ──────
    const allMatches = await db.matches.toArray();
    const sortedAll  = [...allMatches].sort((a, b) => (a.matchNumber ?? 0) - (b.matchNumber ?? 0));

    for (const m of allMatches) {
        if ((m.matchNumber ?? 0) > cutoff && (m.redScore ?? -1) >= 0) {
            await db.matches.update(m.key, { redScore: -1, blueScore: -1, redBreakdown: null, blueBreakdown: null });
            matchesReset++;
        }
    }

    // ── 2. Set future predictedTime on post-cutoff matches ────────────────────
    const playedSorted = sortedAll.filter(m => (m.matchNumber ?? 0) <= cutoff && (m.redScore ?? -1) >= 0);
    const postCutoff   = sortedAll.filter(m => (m.matchNumber ?? 0) > cutoff);
    if (postCutoff.length) {
        let gap = 480;
        if (playedSorted.length >= 2) {
            const last = playedSorted[playedSorted.length - 1];
            const prev = playedSorted[playedSorted.length - 2];
            const tLast = last.predictedTime ?? last.time;
            const tPrev = prev.predictedTime ?? prev.time;
            if (tLast && tPrev && tLast > tPrev) gap = Math.max(300, Math.min(900, tLast - tPrev));
        }
        // Always anchor to real now so countdowns show positive values regardless of when the event was
        let t = Math.floor(Date.now() / 1000) + gap;
        for (const m of postCutoff) {
            await db.matches.update(m.key, { predictedTime: t });
            t += gap;
            timesUpdated++;
        }
    }

    // ── 3. Roll back db.teams: filter rawStatboticsData for this event ────────
    const allTeams = await db.teams.toArray();
    for (const team of allTeams) {
        const raw = team.rawStatboticsData ?? [];
        const filtered = raw.filter(m => {
            if (!m.match?.startsWith(eventKey + '_qm')) return true;
            const n = parseInt(m.match.slice(eventKey.length + 3));
            return isNaN(n) || n <= cutoff;
        });
        if (filtered.length === raw.length) continue;
        const played = filtered.filter(m => m.event === eventKey && m.epa?.post != null);
        const latestEPA = played.length ? played[played.length - 1].epa.post : team.currentEPA;
        await db.teams.update(team.teamNumber, { rawStatboticsData: filtered, currentEPA: latestEPA });
        teamsUpdated++;
    }

    // ── 4. Roll back scouting localStorage data (trim by match number) ────────
    try {
        const lsKey = `scoutingData_${eventKey}`;
        const rows = JSON.parse(localStorage.getItem(lsKey) ?? 'null');
        if (Array.isArray(rows)) {
            const before = rows.length;
            const kept = rows.filter(r => (r.matchNumber ?? 0) <= cutoff);
            scoutRows = before - kept.length;
            localStorage.setItem(lsKey, JSON.stringify(kept));
        }
    } catch {}

    // ── 5. Clear all event-scoped sync-state localStorage keys ───────────────
    for (const key of [
        `pitData_${eventKey}`,
        `tbaAlliances_${eventKey}`,
        `scoutingFusedStats_${eventKey}`,
        `archiveCoverage_${eventKey}`,
        `wlPreEventSnapshot_${eventKey}`,
    ]) localStorage.removeItem(key);
    // Draft state (not scoped to event but reflects post-draft selections)
    localStorage.removeItem('realDraftState');

    // ── 6. Reset module-level caches and dirty flags ──────────────────────────
    state.wlDetailCache       = null;
    state.wlPreEventCache     = null;
    state.watchListDirty      = true;
    state.wlMatchesRenderedFor = null;

    const parts = [
        `reset ${matchesReset} match score${matchesReset !== 1 ? 's' : ''}`,
        `set ${timesUpdated} future timestamp${timesUpdated !== 1 ? 's' : ''}`,
        `updated ${teamsUpdated} team${teamsUpdated !== 1 ? 's' : ''} in Statbotics history`,
        scoutRows ? `removed ${scoutRows} scouting row${scoutRows !== 1 ? 's' : ''}` : null,
    ].filter(Boolean).join(', ');
    if (statusEl) statusEl.innerHTML =
        `<span style="color:#4ade80;">✓ Done — ${parts}. ` +
        `Re-sync OPR, TBA Matches, and Statbotics to restore live data.</span>`;

    // Re-render the schedule so data-predicted-time attributes reflect the new timestamps
    await window.displaySchedule();
};
