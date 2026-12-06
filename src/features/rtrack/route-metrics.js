// Data > Routes sub-tab (#routeMetricsHost): per-team route metrics for the loaded event
// -- positioning, defense and driving tables plus a quadrant chart -- computed from cached
// tracked matches and memoised in _dfMemo. Registers window.renderRouteMetricsTab.

import { _dfPct } from '../../core/format.js';
import { DF_NEAR, DF_GOAL_RANGE, DF_GOAL_W, defenseTeams, DF_MOMENT_S } from '../../analytics/tracks/defense.js';
import { DV_MIN_SEEN_S, DV_MOVING, DV_TRIP_MIN, drivingTeams } from '../../analytics/tracks/driving.js';
import { destroyChart, replaceChart } from '../../core/charts.js';
import { db } from '../../core/db.js';
import { shortKey } from '../../core/nav.js';
import { routeVideo, openRouteWatch } from './watch.js';
import { _loadedEventKey } from './offline-routes.js';
import { dataChartVisible } from '../scouting/data-tab.js';
import { openRoutesFull } from './fullscreen.js';

let _rmSub = (() => { try { return localStorage.getItem('rtrackRouteSub') || 'positioning'; } catch { return 'positioning'; } })();

export const _rmSort = { positioning: { col: 'nearOpp', dir: -1 }, defense: { col: 'score', dir: -1 }, driving: { col: 'top', dir: -1 } };

// Column definitions. `tip` is the header tooltip AND the line in the explainer, so the
// two can never drift apart.
export const RM_COLS = {
    positioning: [
        { k: 'team', l: 'Team' },
        { k: 'matches', l: 'Matches', tip: 'Tracked matches counted (at least 40% of teleop known).' },
        { k: 'ownZone', l: 'Own zone', f: _dfPct, tip: 'Share of teleop in its own alliance zone (its side of its hub line).' },
        { k: 'neutral', l: 'Neutral', f: _dfPct, tip: 'Share of teleop between the two hub lines.' },
        { k: 'oppZone', l: 'Opp zone', f: _dfPct, tip: 'Share of teleop in the opposing alliance zone.' },
        { k: 'nearOpp', l: 'Near opp', f: _dfPct, tip: `Share of teleop with an opponent within ${DF_NEAR} m (centre to centre). The chart's x axis.` },
        { k: 'nearAlly', l: 'Near ally', f: _dfPct, tip: `Share of teleop with an alliance partner within ${DF_NEAR} m. The chart's y axis.` },
    ],
    defense: [
        { k: 'team', l: 'Team' },
        { k: 'matches', l: 'Matches', tip: 'Tracked matches counted (at least 40% of teleop known).' },
        { k: 'score', l: 'Defense', bar: true, tip: 'Defense score, 0-100: the team\'s rank at this event on opposing-zone time and goal-side time combined. 100 = defends the most.' },
        { k: 'oppZone', l: 'Opp zone', f: _dfPct, tip: 'Share of teleop in the opposing alliance zone. The strongest single sign of defense.' },
        { k: 'goal', l: 'Goal-side', f: _dfPct, tip: `Share of teleop standing between an opponent (within ${DF_GOAL_RANGE} m) and the hub that opponent scores in: within ${DF_GOAL_W} m of the line from robot to hub.` },
        { k: 'nearOpp', l: 'Near opp', f: _dfPct, tip: `Share of teleop with an opponent within ${DF_NEAR} m.` },
        { k: 'shadowS', l: 'Shadowing', f: (v, r) => `${v.toFixed(0)} s/match${r.shadowTop ? ` <span style="color:#64748b;">(most: ${r.shadowTop[0]})</span>` : ''}`,
          tip: `Seconds per match spent within ${DF_NEAR} m of an opponent, and the opponent it was closest to most often.` },
        { k: 'mirror', l: 'Mirroring*', f: (v, r) => `${_dfPct(v)}${r.mirrorTop ? ` <span style="color:#64748b;">(${r.mirrorTop[0]})</span>` : ''}`,
          tip: 'EXPERIMENTAL. Share of 8-second windows in which its sideways (y) movement follows an opponent 1.5-8 m away (correlation >= 0.7) -- covering a robot from a distance. Not part of the score: it barely matched scouts\' defense calls.' },
    ],
    driving: [
        { k: 'team', l: 'Team' },
        { k: 'matches', l: 'Matches', tip: `Tracked matches with at least ${DV_MIN_SEEN_S} s of seen motion.` },
        { k: 'distMin', l: 'Distance', f: (v) => `${v.toFixed(0)} m/min`, tip: 'Metres driven per minute it was tracked (seen motion only), so camera coverage does not inflate it.' },
        { k: 'moving', l: 'Moving', f: _dfPct, tip: `Share of tracked time faster than ${DV_MOVING} m/s.` },
        { k: 'cruise', l: 'Cruise', f: (v) => v == null ? '—' : `${v.toFixed(1)} m/s`, tip: 'Median speed while moving.' },
        { k: 'top', l: 'Top speed', f: (v) => v == null ? '—' : `${v.toFixed(1)} m/s`, tip: 'Fastest 1-second average in a match, median across its matches -- so one bad match cannot set it.' },
        { k: 'accel', l: 'Hard accel', f: (v) => v == null ? '—' : `${v.toFixed(1)} m/s²`, tip: 'The 90th-percentile change of velocity while moving (speeding up, braking and turning), median across matches. Higher = punchier, or more jinking.' },
        { k: 'eff', l: 'Path eff.', f: _dfPct, tip: `Straight-line distance over distance driven, per trip between stops (trips of ${DV_TRIP_MIN} m or more), median. 100% = drives dead straight; low = weaving, circling or wandering.` },
    ],
};

export const RM_INTRO = {
    positioning: `Where each team plays in teleop, and who it plays near. The chart puts every team on time near an opponent (x) against time near an alliance partner (y); the dashed lines are the event medians. Bottom-right robots engage opponents away from their partners -- defenders; top-left robots work alongside their partners. Click a point to find its row.`,
    defense: `How much each team defends, in teleop. The defense score combines the two measures that best matched the scouts' per-shift "Defender?" calls on 2026gal (score vs. how often scouts flagged each team: r = 0.86). Click a row for its longest defensive stretches; ▶ opens the video there with both robots shown.`,
    driving: `How each robot drives, from the smoothed routes, counting only stretches it was continuously seen -- a gap is never treated as driving. Peaks are medians across matches so one misidentified match cannot set them.`,
};

export const RM_CAVEAT = `All numbers come from tracked routes: a robot misidentified for a stretch carries its numbers to the wrong team (about 4% of route time on curated matches), and anything the camera cannot see is left out. Treat teams with fewer than 3 matches (amber dot) as indicative.`;

let _dfMemo = { key: null, list: null, drive: null, docs: 0, ev: null };

export async function renderRouteMetricsTab() {
    const host = document.getElementById('routeMetricsHost');
    if (!host) return;
    const ev = _loadedEventKey();
    const msg = (t) => { host.innerHTML = `<p style="color:#94a3b8;font-size:0.85em;">${t}</p>`;
                         destroyChart('routeQuadrant'); };
    if (!ev) return msg('Load an event to see route metrics.');
    let docs = [];
    try { docs = await db.matchTracks.where('eventKey').equals(ev).toArray(); } catch {}
    docs = docs.filter(d => /_qm\d+$/.test(d.key || d.match?.key || ''));
    if (!docs.length) return msg(`No tracked matches for ${ev} yet. Routes download when the event loads.`);
    const memoKey = ev + '|' + docs.map(d => d.key + (d.generator?.createdAt || '')).sort().join(',');
    if (_dfMemo.key !== memoKey) {
        msg(`Computing from ${docs.length} tracked matches…`);
        await new Promise(r => setTimeout(r, 0));
        _dfMemo = { key: memoKey, list: defenseTeams(docs), drive: drivingTeams(docs), docs: docs.length, ev };
    }
    _rmRender();
}

window.renderRouteMetricsTab = renderRouteMetricsTab;

export function _rmRender() {
    const host = document.getElementById('routeMetricsHost');
    const sub = _rmSub;
    const list = sub === 'driving' ? _dfMemo.drive : _dfMemo.list;
    const tabs = [['positioning', 'Positioning'], ['defense', 'Defense'], ['driving', 'Driving']];
    const defs = RM_COLS[sub].filter(c => c.tip);
    host.innerHTML = `
        <div class="detail-tabs" id="rmSubTabs" style="margin-top:0;margin-bottom:10px;border-bottom:1px solid #1e293b;padding-bottom:4px;">
          ${tabs.map(([k, l]) => `<button class="detail-tab-btn${k === sub ? ' active' : ''}" data-sub="${k}">${l}</button>`).join('')}
        </div>
        <p style="color:#cbd5e1;font-size:0.85em;margin:4px 0 6px;max-width:900px;">${RM_INTRO[sub]}</p>
        <details id="rmDefs" style="margin:0 0 10px;max-width:900px;">
          <summary style="cursor:pointer;color:#60a5fa;font-size:0.82em;">What these numbers mean</summary>
          <dl style="margin:8px 0 0;font-size:0.82em;color:#94a3b8;display:grid;grid-template-columns:max-content 1fr;gap:4px 12px;">
            ${defs.map(c => `<dt style="color:#e2e8f0;font-weight:600;">${c.l}</dt><dd style="margin:0;">${c.tip}</dd>`).join('')}
          </dl>
          <p style="font-size:0.78em;color:#64748b;margin:8px 0 0;">${RM_CAVEAT}</p>
        </details>
        <div style="color:#64748b;font-size:0.78em;margin-bottom:8px;">${list.length} teams · ${_dfMemo.docs} tracked ${_dfMemo.ev} matches${sub === 'driving' ? ' · whole match' : ' · teleop'}</div>
        ${sub === 'positioning' ? `<div id="routeQuadrantContainer" class="chart-container-main" style="height:420px;${dataChartVisible === false ? 'display:none;' : ''}"><canvas id="routeQuadrantChart"></canvas></div>` : ''}
        <div class="tbl-scroll" style="margin-top:12px;">
          <table id="routeMetricsTable"><thead><tr id="routeMetricsHead"></tr></thead><tbody id="routeMetricsBody"></tbody></table>
        </div>`;
    try { if (localStorage.getItem('rtrackRouteDefsOpen') === '1') host.querySelector('#rmDefs').open = true; } catch {}
    host.querySelector('#rmDefs').addEventListener('toggle', (e) => {
        try { localStorage.setItem('rtrackRouteDefsOpen', e.target.open ? '1' : '0'); } catch {}
    });
    host.querySelectorAll('#rmSubTabs button').forEach(b => b.onclick = () => {
        _rmSub = b.dataset.sub;
        try { localStorage.setItem('rtrackRouteSub', _rmSub); } catch {}
        _rmRender();
    });
    destroyChart('routeQuadrant');
    if (sub === 'positioning') _dfQuadrant(_dfMemo.list);
    _rmTable(sub, list);
}

export function _dfQuadrant(list) {
    const cv = document.getElementById('routeQuadrantChart');
    if (!cv) return;
    const pts = list.filter(r => r.nearOpp != null && r.nearAlly != null);
    const med = (k) => { const v = pts.map(r => r[k]).sort((a, b) => a - b); return v.length ? v[v.length >> 1] * 100 : 0; };
    const mx = med('nearOpp'), my = med('nearAlly');
    const colour = (s) => `hsl(${Math.round(210 - 210 * s / 100)}, 80%, ${s > 70 ? 60 : 55}%)`;
    const labels = {
        id: 'dfLabels',
        afterDatasetsDraw(chart) {
            const { ctx, chartArea: a, scales: { x, y } } = chart;
            ctx.save();
            ctx.strokeStyle = 'rgba(148,163,184,0.45)'; ctx.setLineDash([4, 4]);
            ctx.beginPath(); ctx.moveTo(x.getPixelForValue(mx), a.top); ctx.lineTo(x.getPixelForValue(mx), a.bottom);
            ctx.moveTo(a.left, y.getPixelForValue(my)); ctx.lineTo(a.right, y.getPixelForValue(my)); ctx.stroke();
            ctx.setLineDash([]);
            ctx.font = '600 10px system-ui, sans-serif'; ctx.fillStyle = '#cbd5e1';
            chart.getDatasetMeta(0).data.forEach((p, k) => ctx.fillText(pts[k].team, p.x + 6, p.y - 5));
            ctx.font = '11px system-ui, sans-serif'; ctx.fillStyle = '#64748b';
            ctx.textAlign = 'right'; ctx.fillText('engages opponents, away from partners', a.right - 8, a.bottom - 8);
            ctx.textAlign = 'left'; ctx.fillText('works alongside partners', a.left + 8, a.top + 14);
            ctx.restore();
        },
    };
    replaceChart('routeQuadrant', cv, {
        type: 'scatter',
        data: { datasets: [{
            data: pts.map(r => ({ x: 100 * r.nearOpp, y: 100 * r.nearAlly })),
            pointBackgroundColor: pts.map(r => colour(r.score)), pointRadius: pts.map(r => r.matches >= 3 ? 5 : 3),
            pointBorderColor: '#0f172a',
        }] },
        options: {
            responsive: true, maintainAspectRatio: false, animation: false,
            plugins: {
                legend: { display: false },
                tooltip: { callbacks: { label: (c) => {
                    const r = pts[c.dataIndex];
                    return `${r.team}: near opp ${_dfPct(r.nearOpp)}, near ally ${_dfPct(r.nearAlly)}, defense ${r.score} (${r.matches} matches)`;
                } } },
            },
            scales: {
                x: { title: { display: true, text: 'Time near an opponent (%)', color: '#94a3b8' }, ticks: { color: '#94a3b8' }, grid: { color: '#1e293b' }, min: 0 },
                y: { title: { display: true, text: 'Time near an alliance partner (%)', color: '#94a3b8' }, ticks: { color: '#94a3b8' }, grid: { color: '#1e293b' }, min: 0 },
            },
            onClick: (_e, els) => {
                if (!els.length) return;
                const row = document.querySelector(`#routeMetricsBody tr[data-team="${pts[els[0].index].team}"]`);
                if (row) { row.scrollIntoView({ block: 'center', behavior: 'smooth' }); row.style.background = '#1e3a5f';
                           setTimeout(() => { row.style.background = ''; }, 1600); }
            },
        },
        plugins: [labels],
    });
}

export function _rmTable(sub, list) {
    const cols = RM_COLS[sub], sort = _rmSort[sub];
    const head = document.getElementById('routeMetricsHead'), body = document.getElementById('routeMetricsBody');
    head.innerHTML = cols.map(c => `<th data-k="${c.k}" title="${(c.tip || '').replace(/"/g, '&quot;')}"
        style="cursor:pointer;white-space:nowrap;">${c.l} ↕</th>`).join('');
    head.querySelectorAll('th').forEach(th => th.onclick = () => {
        const k = th.dataset.k;
        _rmSort[sub] = { col: k, dir: sort.col === k ? -sort.dir : (k === 'team' ? 1 : -1) };
        _rmTable(sub, list);
    });
    const v = (r, k) => k === 'team' ? Number(r.team) : (r[k] ?? -1);
    const rows = [...list].sort((a, b) => sort.dir * (v(a, sort.col) - v(b, sort.col)));
    const bar = (s) => `<span style="display:inline-block;width:30px;text-align:right;">${s}</span>`
        + `<span style="display:inline-block;margin-left:6px;width:60px;height:6px;border-radius:3px;background:#1e293b;vertical-align:middle;">`
        + `<span style="display:block;width:${s * 0.6}px;height:6px;border-radius:3px;background:hsl(${Math.round(210 - 210 * s / 100)},80%,55%);"></span></span>`;
    const cell = (c, r) => {
        if (c.k === 'team') return `<td style="font-weight:700;">${r.team}</td>`;
        if (c.k === 'matches') return `<td>${r.matches}${r.matches < 3 ? ' <span style="color:#f59e0b;" title="Fewer than 3 matches: treat as indicative">●</span>' : ''}</td>`;
        if (c.bar) return `<td>${bar(r[c.k])}</td>`;
        return `<td>${c.f ? c.f(r[c.k], r) : r[c.k]}</td>`;
    };
    body.innerHTML = rows.map(r => `<tr data-team="${r.team}"${sub === 'defense' ? ' style="cursor:pointer;"' : ''}>${cols.map(c => cell(c, r)).join('')}</tr>`).join('');
    if (sub !== 'defense') return;
    body.querySelectorAll('tr[data-team]').forEach(tr => tr.onclick = () => {
        const nx = tr.nextElementSibling;
        if (nx && nx.classList.contains('df-moments')) { nx.remove(); return; }
        const r = list.find(x => x.team === tr.dataset.team);
        const ms = r.moments.slice(0, 12);
        const row = document.createElement('tr');
        row.className = 'df-moments';
        // Sticky and viewport-wide: on a phone the table scrolls sideways, and the moments
        // must stay on screen whichever column the row was tapped from.
        row.innerHTML = `<td colspan="${cols.length}" style="background:#0b1220;padding:8px 12px;">
            <div style="position:sticky;left:0;max-width:calc(100vw - 48px);">
            ${ms.length ? `<div style="color:#94a3b8;font-size:12px;margin-bottom:6px;">Longest stretches engaged away from its own zone (goal-side of, or within ${DF_NEAR} m of, an opponent):</div>`
                + ms.map((m, i) => `<button data-i="${i}" style="margin:2px 4px 2px 0;padding:3px 9px;font-size:12px;border-radius:6px;cursor:pointer;
                    border:1px solid #334155;background:transparent;color:#cbd5e1;">▶ ${shortKey(m.key)} · ${Math.round(m.t)}s · ${m.dur.toFixed(0)} s${m.target ? ` on ${m.target}` : ''}</button>`).join('')
              : '<span style="color:#64748b;font-size:12px;">No defensive stretches over ' + DF_MOMENT_S + ' s.</span>'}
            </div></td>`;
        tr.after(row);
        row.querySelectorAll('button[data-i]').forEach(b => b.onclick = (e) => {
            e.stopPropagation();
            const m = ms[Number(b.dataset.i)];
            const teams = new Set([r.team, ...(m.target ? [m.target] : [])]);
            if (routeVideo(m.doc)) openRouteWatch(m.doc, { t: m.t, teams });
            else openRoutesFull(m.doc, { teams, tNow: m.t + m.dur });
        });
    });
}
