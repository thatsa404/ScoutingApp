// Route inspector: a full-screen overlay for stepping through one match's routes moment
// by moment or frame by frame, with a coverage chart, curator labels, suspected-error
// hints and follow-up flags.
// Registers window.openRouteInspector and window.closeRouteInspector. _inspect holds the
// open inspector's handles (module-private).

import { navLayerClosed, navLayerOpen, setStepNav, attachStepSwipe, shortKey, stepTo } from '../../core/nav.js';
import { inspectSeries, INSPECT_FAST, inspectSuspects, _alpha, INSPECT_DT, INSPECT_FIELD_S, INSPECT_FRAME_S, inspectBudget } from '../../analytics/tracks/inspect.js';
import { galleryEsc } from '../../core/format.js';
import { applyFieldOrientation } from '../../analytics/tracks/geometry.js';
import Chart from 'chart.js/auto';
import { relayUrl } from '../../api/relay.js';
import { loadMatchTracks, routeNeighbors } from './tracks-data.js';
import { _trackSizeCanvas, renderFieldRoutes } from './field-render.js';
import { mountFollowupFlags } from '../schedule/match-detail.js';

let _inspect = null;

export function _closeInspectorDom() {
    if (!_inspect) return;
    _inspect.stop?.();
    try { _inspect.chart?.destroy(); } catch { /* already gone */ }
    window.removeEventListener('resize', _inspect.onResize);
    document.removeEventListener('keydown', _inspect.onKey);
    _inspect.el.remove();
    document.body.style.overflow = '';
    _inspect = null;
}

export function closeRouteInspector() {
    _closeInspectorDom();
    navLayerClosed('routeInspector');
}

window.closeRouteInspector = closeRouteInspector;

export function openRouteInspector(doc, matchKey, opts = {}) {
    _closeInspectorDom();       // replacing an open one keeps its history entry
    const series = inspectSeries(doc);
    if (!series) return;
    const key = matchKey || doc.match?.key || doc.key;
    const all = series.robots.map(r => r.team);
    let shown = new Set(opts.teams ? [...opts.teams].map(String) : all);
    let tNow = opts.tNow != null && opts.tNow < series.tMax ? opts.tNow : series.tMin;
    const BASE = import.meta.env.BASE_URL;
    const btn = 'padding:5px 11px;font-size:12px;border-radius:6px;cursor:pointer;border:1px solid #334155;background:transparent;color:#94a3b8;';

    const el = document.createElement('div');
    el.id = 'routeInspector';
    el.style.cssText = 'position:fixed;inset:0;z-index:9000;background:#0b1220;overflow:auto;padding:10px;display:flex;flex-direction:column;gap:8px;';
    el.innerHTML = `
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
        <b style="font-size:15px;">Inspect ${galleryEsc(key || 'routes')}</b>
        <span id="riNav" class="step-nav"></span>
        <span style="color:#64748b;font-size:12px;">1 s average speed; gaps filled linearly (dashed, faded); red line ${INSPECT_FAST} m/s</span>
        <span style="flex:1;"></span>
        <button onclick="closeRouteInspector()" style="padding:6px 14px;border-radius:8px;border:1px solid #334155;background:#1e293b;color:#e2e8f0;cursor:pointer;">Close</button>
      </div>
      <div id="riTeams" style="display:flex;gap:6px;flex-wrap:wrap;"></div>
      <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:flex-start;">
        <div style="flex:2 1 520px;min-width:0;">
          <div style="display:flex;gap:6px;align-items:center;margin-bottom:4px;flex-wrap:wrap;">
            <span style="font-size:11px;color:#64748b;">Time zoom</span>
            <button id="riZoomOut" style="${btn}" title="Show more of the match">−</button>
            <button id="riZoomIn" style="${btn}" title="Show less of the match, around the slider">+</button>
            <button id="riZoomAll" style="${btn}">Whole match</button>
            <span id="riZoomLbl" style="font-size:11px;color:#94a3b8;"></span>
            <span style="font-size:11px;color:#64748b;">· double-press and drag to zoom to a span, drag sideways to move along the match, or scroll to zoom</span>
          </div>
          <div style="position:relative;height:280px;"><canvas id="riChart"></canvas></div>
          <canvas id="riStrip" style="display:block;width:100%;margin-top:4px;"></canvas>
          <div style="font-size:11px;color:#64748b;margin-top:3px;">
            Coverage per robot: solid = tracked, faded = filled across a gap, red tick = route break, orange tick = a step no robot can make, white ▾ = curator label for that team. Click the chart or strip to move there (a click on a ▾ lands on that label's exact frame). Shift+←/→ steps one frame.
          </div>
          <div style="display:flex;gap:10px;align-items:center;margin-top:8px;">
            <button id="riPlay" style="${btn}">▶</button>
            <input type="range" id="riScrub" min="0" max="1000" value="0" style="flex:1;">
          </div>
        </div>
        <div style="flex:1 1 300px;min-width:260px;">
          <div id="riInner" style="position:relative;width:100%;border-radius:8px;overflow:hidden;">
            <img id="riImg" src="${BASE}${doc.field.imageRef}" alt="field" style="display:block;width:100%;height:auto;">
            <canvas id="riField" style="position:absolute;inset:0;width:100%;height:100%;"></canvas>
          </div>
          <div style="display:flex;gap:8px;align-items:center;margin-top:6px;">
            <button id="riBack" style="${btn}">◀ 1s</button>
            <button id="riFBack" style="${btn}" title="One frame back (Shift+←)">◀ frame</button>
            <span id="riClock" style="font-variant-numeric:tabular-nums;font-size:13px;color:#e2e8f0;min-width:70px;text-align:center;"></span>
            <button id="riFFwd" style="${btn}" title="One frame forward (Shift+→)">frame ▶</button>
            <button id="riFwd" style="${btn}">1s ▶</button>
          </div>
          <div id="riFollow"></div>
          <div style="font-size:13px;font-weight:700;margin:10px 0 4px;">Labelled frames in view</div>
          <div id="riLabelled" style="font-size:12px;max-height:220px;overflow:auto;"></div>
        </div>
      </div>
      <div>
        <div style="font-size:13px;font-weight:700;margin:6px 0 4px;">Where to look</div>
        <div id="riConflicts" style="display:flex;flex-direction:column;gap:3px;font-size:12px;margin-bottom:6px;"></div>
        <div id="riSuspects" style="display:flex;flex-direction:column;gap:3px;font-size:12px;"></div>
      </div>`;
    document.body.appendChild(el);
    document.body.style.overflow = 'hidden';

    const img = el.querySelector('#riImg'), fieldCv = el.querySelector('#riField');
    applyFieldOrientation(el.querySelector('#riInner'), doc);
    const strip = el.querySelector('#riStrip');

    // Curator labels that cannot all be right (rtrack.robots.label_conflicts, exported).
    const allConflicts = doc.labelConflicts || [];
    const seriousConflicts = allConflicts.filter(c => c.kind === 'impossible' || c.kind === 'same-moment');
    const conflictFrames = new Set(seriousConflicts.flatMap(c => [c.a.f, c.b.f]));
    // A labelled frame from an OLDER round than the labelled frames either side of it --
    // how qm44's f1108 (round 1, between rounds 13-15) hid. Not wrong by itself, but it
    // has not been looked at since, and the newer answers around it may disagree.
    const staleFrames = (() => {
        const fr = new Map();
        for (const m of doc.curatorLabels || [])
            if (m.f != null && m.round != null)
                fr.set(m.f, { t: m.t, r: Math.max(fr.get(m.f)?.r ?? 0, m.round) });
        const s = [...fr.entries()].sort((a, b) => a[1].t - b[1].t), out = new Set();
        for (let k = 1; k + 1 < s.length; k++)
            if (s[k][1].r < s[k - 1][1].r && s[k][1].r < s[k + 1][1].r) out.add(s[k][0]);
        return out;
    })();
    let sel = null;              // {t0, t1} while a double-press drag is selecting a span
    let suppressClick = false;   // a pan or a selection ends in a click event; ignore it
    const cursor = {
        id: 'riCursor',
        afterDatasetsDraw(c) {
            const a = c.chartArea;
            if (sel) {                                   // drag-to-zoom selection
                const x0 = c.scales.x.getPixelForValue(Math.min(sel.t0, sel.t1));
                const x1 = c.scales.x.getPixelForValue(Math.max(sel.t0, sel.t1));
                const g = c.ctx; g.save(); g.fillStyle = 'rgba(147,197,253,0.18)';
                g.fillRect(Math.max(x0, a.left), a.top, Math.min(x1, a.right) - Math.max(x0, a.left), a.bottom - a.top);
                g.restore();
            }
            const x = c.scales.x.getPixelForValue(tNow);
            if (x < a.left || x > a.right) return;
            const g = c.ctx; g.save(); g.strokeStyle = '#fbbf24'; g.lineWidth = 1.5;
            g.beginPath(); g.moveTo(x, a.top); g.lineTo(x, a.bottom); g.stroke(); g.restore();
        },
    };
    const pts = (arr) => series.grid.map((t, k) => ({ x: t, y: arr[k] }));
    const chart = new Chart(el.querySelector('#riChart').getContext('2d'), {
        type: 'line',
        data: { datasets: [
            ...series.robots.map(r => ({
                label: r.team, data: pts(r.speed), borderColor: r.colour, borderWidth: 1.5,
                pointRadius: 0, spanGaps: false, hidden: !shown.has(r.team),
                segment: {
                    borderDash: c => (r.interp[c.p1DataIndex] ? [4, 4] : undefined),
                    borderColor: c => (r.interp[c.p1DataIndex] ? _alpha(r.colour, 0.45) : r.colour),
                },
            })),
            { label: 'average of all robots', data: pts(series.avg), borderColor: '#e2e8f0',
              borderWidth: 2.5, pointRadius: 0 },
            { label: `${INSPECT_FAST} m/s`, data: [{ x: series.tMin, y: INSPECT_FAST }, { x: series.tMax, y: INSPECT_FAST }],
              borderColor: 'rgba(248,113,113,0.7)', borderDash: [6, 4], borderWidth: 1, pointRadius: 0 },
        ] },
        options: {
            animation: false, responsive: true, maintainAspectRatio: false, parsing: false,
            interaction: { mode: 'nearest', axis: 'x', intersect: false },
            scales: {
                x: { type: 'linear', min: series.tMin, max: series.tMax,
                     title: { display: true, text: 'match time (s)', color: '#94a3b8' },
                     ticks: { color: '#94a3b8' }, grid: { color: '#1e293b' } },
                y: { min: 0, suggestedMax: 5,
                     title: { display: true, text: 'speed, 1 s average (m/s)', color: '#94a3b8' },
                     ticks: { color: '#94a3b8' }, grid: { color: '#1e293b' } },
            },
            // No hover tooltip: with six robots it covered the very stretch being read.
            plugins: { legend: { display: false }, tooltip: { enabled: false } },
            onClick: (e) => {
                if (suppressClick) { suppressClick = false; return; }
                setT(chart.scales.x.getValueForPixel(e.x));
            },
        },
        plugins: [cursor],
    });

    const drawStrip = () => {
        const a = chart.chartArea; if (!a) return;
        const W = strip.clientWidth || strip.parentElement.clientWidth, rowH = 11;
        const rows = series.robots.filter(r => shown.has(r.team));
        strip.width = W; strip.height = rows.length * rowH + 2;
        const g = strip.getContext('2d'); g.clearRect(0, 0, W, strip.height);
        const px = (t) => a.left + (t - vLo) / Math.max(vHi - vLo, 1e-6) * (a.right - a.left);
        const w = Math.max(1, (a.right - a.left) * INSPECT_DT / Math.max(vHi - vLo, 1e-6) + 0.5);
        rows.forEach((r, i) => {
            const y = i * rowH + 1;
            g.fillStyle = '#94a3b8'; g.font = '9px sans-serif'; g.textAlign = 'right';
            g.fillText(r.team, a.left - 4, y + 8);
            series.grid.forEach((t, k) => {
                const s = r.seen[k]; if (!s || t < vLo || t > vHi) return;
                g.fillStyle = s === 'seen' ? r.colour : _alpha(r.colour, 0.25);
                g.fillRect(px(t), y, w, rowH - 2);
            });
            g.fillStyle = '#f87171';
            for (const b of r.breaks) if (b.tStart >= vLo && b.tStart <= vHi) g.fillRect(px(b.tStart) - 1, y - 1, 2, rowH);
            g.fillStyle = '#fb923c';      // impossible single steps
            for (const j of r.jumps) if (j.t0 >= vLo && j.t0 <= vHi) g.fillRect(px(j.t0) - 1.5, y - 1, 3, rowH);
            // labels of this team that contradict each other: a band joining the two
            g.fillStyle = 'rgba(239,68,68,0.55)';
            for (const c of seriousConflicts) if (String(c.team) === r.team) {
                const lo = Math.max(c.a.t, vLo), hi = Math.min(c.b.t, vHi);
                if (hi >= lo) g.fillRect(px(lo) - 2, y + rowH - 4, Math.max(px(hi) - px(lo), 0) + 4, 3);
            }
            g.fillStyle = '#f8fafc';      // where the curator labelled this team
            for (const m of r.labels) if (m.t >= vLo && m.t <= vHi) {
                const x = px(m.t);
                g.beginPath(); g.moveTo(x - 3, y); g.lineTo(x + 3, y); g.lineTo(x, y + 4); g.fill();
            }
        });
        if (sel) {
            const x0 = px(Math.min(sel.t0, sel.t1)), x1 = px(Math.max(sel.t0, sel.t1));
            g.fillStyle = 'rgba(147,197,253,0.18)'; g.fillRect(x0, 0, x1 - x0, strip.height);
        }
        const x = px(tNow); g.fillStyle = '#fbbf24'; g.fillRect(x - 0.75, 0, 1.5, strip.height);
    };
    const stripTime = (e) => {
        const a = chart.chartArea, r = strip.getBoundingClientRect();
        return vLo + ((e.clientX - r.left) - a.left) / (a.right - a.left) * (vHi - vLo);
    };
    // A click near a label marker lands EXACTLY on that label's frame, so it can be
    // picked for re-review; anywhere else moves to the clicked time.
    strip.onclick = (e) => {
        if (suppressClick) { suppressClick = false; return; }
        const t = stripTime(e), a = chart.chartArea;
        const tol = 4 * (vHi - vLo) / Math.max(a.right - a.left, 1);
        const near = (doc.curatorLabels || []).filter(m => Math.abs(m.t - t) <= tol)
            .sort((p, q) => Math.abs(p.t - t) - Math.abs(q.t - t))[0];
        setT(near ? near.t : t);
    };

    // HORIZONTAL ZOOM, shared by the chart and the strip. The slider keeps the whole
    // match; the plots show [vLo, vHi], following the slider when it leaves the view.
    const ZOOM_MIN_S = 2;        // fine enough to pick single frames by eye
    let vLo = series.tMin, vHi = series.tMax;
    let _drawLabelled = () => {};   // the labelled-frames list follows the view; set below
    const syncScrub = () => {
        el.querySelector('#riScrub').value =
            String(Math.round((tNow - vLo) / Math.max(vHi - vLo, 1e-6) * 1000));
    };
    const applyView = () => {
        chart.options.scales.x.min = vLo; chart.options.scales.x.max = vHi;
        syncScrub();
        const whole = vLo <= series.tMin + 1e-6 && vHi >= series.tMax - 1e-6;
        el.querySelector('#riZoomLbl').textContent = whole ? 'whole match'
            : `${vLo.toFixed(0)}–${vHi.toFixed(0)} s (${(vHi - vLo).toFixed(0)} s shown)`;
        _drawLabelled();
    };
    const setView = (lo, hi) => {
        const full = series.tMax - series.tMin, w = Math.min(Math.max(hi - lo, ZOOM_MIN_S), full);
        lo = Math.max(series.tMin, Math.min(lo, series.tMax - w));
        vLo = lo; vHi = lo + w; applyView(); chart.update('none'); drawStrip();
    };
    // zoom by k (<1 in, >1 out) keeping time tc at the same place on screen
    const zoomAround = (tc, k) => {
        const w = (vHi - vLo) * k, f = (tc - vLo) / Math.max(vHi - vLo, 1e-6);
        setView(tc - f * w, tc - f * w + w);
    };
    el.querySelector('#riZoomIn').onclick = () => zoomAround(tNow, 0.5);
    el.querySelector('#riZoomOut').onclick = () => zoomAround(tNow, 2);
    el.querySelector('#riZoomAll').onclick = () => setView(series.tMin, series.tMax);
    const wheel = (timeAt) => (e) => {
        e.preventDefault();
        zoomAround(timeAt(e), e.deltaY < 0 ? 0.8 : 1.25);
    };
    el.querySelector('#riChart').addEventListener('wheel',
        wheel(e => chart.scales.x.getValueForPixel(e.offsetX)), { passive: false });
    strip.addEventListener('wheel', wheel(stripTime), { passive: false });

    // POINTER GESTURES on the chart and the strip, mouse and touch alike:
    //   double-press and drag  -> zoom to the dragged span
    //   drag sideways          -> pan the zoomed window through the match
    //   tap / click            -> move to that moment (the click handlers above)
    // touch-action pan-y leaves vertical page scrolling to the browser.
    const DOUBLE_MS = 350, DOUBLE_PX = 24, DRAG_PX = 6;
    const redrawSel = () => { chart.update('none'); drawStrip(); };
    const gestures = (target, timeAt) => {
        let down = null, lastTap = { at: -1e9, x: 0 };
        target.style.touchAction = 'pan-y';
        target.addEventListener('pointerdown', (e) => {
            if (e.button !== 0 || down) return;
            const dbl = performance.now() - lastTap.at < DOUBLE_MS && Math.abs(e.clientX - lastTap.x) < DOUBLE_PX;
            down = { id: e.pointerId, x: e.clientX, lo: vLo, hi: vHi, mode: dbl ? 'select' : 'pending' };
            try { target.setPointerCapture(e.pointerId); } catch { /* not capturable */ }
            if (dbl) { stop(); const t = timeAt(e); sel = { t0: t, t1: t }; redrawSel(); }
        });
        target.addEventListener('pointermove', (e) => {
            if (!down || e.pointerId !== down.id) return;
            const dx = e.clientX - down.x;
            if (down.mode === 'select') { sel.t1 = timeAt(e); redrawSel(); return; }
            if (down.mode === 'pending' && Math.abs(dx) > DRAG_PX) { down.mode = 'pan'; stop(); }
            if (down.mode === 'pan') {
                const a = chart.chartArea;
                const dt = -dx * (down.hi - down.lo) / Math.max(a.right - a.left, 1);
                setView(down.lo + dt, down.hi + dt);
            }
        });
        const end = (e) => {
            if (!down || e.pointerId !== down.id) return;
            if (down.mode === 'select') {
                const t0 = Math.min(sel.t0, sel.t1), t1 = Math.max(sel.t0, sel.t1);
                sel = null;
                if (t1 - t0 > 0.2) setView(t0, t1); else redrawSel();
                suppressClick = true;
            } else if (down.mode === 'pan') {
                suppressClick = true;
            } else {
                lastTap = { at: performance.now(), x: e.clientX };
            }
            down = null;
        };
        target.addEventListener('pointerup', end);
        target.addEventListener('pointercancel', (e) => {
            if (down && e.pointerId === down.id && down.mode === 'select') { sel = null; redrawSel(); }
            down = null;
        });
    };
    const chartCanvas = el.querySelector('#riChart');
    gestures(chartCanvas, (e) => chart.scales.x.getValueForPixel(e.clientX - chartCanvas.getBoundingClientRect().left));
    gestures(strip, stripTime);

    // Only the moment in question: the INSPECT_FIELD_S leading up to the slider time,
    // ending at the robots' dots. The whole match is spaghetti when the question is
    // "what happened HERE", and where each robot came FROM is what shows a jump.
    const paintField = () => {
        if (!_trackSizeCanvas(img, fieldCv)) return;
        renderFieldRoutes(fieldCv, doc, { teams: shown, tNow, trailOnly: true, dots: true,
                                          tMin: tNow - INSPECT_FIELD_S, tMax: tNow });
    };
    function setT(t) {
        tNow = Math.max(series.tMin, Math.min(series.tMax, t));
        el.querySelector('#riClock').textContent = `${tNow.toFixed(2)} s`;
        if (tNow < vLo || tNow > vHi) {                 // follow the slider out of a zoom
            const w = vHi - vLo; vLo = Math.max(series.tMin, Math.min(tNow - w / 2, series.tMax - w)); vHi = vLo + w;
            applyView();
        }
        syncScrub();
        chart.update('none'); drawStrip(); paintField();
    }
    el.querySelector('#riBack').onclick = () => setT(tNow - 1);
    el.querySelector('#riFwd').onclick = () => setT(tNow + 1);
    el.querySelector('#riFBack').onclick = () => setT(tNow - INSPECT_FRAME_S);
    el.querySelector('#riFFwd').onclick = () => setT(tNow + INSPECT_FRAME_S);

    // The slider and play, as in the match view: scrubbing is how a person watches a
    // route unfold, and the chart click is for jumping, not for following.
    let playing = false, raf = 0;
    const playBtn = el.querySelector('#riPlay');
    const stop = () => { playing = false; cancelAnimationFrame(raf); playBtn.textContent = '▶'; };
    // The slider spans the ZOOMED range, not the whole match: zooming in is how to get
    // finer control of it. "Whole match" restores the full range.
    el.querySelector('#riScrub').oninput = (e) => { stop(); setT(vLo + (e.target.value / 1000) * (vHi - vLo)); };
    const step = (last) => {
        if (!playing) return;
        const now = performance.now();
        setT(tNow + (now - last) / 1000);
        if (tNow >= series.tMax) { stop(); return; }
        raf = requestAnimationFrame(() => step(now));
    };
    playBtn.onclick = () => {
        if (playing) { stop(); return; }
        playing = true; playBtn.textContent = '❚❚';
        if (tNow >= series.tMax) setT(series.tMin);
        raf = requestAnimationFrame(() => step(performance.now()));
    };

    el.querySelector('#riTeams').innerHTML = series.robots.map(r =>
        `<button data-team="${r.team}" style="padding:4px 10px;font-size:12px;border-radius:999px;cursor:pointer;border:1px solid ${r.colour};background:transparent;color:${r.colour};">${r.team}</button>`).join('');
    const syncTeams = () => {
        el.querySelectorAll('#riTeams button').forEach(b => { b.style.opacity = shown.has(b.dataset.team) ? '1' : '0.32'; });
        series.robots.forEach((r, i) => { chart.data.datasets[i].hidden = !shown.has(r.team); });
        chart.update('none'); drawStrip(); paintField();
    };
    el.querySelectorAll('#riTeams button').forEach(b => b.onclick = () => {
        const t = b.dataset.team;
        if (shown.has(t)) shown.delete(t); else shown.add(t);
        syncTeams();       // none shown is allowed: an empty field and the average line
    });

    const sus = inspectSuspects(series).slice(0, 15);
    el.querySelector('#riSuspects').innerHTML = sus.length
        ? sus.map((s, i) => `<a href="#" data-i="${i}" style="color:#cbd5e1;text-decoration:none;padding:3px 6px;border-radius:4px;background:#111827;">
            <b style="color:${series.robots.find(r => r.team === s.team)?.colour || '#e2e8f0'};">${galleryEsc(s.team)}</b>
            ${s.jump
              ? `jumps ${s.jump.d.toFixed(1)} m in ${(s.t1 - s.t0).toFixed(2)} s at ${s.t0.toFixed(2)} s (a robot covers at most ~${inspectBudget(s.t1 - s.t0).toFixed(1)} m in that time)`
              : s.peak != null
              ? `${s.peak.toFixed(1)} m/s at ${s.tPeak.toFixed(1)} s (${(s.t1 - s.t0 + INSPECT_DT).toFixed(1)} s above ${INSPECT_FAST})${s.interp ? ' — across a gap' : ''}`
              : `route break (${galleryEsc(s.reason)}) ${s.t0.toFixed(1)}–${s.t1.toFixed(1)} s`}</a>`).join('')
        : '<span style="color:#64748b;">Nothing implausible: no robot exceeds ' + INSPECT_FAST + ' m/s and the routes have no breaks.</span>';
    el.querySelectorAll('#riSuspects a').forEach(a => a.onclick = (e) => {
        e.preventDefault(); setT(sus[+a.dataset.i].tPeak);
    });

    // FOLLOW-UP CURATION lives here, where the evidence for a flag is on screen. Measured
    // on 2026necmp1, no automatic signal located the errors left after curation well, so
    // the detector is a person: find where a route looks wrong, flag it, and ask the home
    // machine for a small bundle of those moments. Flags stay in this browser until sent.
    // The robot a flag is about: the teams on screen if the chips were narrowed to them,
    // otherwise whichever robots are moving implausibly fast within 1 s of the moment.
    const focusTeams = () => {
        if (shown.size && shown.size < all.length) return [...shown];
        const k0 = series.grid.findIndex(t => t >= tNow - 1), k1 = series.grid.findIndex(t => t > tNow + 1);
        const hi = k1 < 0 ? series.grid.length : k1;
        return series.robots.filter(r => r.speed.slice(Math.max(k0, 0), hi)
            .some(v => v != null && v >= INSPECT_FAST)).map(r => r.team);
    };
    const follow = (key && relayUrl())
        ? mountFollowupFlags(el.querySelector('#riFollow'), key, () => tNow, setT, focusTeams) : null;

    // LABELLED FRAMES IN VIEW. Zoom to a section (double-press and drag), and every frame
    // the curator has labelled inside it is listed here -- what was said where -- with one
    // button to re-curate them all. Re-reviewing a frame replaces every older label on it,
    // so a contradiction is cleared without having to hit the exact frame that holds it.
    const labelledInView = () => {
        const by = new Map();
        for (const m of doc.curatorLabels || []) {
            if (m.t < vLo || m.t > vHi || m.f == null) continue;
            const e = by.get(m.f) || { f: m.f, t: m.t, items: [] };
            e.items.push(m); by.set(m.f, e);
        }
        return [...by.values()].sort((a, b) => a.t - b.t);
    };
    const drawLabelled = () => {
        const box = el.querySelector('#riLabelled'); if (!box) return;
        const list = labelledInView();
        const whole = vLo <= series.tMin + 1e-6 && vHi >= series.tMax - 1e-6;
        box.innerHTML = !list.length
            ? '<span style="color:#64748b;">No curator labels in this view.</span>'
            : `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:4px;">
                 <span style="color:#94a3b8;">${list.length} labelled frame(s) ${whole ? 'in the match' : `between ${vLo.toFixed(1)} and ${vHi.toFixed(1)} s`}</span>
                 ${follow ? `<button id="riRecurate" style="${btn}color:#fbbf24;" title="Add every frame listed here for review. Your answers on them replace all older labels on those frames.">Re-curate these ${list.length}</button>` : ''}
               </div>`
              + list.map((e, i) => {
                    const rounds = [...new Set(e.items.map(m => m.round).filter(r => r != null))];
                    const what = e.items.map(m => m.team ? galleryEsc(m.team) : `<i>${galleryEsc(m.flag || '?')}</i>`).join(', ');
                    const bad = conflictFrames.has(e.f), stale = staleFrames.has(e.f);
                    const tag = bad ? ' <b style="color:#f87171;">⚠ conflicts with another label</b>'
                              : stale ? ' <span style="color:#fbbf24;">older than the frames either side</span>' : '';
                    return `<a href="#" data-i="${i}" class="riLab" title="${bad ? 'Part of a label conflict -- see Where to look' : stale ? 'Labelled in an earlier round than the labelled frames before and after it: not re-reviewed since' : ''}"
                              style="display:block;color:#cbd5e1;text-decoration:none;padding:2px 6px;border-radius:4px;background:#111827;margin-top:2px;
                                     border-left:3px solid ${bad ? '#ef4444' : stale ? '#f59e0b' : 'transparent'};">
                              ${e.t.toFixed(2)} s · f${e.f}${rounds.length ? ` · round ${rounds.join('/')}` : ''} — ${what}${tag}</a>`;
                }).join('');
        box.querySelectorAll('.riLab').forEach(a => a.onclick = (ev) => { ev.preventDefault(); setT(list[+a.dataset.i].t); });
        const b = box.querySelector('#riRecurate');
        if (b) b.onclick = () => follow.addFrames(list.map(e => ({ t: e.t, f: e.f, teams: [] })));
    };
    _drawLabelled = drawLabelled;
    drawLabelled();

    // CONFLICTS FIRST in "Where to look": a pair of labels that cannot both be right is a
    // known error, where a fast stretch is only a suspected one. Each names both frames
    // and their rounds, and re-curating both settles which label was wrong.
    const confEl = el.querySelector('#riConflicts');
    const conflictText = (c) => {
        const at = (m) => `f${m.f} (${m.t.toFixed(2)} s${m.round != null ? `, round ${m.round}` : ''})`;
        return c.kind === 'impossible'
            ? `<b>${galleryEsc(c.team)}</b> labelled at ${at(c.a)} and ${at(c.b)} — no robot can get between those places in that time; one label is wrong`
            : c.kind === 'same-moment'
            ? `<b>${galleryEsc(c.team)}</b> labelled on two boxes at once, ${c.a.f === c.b.f ? `in f${c.a.f}` : `${at(c.a)} and ${at(c.b)}`} — one is wrong, or one robot was boxed twice`
            : `one tracker track labelled <b>${galleryEsc(c.a.reading)}</b> at ${at(c.a)} and <b>${galleryEsc(c.b.reading)}</b> at ${at(c.b)}`;
    };
    const informational = allConflicts.filter(c => c.kind === 'disagree');
    confEl.innerHTML = seriousConflicts.map((c, i) => `
        <div style="display:flex;gap:6px;align-items:center;padding:3px 6px;border-radius:4px;background:#2a1215;border-left:3px solid #ef4444;">
          <a href="#" data-i="${i}" class="riConfGo" style="color:#fecaca;text-decoration:none;flex:1;">⚠ ${conflictText(c)}</a>
          ${follow ? `<button data-i="${i}" class="riConfRe" style="${btn}color:#fbbf24;white-space:nowrap;" title="Add both frames for review; your answers replace all older labels on them">Re-curate both</button>` : ''}
        </div>`).join('')
        + (informational.length ? `<details style="color:#94a3b8;"><summary style="cursor:pointer;">${informational.length} place(s) where one tracker track carries two different answers (usually a real tracker swap, which the solver cuts)</summary>
            ${informational.map((c, i) => `<a href="#" data-j="${i}" class="riConfInfo" style="display:block;color:#94a3b8;text-decoration:none;padding:2px 6px;">${conflictText(c)}</a>`).join('')}</details>` : '');
    confEl.querySelectorAll('.riConfGo').forEach(a => a.onclick = (ev) => {
        ev.preventDefault(); const c = seriousConflicts[+a.dataset.i];
        setView(Math.min(c.a.t, c.b.t) - 2, Math.max(c.a.t, c.b.t) + 2); setT(c.a.t);
    });
    confEl.querySelectorAll('.riConfInfo').forEach(a => a.onclick = (ev) => {
        ev.preventDefault(); setT(informational[+a.dataset.j].a.t);
    });
    confEl.querySelectorAll('.riConfRe').forEach(b => b.onclick = () => {
        const c = seriousConflicts[+b.dataset.i];
        follow.addFrames([{ t: c.a.t, f: c.a.f, teams: [String(c.team)] },
                          { t: c.b.t, f: c.b.f, teams: [String(c.team)] }]);
    });

    const onResize = () => { drawStrip(); paintField(); };
    const onKey = (e) => {
        if (document.getElementById('routeWatch')) return;    // the watch view is on top
        if (e.key === 'Escape') closeRouteInspector();
        else if (e.key === 'ArrowLeft') setT(tNow - (e.shiftKey ? INSPECT_FRAME_S : INSPECT_DT));
        else if (e.key === 'ArrowRight') setT(tNow + (e.shiftKey ? INSPECT_FRAME_S : INSPECT_DT));
    };
    window.addEventListener('resize', onResize);
    document.addEventListener('keydown', onKey);
    _inspect = { el, chart, onResize, onKey, stop };
    navLayerOpen('routeInspector', closeRouteInspector, () => !!_inspect);
    // previous / next tracked match of this event; the plots below pan, so only the header swipes
    let inspNav = null;
    setStepNav(el.querySelector('#riNav'), null, null);
    attachStepSwipe(el.firstElementChild, () => inspNav);
    if (key) routeNeighbors(key).then((nb) => {
        if (!_inspect || _inspect.el !== el) return;                 // closed or replaced meanwhile
        const mk = (k) => k && { label: shortKey(k), title: k, go: () => stepTo(async () => {
            const d = await loadMatchTracks(k);
            if (d && _inspect && _inspect.el === el) window.openRouteInspector(d, k, {});
        }) };
        inspNav = { prev: mk(nb.prev), next: mk(nb.next) };
        setStepNav(el.querySelector('#riNav'), inspNav.prev, inspNav.next);
    }).catch(() => {});
    if (img.complete && img.naturalWidth) setT(tNow);
    else img.addEventListener('load', () => setT(tNow), { once: true });
    requestAnimationFrame(() => setT(tNow));
}
window.openRouteInspector = openRouteInspector;
