// Data > Scouting > Curation sub-tab: data-quality checks on the event's scouting sheets --
// match and pit coverage, foul points, outlier matches, scouting vs EPA, unknown team
// numbers, plus a game-specific section. Read-only; registers no window handlers.

import { db } from '../../core/db.js';
import { processScoutingData, detectCumulativeReportingMode } from '../../../games/registry.js';
import { getScoutingColumnOverrides } from '../../api/sheets.js';
import { deduplicateTeamRows } from './fusion.js';

export async function renderCurationTab() {
    const container = document.getElementById('scouting-curation-content');
    if (!container) return;

    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    const rawStr    = localStorage.getItem(`scoutingData_${eventKey}`);
    const pitRawStr = localStorage.getItem(`pitData_${eventKey}`);
    if (!rawStr && !pitRawStr) {
        container.innerHTML = '<p style="color:#64748b;font-style:italic;margin-top:20px;">No scouting data loaded.</p>';
        return;
    }

    container.innerHTML = '<p style="color:#64748b;font-style:italic;margin-top:20px;">Computing…</p>';

    let config = null, byTeam = {}, observations = [];
    let dedupedByTeam = {}, scoutIndex = {};
    let reportingMode = 'unknown', isCumulative = true;

    if (rawStr) {
        const processed = processScoutingData(eventKey, JSON.parse(rawStr), getScoutingColumnOverrides(eventKey));
        if (!processed) { container.innerHTML = '<p style="color:#64748b;font-style:italic;">No game config for this event.</p>'; return; }
        ({ config, byTeam, observations } = processed);
        for (const [tn, rows] of Object.entries(byTeam)) {
            dedupedByTeam[tn] = deduplicateTeamRows(rows).rows;
        }
        for (const [tn, rows] of Object.entries(dedupedByTeam)) {
            for (const r of rows) {
                if (!scoutIndex[r.matchNumber]) scoutIndex[r.matchNumber] = {};
                scoutIndex[r.matchNumber][tn] = r;
            }
        }
    }

    const tbaMatches    = await db.matches.where('eventKey').equals(eventKey).toArray();
    const hasBreakdowns = tbaMatches.some(m => m.redBreakdown);

    if (rawStr && config) {
        reportingMode = hasBreakdowns
            ? detectCumulativeReportingMode(tbaMatches, config.teleopFuseStats ?? [])
            : 'unknown';
        isCumulative = reportingMode !== 'separate';
    }

    let html = '';
    if (!rawStr) {
        html += '<p style="color:#64748b;font-style:italic;font-size:0.85em;margin:0 0 16px;">No match scouting data loaded — showing pit scouting only.</p>';
    }

    // ── 1. MATCH COVERAGE ───────────────────────────────────────────────────
    const allMatchNums = tbaMatches.map(m => m.matchNumber).sort((a, b) => a - b);
    const matchCoverage = allMatchNums.map(mn => {
        const m = tbaMatches.find(x => x.matchNumber === mn);
        const sc = scoutIndex[mn] || {};
        const redScouted  = (m?.red  || []).filter(t => sc[t]).length;
        const blueScouted = (m?.blue || []).filter(t => sc[t]).length;
        return { mn, m, sc, redScouted, blueScouted,
            redTotal: (m?.red || []).length, blueTotal: (m?.blue || []).length };
    });

    const fullyUnscouted = matchCoverage.filter(c => c.redScouted === 0 && c.blueScouted === 0);
    const partial        = matchCoverage.filter(c => (c.redScouted > 0 || c.blueScouted > 0) &&
                                                      (c.redScouted < c.redTotal || c.blueScouted < c.blueTotal));
    const fullyCovered   = matchCoverage.filter(c => c.redScouted === c.redTotal && c.blueScouted === c.blueTotal);

    const summaryStyle = (color) => `cursor:pointer;list-style:none;display:flex;align-items:center;gap:0;margin-bottom:0;padding:6px 0;`;
    const hdrStyle = (color) => `font-size:0.7em;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;border-left:3px solid ${color};padding-left:10px;color:#94a3b8;flex:1;`;
    const chevron = `<span class="curation-chevron" style="color:#475569;font-size:0.9em;margin-left:8px;transition:transform 0.15s;">▼</span>`;

    if (rawStr) html += `
    <details style="margin-bottom:20px;">
        <summary style="${summaryStyle('#64748b')}">
            <span style="${hdrStyle('#64748b')}">Match Coverage</span>
            <span style="font-size:0.75em;color:#64748b;margin-right:8px;"><span style="color:#4ade80;">${fullyCovered.length}</span> full · <span style="color:#f59e0b;">${partial.length}</span> partial · <span style="color:#ef4444;">${fullyUnscouted.length}</span> unscouted</span>
            ${chevron}
        </summary>
        <div style="margin-top:12px;">
        <div style="display:flex;gap:16px;flex-wrap:wrap;margin-bottom:12px;">
            <div style="background:#0f2010;border:1px solid #166534;border-radius:6px;padding:10px 16px;text-align:center;">
                <div style="color:#4ade80;font-size:1.4em;font-weight:700;">${fullyCovered.length}</div>
                <div style="color:#64748b;font-size:0.72em;">Fully scouted</div>
            </div>
            <div style="background:#1a1500;border:1px solid #854d0e;border-radius:6px;padding:10px 16px;text-align:center;">
                <div style="color:#f59e0b;font-size:1.4em;font-weight:700;">${partial.length}</div>
                <div style="color:#64748b;font-size:0.72em;">Partially scouted</div>
            </div>
            <div style="background:#1a0a0a;border:1px solid #7f1d1d;border-radius:6px;padding:10px 16px;text-align:center;">
                <div style="color:#ef4444;font-size:1.4em;font-weight:700;">${fullyUnscouted.length}</div>
                <div style="color:#64748b;font-size:0.72em;">Unscouted</div>
            </div>
        </div>
        <div style="overflow-x:auto;">
        <table style="width:100%;border-collapse:collapse;font-size:0.78em;">
            <thead><tr style="color:#64748b;border-bottom:1px solid #334155;">
                <th style="text-align:left;padding:4px 8px;">Match</th>
                <th style="text-align:center;padding:4px 8px;">Red scouted</th>
                <th style="text-align:center;padding:4px 8px;">Blue scouted</th>
                <th style="text-align:left;padding:4px 8px;">Missing teams</th>
            </tr></thead>
            <tbody>
            ${matchCoverage.map(({ mn, m, sc, redScouted, blueScouted, redTotal, blueTotal }) => {
                const full = redScouted === redTotal && blueScouted === blueTotal;
                const none = redScouted === 0 && blueScouted === 0;
                const missing = [...(m?.red || []).filter(t => !sc[t]), ...(m?.blue || []).filter(t => !sc[t])];
                return `<tr style="border-bottom:1px solid #1e293b;">
                    <td style="padding:4px 8px;color:#60a5fa;">QM ${mn}</td>
                    <td style="text-align:center;padding:4px 8px;color:${redScouted === redTotal ? '#4ade80' : '#f59e0b'};">${redScouted}/${redTotal}</td>
                    <td style="text-align:center;padding:4px 8px;color:${blueScouted === blueTotal ? '#4ade80' : '#f59e0b'};">${blueScouted}/${blueTotal}</td>
                    <td style="padding:4px 8px;color:#94a3b8;">${missing.length ? missing.join(', ') : '—'}</td>
                </tr>`;
            }).join('')}
            </tbody>
        </table>
        </div>
        </div>
    </details>`;

    // ── 2. PIT SCOUTING COVERAGE ─────────────────────────────────────────────
    {
        // Build full team list: TBA match alliances → scouting byTeam → db.teams (synced team list)
        const eventTeams = new Set();
        for (const m of tbaMatches) {
            for (const t of [...(m.red || []), ...(m.blue || [])]) eventTeams.add(t);
        }
        if (!eventTeams.size) {
            for (const tn of Object.keys(byTeam)) eventTeams.add(tn);
        }
        if (!eventTeams.size) {
            const dbTeams = await db.teams.where('eventKey').equals(eventKey).toArray();
            for (const t of dbTeams) eventTeams.add(String(t.teamNumber));
        }

        if (!pitRawStr) {
            html += `
            <details style="margin-bottom:20px;">
                <summary style="${summaryStyle('#64748b')}">
                    <span style="${hdrStyle('#64748b')}">Pit Scouting Coverage</span>
                    <span style="font-size:0.75em;color:#475569;margin-right:8px;">No pit data loaded</span>
                    ${chevron}
                </summary>
                <div style="margin-top:12px;">
                    <p style="color:#475569;font-size:0.85em;font-style:italic;">Sync a pit scouting sheet from the Home tab to see coverage.</p>
                </div>
            </details>`;
        } else {
            const pitRows = JSON.parse(pitRawStr);

            // Find which event teams have a pit row (value-match heuristic)
            const pittedTeams = new Set();
            for (const row of pitRows) {
                for (const v of Object.values(row)) {
                    const trimmed = String(v).trim();
                    if (eventTeams.has(trimmed)) { pittedTeams.add(trimmed); break; }
                }
            }

            const sort = arr => [...arr].sort((a, b) => parseInt(a) - parseInt(b));
            const missing  = sort([...eventTeams].filter(t => !pittedTeams.has(t)));
            const scouted  = sort([...eventTeams].filter(t => pittedTeams.has(t)));

            const chip = (tn, color) =>
                `<span onclick="viewTeamDetail(${tn}, 'pit-data')" style="cursor:pointer;display:inline-block;padding:2px 8px;border-radius:12px;background:${color}22;border:1px solid ${color}55;color:${color};font-size:0.78em;font-weight:600;margin:2px;">${tn}</span>`;

            html += `
            <details style="margin-bottom:20px;">
                <summary style="${summaryStyle('#64748b')}">
                    <span style="${hdrStyle('#64748b')}">Pit Scouting Coverage</span>
                    <span style="font-size:0.75em;color:#64748b;margin-right:8px;"><span style="color:#4ade80;">${scouted.length}</span> scouted · <span style="color:#ef4444;">${missing.length}</span> missing</span>
                    ${chevron}
                </summary>
                <div style="margin-top:12px;">
                    <div style="display:flex;gap:16px;flex-wrap:wrap;margin-bottom:14px;">
                        <div style="background:#0f2010;border:1px solid #166534;border-radius:6px;padding:10px 16px;text-align:center;">
                            <div style="color:#4ade80;font-size:1.4em;font-weight:700;">${scouted.length}</div>
                            <div style="color:#64748b;font-size:0.72em;">Pit scouted</div>
                        </div>
                        <div style="background:#1a0a0a;border:1px solid #7f1d1d;border-radius:6px;padding:10px 16px;text-align:center;">
                            <div style="color:#ef4444;font-size:1.4em;font-weight:700;">${missing.length}</div>
                            <div style="color:#64748b;font-size:0.72em;">Not scouted</div>
                        </div>
                        <div style="background:#0c1220;border:1px solid #1e3a5f;border-radius:6px;padding:10px 16px;text-align:center;">
                            <div style="color:#60a5fa;font-size:1.4em;font-weight:700;">${pitRows.length}</div>
                            <div style="color:#64748b;font-size:0.72em;">Pit entries total</div>
                        </div>
                    </div>
                    ${missing.length ? `
                    <div style="margin-bottom:12px;">
                        <div style="color:#ef4444;font-size:0.72em;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;margin-bottom:6px;">Not yet scouted</div>
                        <div>${missing.map(t => chip(t, '#ef4444')).join('')}</div>
                    </div>` : `<p style="color:#4ade80;font-size:0.85em;margin:0 0 12px;">All ${eventTeams.size} teams have been pit scouted.</p>`}
                    ${scouted.length ? `
                    <div>
                        <div style="color:#4ade80;font-size:0.72em;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;margin-bottom:6px;">Scouted</div>
                        <div>${scouted.map(t => chip(t, '#4ade80')).join('')}</div>
                    </div>` : ''}
                </div>
            </details>`;
        }
    }

    // ── 3. FOUL POINTS ──────────────────────────────────────────────────────
    if (hasBreakdowns) {
        const foulRows = [];
        for (const m of tbaMatches) {
            for (const [alliance, breakdown, oppBreakdown] of [
                ['red',  m.redBreakdown,  m.blueBreakdown],
                ['blue', m.blueBreakdown, m.redBreakdown],
            ]) {
                if (!breakdown || !oppBreakdown) continue;
                // foulPoints on the breakdown = pts awarded TO this alliance FROM opponent fouls
                const foulPts = breakdown.foulPoints ?? 0;
                foulRows.push({ mn: m.matchNumber, alliance, foulPts, teams: m[alliance] || [] });
            }
        }
        const avgFoul = foulRows.length ? foulRows.reduce((s, r) => s + r.foulPts, 0) / foulRows.length : 0;
        const perRobot = (avgFoul / 3).toFixed(1);

        html += `
        <details style="margin-bottom:20px;">
            <summary style="${summaryStyle('#a78bfa')}">
                <span style="${hdrStyle('#a78bfa')}">Foul Points Received</span>
                <span style="font-size:0.75em;color:#64748b;margin-right:8px;"><span style="color:#f8fafc;">${avgFoul.toFixed(1)}</span> pts/alliance · <span style="color:#f8fafc;">${perRobot}</span> pts/robot</span>
                ${chevron}
            </summary>
            <div style="margin-top:12px;">
            <p style="color:#94a3b8;font-size:0.82em;margin:0 0 10px;">Average <strong style="color:#f8fafc;">${avgFoul.toFixed(1)} pts/alliance/match</strong> received from opponent fouls — roughly <strong style="color:#f8fafc;">${perRobot} pts/robot/match</strong> not captured by scouting.</p>
            <div style="overflow-x:auto;">
            <table style="width:100%;border-collapse:collapse;font-size:0.78em;">
                <thead><tr style="color:#64748b;border-bottom:1px solid #334155;">
                    <th style="text-align:left;padding:4px 8px;">Match</th>
                    <th style="padding:4px 8px;">Alliance</th>
                    <th style="text-align:right;padding:4px 8px;">Foul pts received</th>
                    <th style="text-align:right;padding:4px 8px;">Per robot</th>
                </tr></thead>
                <tbody>
                ${foulRows.map(r => `
                    <tr style="border-bottom:1px solid #1e293b;">
                        <td style="padding:4px 8px;color:#60a5fa;">QM ${r.mn}</td>
                        <td style="padding:4px 8px;color:${r.alliance==='red'?'#f87171':'#60a5fa'};">${r.alliance}</td>
                        <td style="text-align:right;padding:4px 8px;color:${r.foulPts>10?'#f59e0b':'#94a3b8'};">${r.foulPts}</td>
                        <td style="text-align:right;padding:4px 8px;color:#64748b;">${(r.foulPts/3).toFixed(1)}</td>
                    </tr>`).join('')}
                </tbody>
            </table>
            </div>
            </div>
        </details>`;
    }

    // ── 4. OUTLIER MATCHES ──────────────────────────────────────────────────
    if (rawStr) {
        const fusedCache = (() => { try { return JSON.parse(localStorage.getItem(`scoutingFusedStats_${eventKey}`)); } catch { return null; } })();

        const getMatchEPA = (tn, row) => {
            const matchFused = fusedCache?.teams?.[tn]?.fusedByMatch?.[String(row.matchNumber)];
            if (matchFused && config.computeFusedEPABreakdown) {
                return config.computeFusedEPABreakdown(matchFused).total;
            }
            return config.computeMatchEPA ? config.computeMatchEPA(row) : 0;
        };

        const outliers = [];
        for (const [tn, rows] of Object.entries(dedupedByTeam)) {
            const played = rows.filter(r => !r.noShow);
            if (played.length < 2) continue;
            const epas = played.map(r => ({ r, epa: getMatchEPA(tn, r) }));
            const mean = epas.reduce((s, x) => s + x.epa, 0) / epas.length;
            const std  = Math.sqrt(epas.reduce((s, x) => s + (x.epa - mean) ** 2, 0) / epas.length);
            for (const { r, epa } of epas) {
                const z = std > 0 ? (epa - mean) / std : 0;
                if (Math.abs(z) >= 1.5) outliers.push({ tn, mn: r.matchNumber, epa, mean, z });
            }
        }
        outliers.sort((a, b) => Math.abs(b.z) - Math.abs(a.z));

        html += `
        <details style="margin-bottom:20px;">
            <summary style="${summaryStyle('#f59e0b')}">
                <span style="${hdrStyle('#f59e0b')}">Match Outliers <span style="color:#475569;font-weight:400;font-size:0.9em;">(≥1.5σ from team mean)</span></span>
                <span style="font-size:0.75em;color:#64748b;margin-right:8px;"><span style="color:${outliers.length>0?'#f59e0b':'#4ade80'};">${outliers.length}</span> found</span>
                ${chevron}
            </summary>
            <div style="margin-top:12px;">
            ${outliers.length === 0 ? '<p style="color:#64748b;font-style:italic;font-size:0.85em;">No significant outliers found.</p>' : `
            <div style="overflow-x:auto;">
            <table style="width:100%;border-collapse:collapse;font-size:0.78em;">
                <thead><tr style="color:#64748b;border-bottom:1px solid #334155;">
                    <th style="text-align:left;padding:4px 8px;">Team</th>
                    <th style="text-align:left;padding:4px 8px;">Match</th>
                    <th style="text-align:right;padding:4px 8px;">Match EPA</th>
                    <th style="text-align:right;padding:4px 8px;">Team avg</th>
                    <th style="text-align:right;padding:4px 8px;">Deviation</th>
                </tr></thead>
                <tbody>
                ${outliers.slice(0, 30).map(o => {
                    const dir = o.z > 0 ? '+' : '';
                    const c   = o.z > 0 ? '#4ade80' : '#ef4444';
                    return `<tr style="border-bottom:1px solid #1e293b;cursor:pointer;" onclick="viewTeamDetail(${o.tn}, 'scouting')">
                        <td style="padding:4px 8px;color:#f8fafc;font-weight:600;white-space:nowrap;">${o.tn}</td>
                        <td style="padding:4px 8px;color:#60a5fa;white-space:nowrap;">QM ${o.mn}</td>
                        <td style="text-align:right;padding:4px 8px;white-space:nowrap;">${o.epa.toFixed(1)}</td>
                        <td style="text-align:right;padding:4px 8px;color:#64748b;white-space:nowrap;">${o.mean.toFixed(1)}</td>
                        <td style="text-align:right;padding:4px 8px;white-space:nowrap;color:${c};">${dir}${o.z.toFixed(2)}σ</td>
                    </tr>`;
                }).join('')}
                </tbody>
            </table>
            </div>`}
            </div>
        </details>`;
    }

    // ── 5. EPA COMPARISON ───────────────────────────────────────────────────
    if (rawStr) {
        const statboticsTeams = await db.teams.toArray();
        const statByTeam = Object.fromEntries(statboticsTeams.map(t => [String(t.teamNumber), t]));
        const fusedCache = (() => { try { return JSON.parse(localStorage.getItem(`scoutingFusedStats_${eventKey}`)); } catch { return null; } })();
        const compRows = Object.entries(dedupedByTeam).map(([tn, rows]) => {
            const rawStats = config.aggregateTeam(rows);
            const fusedResult = fusedCache?.teams?.[tn];
            const breakdown = (fusedResult?.available && config.computeFusedEPABreakdown)
                ? config.computeFusedEPABreakdown(fusedResult.stats)
                : config.computeEPABreakdown(rawStats);
            const statTeam = statByTeam[tn];
            const statEPA = statTeam?.currentEPA ?? null;
            return { tn, scoutEPA: breakdown.total, statEPA, diff: statEPA != null ? breakdown.total - statEPA : null, matches: rawStats.matches, fused: !!fusedResult?.available };
        }).filter(r => r.statEPA != null).sort((a, b) => b.statEPA - a.statEPA);

        const avgGap = compRows.length ? (compRows.reduce((s,r) => s + r.diff, 0) / compRows.length) : 0;
        html += `
        <details style="margin-bottom:20px;">
            <summary style="${summaryStyle('#10b981')}">
                <span style="${hdrStyle('#10b981')}">EPA Comparison <span style="color:#475569;font-weight:400;font-size:0.9em;">(scouting vs Statbotics)</span></span>
                <span style="font-size:0.75em;color:#64748b;margin-right:8px;"><span style="color:${avgGap < -5 ? '#ef4444' : avgGap > 5 ? '#f59e0b' : '#4ade80'};">${avgGap>=0?'+':''}${avgGap.toFixed(1)}</span> avg gap · ${compRows.length} teams</span>
                ${chevron}
            </summary>
            <div style="margin-top:12px;">
            <div style="overflow-x:auto;">
            <table style="width:100%;border-collapse:collapse;font-size:0.78em;">
                <thead><tr style="color:#64748b;border-bottom:1px solid #334155;">
                    <th style="text-align:left;padding:4px 8px;">Team</th>
                    <th style="text-align:right;padding:4px 8px;">Scout EPA</th>
                    <th style="text-align:right;padding:4px 8px;">Statbotics EPA</th>
                    <th style="text-align:right;padding:4px 8px;">Gap</th>
                    <th style="text-align:right;padding:4px 8px;">Matches</th>
                </tr></thead>
                <tbody>
                ${compRows.map(r => {
                    const gapColor = r.diff > 5 ? '#f59e0b' : r.diff < -5 ? '#ef4444' : '#64748b';
                    const dot = r.fused ? `<span style="display:inline-block;width:5px;height:5px;border-radius:50%;background:#4ade80;margin-left:4px;vertical-align:middle;"></span>` : '';
                    return `<tr style="border-bottom:1px solid #1e293b;cursor:pointer;" onclick="viewTeamDetail(${r.tn}, 'scouting')">
                        <td style="padding:4px 8px;font-weight:600;">${r.tn}</td>
                        <td style="text-align:right;padding:4px 8px;">${r.scoutEPA.toFixed(1)}${dot}</td>
                        <td style="text-align:right;padding:4px 8px;color:#64748b;">${r.statEPA.toFixed(1)}</td>
                        <td style="text-align:right;padding:4px 8px;color:${gapColor};">${r.diff>=0?'+':''}${r.diff.toFixed(1)}</td>
                        <td style="text-align:right;padding:4px 8px;color:#475569;">${r.matches}</td>
                    </tr>`;
                }).join('')}
                </tbody>
            </table>
            </div>
            </div>
        </details>`;
    }

    // ── 6. UNKNOWN TEAM NUMBERS ──────────────────────────────────────────────
    if (rawStr) {
        const knownTeams = new Set();
        for (const m of tbaMatches) {
            for (const t of [...(m.red || []), ...(m.blue || [])]) knownTeams.add(t);
        }

        if (knownTeams.size > 0) {
            // Collect all distinct (teamNumber, matchNumber) pairs not in the event roster
            const unknownMap = {}; // teamNum → Set of matchNumbers
            for (const obs of observations) {
                const tn = String(obs.teamNumber);
                if (!tn || tn === '0') continue;
                if (!knownTeams.has(tn)) {
                    if (!unknownMap[tn]) unknownMap[tn] = new Set();
                    unknownMap[tn].add(obs.matchNumber);
                }
            }

            // Per-match index of scouted team numbers (for finding unscouted alliance partners)
            const matchScoutedTeams = {};
            for (const obs of observations) {
                const tn = String(obs.teamNumber);
                if (!tn || tn === '0') continue;
                if (!matchScoutedTeams[obs.matchNumber]) matchScoutedTeams[obs.matchNumber] = new Set();
                matchScoutedTeams[obs.matchNumber].add(tn);
            }
            const matchIndex = Object.fromEntries(tbaMatches.map(m => [m.matchNumber, m]));

            const unknownEntries = Object.entries(unknownMap)
                .sort(([a], [b]) => Number(a) - Number(b));

            html += `
            <details style="margin-bottom:20px;">
                <summary style="${summaryStyle('#f87171')}">
                    <span style="${hdrStyle('#f87171')}">Unknown Team Numbers <span style="color:#475569;font-weight:400;font-size:0.9em;">(not in TBA event roster)</span></span>
                    <span style="font-size:0.75em;color:#64748b;margin-right:8px;"><span style="color:${unknownEntries.length > 0 ? '#ef4444' : '#4ade80'};">${unknownEntries.length}</span> found</span>
                    ${chevron}
                </summary>
                <div style="margin-top:12px;">
                ${unknownEntries.length === 0
                    ? '<p style="color:#4ade80;font-size:0.85em;margin:0;">All scouted team numbers match the TBA event roster.</p>'
                    : `<p style="color:#94a3b8;font-size:0.82em;margin:0 0 10px;">These team numbers appear in scouting data but not in any TBA match alliance. Likely data entry errors — check the matches listed and correct the team number in the sheet.</p>
                    <div style="overflow-x:auto;">
                    <table style="width:100%;border-collapse:collapse;font-size:0.78em;">
                        <thead><tr style="color:#64748b;border-bottom:1px solid #334155;">
                            <th style="text-align:left;padding:4px 8px;">Scouted #</th>
                            <th style="text-align:right;padding:4px 8px;">Rows</th>
                            <th style="text-align:left;padding:4px 8px;">Matches</th>
                            <th style="text-align:left;padding:4px 8px;">Unscouted in those matches</th>
                        </tr></thead>
                        <tbody>
                        ${unknownEntries.map(([tn, mnSet]) => {
                            const sortedMns = [...mnSet].sort((a, b) => a - b);
                            const matches = sortedMns.map(mn => `QM ${mn}`).join(', ');

                            // Teams in those TBA matches that have no scouting row
                            const unscouted = new Set();
                            for (const mn of sortedMns) {
                                const tbaMatch = matchIndex[mn];
                                if (!tbaMatch) continue;
                                const scouted = matchScoutedTeams[mn] || new Set();
                                for (const t of [...(tbaMatch.red || []), ...(tbaMatch.blue || [])]) {
                                    if (!scouted.has(t)) unscouted.add(t);
                                }
                            }
                            const unscoutedStr = unscouted.size > 0
                                ? [...unscouted].sort((a, b) => Number(a) - Number(b)).join(', ')
                                : '<span style="color:#475569;">—</span>';

                            return `<tr style="border-bottom:1px solid #1e293b;">
                                <td style="padding:4px 8px;color:#f87171;font-weight:600;">${tn}</td>
                                <td style="text-align:right;padding:4px 8px;color:#94a3b8;">${mnSet.size}</td>
                                <td style="padding:4px 8px;color:#94a3b8;">${matches}</td>
                                <td style="padding:4px 8px;color:#fbbf24;font-weight:600;">${unscoutedStr}</td>
                            </tr>`;
                        }).join('')}
                        </tbody>
                    </table>
                    </div>`}
                </div>
            </details>`;
        }
    }

    // ── 7. Game-specific curation section ────────────────────────────────────
    if (config?.curationSection) {
        html += config.curationSection(tbaMatches, matchCoverage, scoutIndex, isCumulative, reportingMode, { summaryStyle, hdrStyle, chevron });
    }

    container.innerHTML = html;
}
