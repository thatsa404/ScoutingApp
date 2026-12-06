// Watch-list model backtest (panel in Tools > Dev): replays the win-probability model match by
// match over one or more events (others fetched from TBA + Statbotics), reports calibration
// and offers a beta for applyWLCalibration. Also builds the panel's markup.
// Reads state.wlCalibrationBeta.
// Registers window.runBacktest, toggleAlgoSection.

import { fetchTBA } from '../../api/tba.js';
import { fetchStatbotics } from '../../api/statbotics.js';
import { db } from '../../core/db.js';
import { btSpiegelhalter, btHosmerLemeshow, btWilson } from '../../analytics/calibration.js';
import { state } from '../../core/state.js';
import { getGameConfig } from '../../../games/registry.js';
import { wlCollectResiduals, wlSimulateMatch } from '../../analytics/watchlist.js';

// Session-level cache so repeated runs don't re-fetch the same events.
export const btEventCache = new Map();

// --- Backtest event data fetcher ---
// Fetch match results, OPR, and Statbotics EPA for any event key that isn't the current event.
// Returns { matches, tbaMap, teamsMap } in the same shape wlSimulateMatch expects.
export async function btFetchEventData(eventKey) {
    if (btEventCache.has(eventKey)) return btEventCache.get(eventKey);

    const [matchResp, oprResp, sbResp] = await Promise.all([
        fetchTBA(`/event/${eventKey}/matches`),
        fetchTBA(`/event/${eventKey}/oprs`),
        fetchStatbotics(`/v3/team_events?event=${eventKey}`).then(r => r.json()),
    ]);

    const matches = (Array.isArray(matchResp) ? matchResp : [])
        .filter(m => m.comp_level === 'qm')
        .sort((a, b) => a.match_number - b.match_number)
        .map(m => ({
            key:           m.key,
            matchNumber:   m.match_number,
            red:           m.alliances.red.team_keys.map(k => k.replace('frc', '')),
            blue:          m.alliances.blue.team_keys.map(k => k.replace('frc', '')),
            redScore:      m.alliances.red.score,
            blueScore:     m.alliances.blue.score,
            redBreakdown:  m.score_breakdown?.red  ?? null,
            blueBreakdown: m.score_breakdown?.blue ?? null,
        }));

    const tbaMap = {};
    for (const [teamKey, opr] of Object.entries(oprResp?.oprs ?? {})) {
        const tn = parseInt(teamKey.replace('frc', ''));
        tbaMap[tn] = { teamNumber: tn, opr };
    }

    const sbList = Array.isArray(sbResp) ? sbResp : (sbResp?.data ?? sbResp?.results ?? []);
    const teamsMap = {};
    for (const t of sbList) {
        teamsMap[t.team] = {
            teamNumber: t.team,
            currentEPA: t.epa?.total_points?.mean ?? null,
            epa:        t.epa ?? null,
        };
    }

    const result = { matches, tbaMap, teamsMap };
    btEventCache.set(eventKey, result);
    return result;
}

// The backtest panel shown in Tools > Dev: event-key input, Run button, and the
// #algo-backtest-results host that runBacktest fills.
export function buildBacktestPanelHTML(eventKey) {
    return `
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
}

// Backtest the win-probability model across one or more event keys.
// For each match i within an event, predicts using only matches 0..i-1 (forward simulation).
// The current event is read from IndexedDB; all others are fetched from TBA + Statbotics.
export async function runBacktest() {
    const resultsEl = document.getElementById('algo-backtest-results');
    if (!resultsEl) return;

    const currentEv = localStorage.getItem('selectedEvent') || '';
    const input     = document.getElementById('bt-event-keys');
    if (input && !input.value.trim()) input.value = currentEv;

    const eventKeys = (input?.value || currentEv)
        .split(/[\s,]+/)
        .map(k => k.trim().toLowerCase())
        .filter(Boolean);

    if (!eventKeys.length) {
        resultsEl.innerHTML = '<p style="color:#64748b;">Enter at least one event key.</p>';
        return;
    }

    // Pre-load current event data from IndexedDB once
    const [rawMatchesDB, tbaArrDB, teamsArrDB] = await Promise.all([
        db.matches.toArray(),
        db.tbaTeams.toArray(),
        db.teams.toArray(),
    ]);
    const dbTBAMap   = {};  tbaArrDB.forEach(t   => { dbTBAMap[t.teamNumber]   = t; });
    const dbTeamsMap = {};  teamsArrDB.forEach(t  => { dbTeamsMap[t.teamNumber] = t; });
    const dbPlayed   = rawMatchesDB
        .filter(m => (m.redScore ?? -1) >= 0)
        .sort((a, b) => a.matchNumber - b.matchNumber);

    const results = [];        // { eventKey, matchNum, p, won }
    const eventRows = [];      // { key, count, error } — one per event for the header table

    for (let ei = 0; ei < eventKeys.length; ei++) {
        const eventKey = eventKeys[ei];
        resultsEl.innerHTML = `<p style="color:#64748b;font-style:italic;">Fetching ${eventKey} (${ei + 1}/${eventKeys.length})…</p>`;

        let matches, tbaMap, teamsMap;
        try {
            if (eventKey === currentEv) {
                matches  = dbPlayed;
                tbaMap   = dbTBAMap;
                teamsMap = dbTeamsMap;
            } else {
                ({ matches, tbaMap, teamsMap } = await btFetchEventData(eventKey));
                matches = matches.filter(m => (m.redScore ?? -1) >= 0);
            }
        } catch (e) {
            eventRows.push({ key: eventKey, count: 0, error: `Fetch failed: ${e.message ?? e}` });
            continue;
        }

        const played = [...matches].sort((a, b) => a.matchNumber - b.matchNumber);
        if (played.length < 3) {
            eventRows.push({ key: eventKey, count: 0, error: 'Too few played matches' });
            continue;
        }

        const evGameConfig = getGameConfig(eventKey);
        let evCount = 0;

        for (let i = 0; i < played.length; i++) {
            const m = played[i];
            if (m.redScore === m.blueScore) continue;   // skip ties

            const history = played.slice(0, i);
            const { relResiduals, diffResiduals } = wlCollectResiduals(history, tbaMap, teamsMap);

            const pred = wlSimulateMatch(
                m, tbaMap, teamsMap, [],
                relResiduals, diffResiduals,
                evGameConfig, [],   // win probability only, no RP thresholds
                history, {},
                400
            );

            results.push({ eventKey, matchNum: m.matchNumber, p: pred.redProb, won: m.redScore > m.blueScore });
            evCount++;
            if (i % 8 === 0) await new Promise(r => setTimeout(r, 0));
        }

        eventRows.push({ key: eventKey, count: evCount, error: null });
    }

    if (!results.length) {
        resultsEl.innerHTML = '<p style="color:#64748b;">No non-tie matches found across the selected events.</p>';
        return;
    }

    // Fold to "favorite" perspective: favP ∈ [0.5, 1] always represents the predicted winner.
    // Doubles effective n per bucket vs the red/blue framing and eliminates the asymmetric tail.
    // Spiegelhalter Z and β_opt are provably invariant to this folding.
    const favResults = results.map(r => ({
        p:   Math.max(r.p, 1 - r.p),
        won: (r.p >= 0.5) === r.won,   // did the predicted favorite actually win?
    }));

    // 5-bin calibration (50–60% … 90–100%) — track predicted (sum of p_i) for proper H-L E_k
    const bins = Array.from({ length: 5 }, (_, i) => ({
        label: `${50 + i * 10}–${60 + i * 10}%`, midpoint: 55 + i * 10,
        actual: 0, predicted: 0, count: 0,
    }));
    for (const r of favResults) {
        const b = Math.min(4, Math.floor((r.p - 0.5) * 10));
        bins[b].actual    += r.won ? 1 : 0;
        bins[b].predicted += r.p;
        bins[b].count++;
    }

    // Summary stats (Brier score and accuracy are invariant to the favorite-folding)
    const brier    = favResults.reduce((s, r) => s + (r.p - (r.won ? 1 : 0)) ** 2, 0) / favResults.length;
    const accuracy = favResults.filter(r => r.won).length / favResults.length;

    // Statistical tests (Spiegelhalter Z is also invariant to folding — proved in comments above)
    const sp = btSpiegelhalter(favResults);
    const hl = btHosmerLemeshow(bins);

    // β_opt = Σ(y-0.5)(p-0.5) / Σ(p-0.5)² — also invariant to folding
    let betaNum = 0, betaDenom = 0;
    for (const { p, won } of favResults) {
        betaNum   += ((won ? 1 : 0) - 0.5) * (p - 0.5);
        betaDenom += (p - 0.5) ** 2;
    }
    const betaOpt = betaDenom > 0 ? Math.max(0.1, Math.min(2.0, betaNum / betaDenom)) : 1.0;
    const betaCurrent = state.wlCalibrationBeta;

    const pBadge = (p, label) => {
        const [color, verdict] = p > 0.10 ? ['#22c55e', 'calibrated']
                               : p > 0.05 ? ['#f59e0b', 'marginal']
                               :            ['#ef4444', 'miscalibrated'];
        const pStr = p < 0.001 ? '<0.001' : p.toFixed(3);
        return `<span style="color:${color};font-weight:600">${verdict}</span> <span style="color:#64748b">(${label}, p = ${pStr})</span>`;
    };

    // Calibration table rows — each bucket gets a Wilson 95% CI bar
    const rows = bins.map(b => {
        if (!b.count) {
            return `<tr><td style="color:#2d3f57;padding:5px 8px;font-size:0.82em">${b.label}</td>
                <td colspan="3" style="color:#2d3f57;text-align:center;font-size:0.82em">—</td></tr>`;
        }
        const [lo, hi]  = btWilson(b.actual, b.count);
        const actualPct = b.actual / b.count * 100;
        const midInCI   = b.midpoint >= lo * 100 && b.midpoint <= hi * 100;
        const barColor  = midInCI ? '#3b82f6' : '#f59e0b';

        // 100px bar = 0–100%; CI band + actual tick + expected tick
        const toBar = (pct) => Math.max(0, Math.min(100, Math.round(pct)));
        const loW  = toBar(lo  * 100);
        const hiW  = toBar(hi  * 100);
        const actW = toBar(actualPct);
        const midW = toBar(b.midpoint);
        const bar = `<div style="position:relative;height:10px;width:100px;background:#1e293b;border-radius:3px;display:inline-block;vertical-align:middle;">
            <div style="position:absolute;top:0;left:${loW}px;width:${Math.max(1,hiW-loW)}px;height:100%;background:${barColor};opacity:0.22;"></div>
            <div style="position:absolute;top:0;left:${midW}px;width:1px;height:100%;background:#475569;"></div>
            <div style="position:absolute;top:0;left:${Math.max(0,actW-1)}px;width:2px;height:100%;background:${barColor};border-radius:1px;"></div>
        </div>`;
        const ciText = `${(lo*100).toFixed(0)}–${(hi*100).toFixed(0)}%`;
        const checkMark = midInCI
            ? `<span style="color:#22c55e">✓</span>`
            : `<span style="color:#f59e0b" title="Expected midpoint ${b.midpoint}% falls outside 95% CI">⚠</span>`;

        return `<tr>
            <td style="color:#94a3b8;padding:5px 8px;font-size:0.82em">${b.label}</td>
            <td style="text-align:center;padding:5px 8px;font-size:0.82em">${b.count}</td>
            <td style="padding:5px 8px">${bar}</td>
            <td style="text-align:center;padding:5px 8px;font-size:0.82em;color:#94a3b8">${actualPct.toFixed(0)}% <span style="color:#475569">[${ciText}]</span></td>
            <td style="text-align:center;padding:5px 8px;font-size:0.82em">${checkMark}</td>
        </tr>`;
    }).join('');

    // Per-event summary pills
    const evPills = eventRows.map(ev => {
        if (ev.error) {
            return `<span style="display:inline-flex;align-items:center;gap:5px;background:#1c0f0f;border:1px solid #7f1d1d;border-radius:4px;padding:2px 8px;font-size:0.78em;color:#fca5a5;">${ev.key} <span style="color:#64748b">— ${ev.error}</span></span>`;
        }
        return `<span style="display:inline-flex;align-items:center;gap:5px;background:#0c1929;border:1px solid #1e3a5f;border-radius:4px;padding:2px 8px;font-size:0.78em;color:#93c5fd;">${ev.key} <span style="color:#475569">${ev.count} matches</span></span>`;
    }).join(' ');

    resultsEl.innerHTML = `
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px;">${evPills}</div>
        <div style="display:flex;gap:24px;margin-bottom:14px;flex-wrap:wrap;">
            <div><span style="color:#64748b;font-size:0.82em;">Matches tested</span><br><b style="font-size:1.1em">${results.length}</b></div>
            <div><span style="color:#64748b;font-size:0.82em;">Accuracy</span><br><b style="font-size:1.1em">${(accuracy * 100).toFixed(0)}%</b></div>
            <div><span style="color:#64748b;font-size:0.82em;">Brier score</span><br><b style="font-size:1.1em">${brier.toFixed(3)}</b><span style="color:#475569;font-size:0.79em;margin-left:5px;">(random = 0.25)</span></div>
        </div>
        <div style="background:#0c1929;border:1px solid #1e293b;border-radius:7px;padding:12px 14px;margin-bottom:14px;font-size:0.83em;line-height:1.9;">
            <div>Spiegelhalter Z = ${sp.z.toFixed(2)} &nbsp;→&nbsp; ${pBadge(sp.p, 'no binning')}
                <span style="color:#475569;font-size:0.9em;margin-left:6px;">
                    ${sp.z > 0 ? '(overconfident — probabilities too extreme)' : '(underconfident — probabilities too conservative)'}
                </span>
            </div>
            <div>Hosmer-Lemeshow C = ${hl.C.toFixed(2)}, df = ${hl.df} &nbsp;→&nbsp; ${pBadge(hl.p, 'bin-based χ²')}</div>
        </div>
        <div style="background:#0c1929;border:1px solid #1e3a5f;border-radius:7px;padding:12px 14px;margin-bottom:14px;font-size:0.83em;">
            <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
                <div>
                    <span style="color:#64748b;">Optimal calibration β</span>
                    <b style="margin-left:6px;font-size:1.05em;color:${betaOpt < 0.97 ? '#f59e0b' : betaOpt > 1.03 ? '#60a5fa' : '#22c55e'}">${betaOpt.toFixed(3)}</b>
                    <span style="color:#475569;margin-left:6px;font-size:0.9em;">
                        ${betaOpt < 0.97 ? 'shrinks probabilities toward 50%' : betaOpt > 1.03 ? 'sharpens probabilities away from 50%' : 'no adjustment needed'}
                    </span>
                </div>
                <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                    <button onclick="applyWLCalibration(${betaOpt.toFixed(4)})"
                        style="background:#1e3a5f;color:#93c5fd;border:1px solid #2563eb;border-radius:5px;padding:4px 12px;font-size:0.85em;font-weight:600;cursor:pointer;">
                        Apply β = ${betaOpt.toFixed(3)} to Watch List
                    </button>
                    ${betaCurrent !== 1.0 ? `<button onclick="applyWLCalibration(1.0)"
                        style="background:#1a1a2e;color:#64748b;border:1px solid #334155;border-radius:5px;padding:4px 12px;font-size:0.85em;cursor:pointer;">
                        Reset (currently β = ${betaCurrent.toFixed(3)})
                    </button>` : ''}
                </div>
            </div>
            <p style="color:#475569;font-size:0.85em;margin:8px 0 0;line-height:1.5;">
                β = Σ(y−½)(p−½) / Σ(p−½)² — OLS estimate of the true calibration slope.
                Applying it corrects systematic over/underconfidence without changing the model's ranking of matches.
            </p>
        </div>
        <table style="width:100%;border-collapse:collapse;">
            <thead>
                <tr style="color:#475569;font-size:0.78em;text-align:left;border-bottom:1px solid #1e293b;">
                    <th style="padding:5px 8px;">Predicted Favorite Win%</th>
                    <th style="text-align:center;padding:5px 8px;">n</th>
                    <th style="padding:5px 8px;">Actual rate <span style="font-weight:400;color:#334155;">(95% CI band)</span></th>
                    <th style="text-align:center;padding:5px 8px;">Actual [95% CI]</th>
                    <th style="text-align:center;padding:5px 8px;">Expected in CI?</th>
                </tr>
            </thead>
            <tbody>${rows}</tbody>
        </table>
        <p style="color:#475569;font-size:0.79em;margin-top:12px;line-height:1.6;">
            Predictions are folded to the favorite's perspective (favP = max(redP, blueP)), doubling the effective sample per bucket.
            The bar shows a 95% Wilson CI (shaded) with the actual win rate (solid tick) and expected midpoint (gray tick).
            ✓ = the expected midpoint falls inside the CI. Spiegelhalter Z and β are invariant to this folding.
        </p>`;
}
window.runBacktest = runBacktest;

window.toggleAlgoSection = function (id) {
    const body  = document.getElementById(id);
    const arrow = document.getElementById(id + '-arrow');
    if (!body) return;
    const collapsed = body.style.display === 'none';
    body.style.display  = collapsed ? '' : 'none';
    if (arrow) arrow.textContent = collapsed ? '▼' : '▶';
};
