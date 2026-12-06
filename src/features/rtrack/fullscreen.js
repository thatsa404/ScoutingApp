// Full-screen route view (window.openRoutesFull / window.closeRoutesFull), opened from
// the match modal's route plot and the team Routes tab. _fsRoutes holds its resize
// handler while open; no other module reads it.
//
// A route plot inside the match modal is ~600 px wide on a laptop and less on a phone,
// which is fine for "did they cross the field" and useless for anything finer -- two
// robots working the same corner are a few pixels apart there. This opens the same
// render at window size, reusing renderFieldRoutes rather than growing a second one,
// so every fix (visibility shading, camera orientation, auto clipping) applies to both.

import { navLayerClosed, navLayerOpen, setStepNav, attachStepSwipe, shortKey, stepTo } from '../../core/nav.js';
import { autoSpanOf } from '../../analytics/tracks/auto-routines.js';
import { applyFieldOrientation, _trackFlip, _trackNorm, trackColourFor } from '../../analytics/tracks/geometry.js';
import { routeVideo, openRouteWatch } from './watch.js';
import { loadMatchTracks, routeNeighbors } from './tracks-data.js';
import { _trackSizeCanvas, renderFieldRoutes } from './field-render.js';

let _fsRoutes = null;

export function _closeRoutesFullDom() {
    const el = document.getElementById('routesFull');
    if (el) el.remove();
    window.removeEventListener('resize', _fsRoutes || (() => {}));
    _fsRoutes = null;
    document.body.style.overflow = '';
}

export function closeRoutesFull() {
    _closeRoutesFullDom();
    navLayerClosed('routesFull');
}

window.closeRoutesFull = closeRoutesFull;

export function openRoutesFull(doc, opts = {}) {
    if (!doc) return;
    _closeRoutesFullDom();      // replacing an open one keeps its history entry
    const title = doc.match?.key || doc.key || 'routes';

    // STATE IS SEEDED FROM THE CALLER, then owned here. Full screen is not a bigger
    // copy of the small picture -- it is where the picture is actually read -- so it
    // needs the same controls. They are rebuilt rather than borrowed from the match
    // modal because the team Routes tab has no controls to borrow, and one path
    // serving both entry points is worth the few lines it repeats.
    const all = (doc.robots || []).map(r => String(r.team));
    let shown = new Set(opts.teams ? [...opts.teams].map(String) : all);
    let autoOnly = opts.tMax != null;
    let arrows = opts.arrows !== false;
    let tMin = Infinity, tMax = -Infinity;
    for (const r of doc.robots || []) for (const sm of r.samples || []) {
        if (sm.t < tMin) tMin = sm.t;
        if (sm.t > tMax) tMax = sm.t;
    }
    if (!isFinite(tMin)) { tMin = 0; tMax = 1; }
    let tNow = (opts.tNow != null) ? opts.tNow : tMax;
    let playing = false, raf = 0;
    const span = autoSpanOf(doc), autoEnd = span.t1;
    const BASE = import.meta.env.BASE_URL;

    const el = document.createElement('div');
    el.id = 'routesFull';
    el.style.cssText = 'position:fixed; inset:0; z-index:9000; background:#0b1220;'
        + 'display:flex; flex-direction:column; padding:10px; gap:8px;';
    el.innerHTML = [
        '<div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">',
        '  <b style="font-size:15px;">' + title + '</b>',
        '  <span id="rfNav" class="step-nav"></span>',
        '  <span id="rfNote" style="color:#64748b; font-size:12px;"></span>',
        '  <span style="flex:1;"></span>',
        (routeVideo(doc) ? '  <button id="rfWatch" title="The match video with these routes beside it. Or click any point on a route."'
            + ' style="padding:5px 11px; font-size:12px; border-radius:6px; cursor:pointer; border:1px solid #334155;'
            + ' background:transparent; color:#94a3b8;">&#9654; Watch</button>' : ''),
        '  <button id="rfArrows" style="padding:5px 11px; font-size:12px; border-radius:6px; cursor:pointer;"></button>',
        '  <button id="rfAuto" style="padding:5px 11px; font-size:12px; border-radius:6px; cursor:pointer;"></button>',
        '  <button onclick="closeRoutesFull()" style="padding:6px 14px; border-radius:8px;',
        '          border:1px solid #334155; background:#1e293b; color:#e2e8f0; cursor:pointer;">Close</button>',
        '</div>',
        '<div id="rfTeams" style="display:flex; gap:6px; flex-wrap:wrap;"></div>',
        '<div style="position:relative; flex:1; min-height:0; display:flex;',
        '            align-items:center; justify-content:center;">',
        '  <div id="rfInner" style="position:relative; max-width:100%; max-height:100%;">',
        '    <img id="rfImg" src="' + BASE + doc.field.imageRef + '" alt="field"',
        '         style="display:block; max-width:100%; max-height:100%; width:auto; height:auto;">',
        '    <canvas id="rfCv" style="position:absolute; inset:0; width:100%; height:100%;"></canvas>',
        '  </div>',
        '</div>',
        '<div style="display:flex; gap:10px; align-items:center;">',
        '  <button id="rfPlay" style="padding:5px 12px; font-size:13px; border-radius:6px; cursor:pointer;',
        '          border:1px solid #334155; background:transparent; color:#94a3b8;">&#9654;</button>',
        '  <input type="range" id="rfScrub" min="0" max="1000" value="1000" style="flex:1;">',
        '  <span id="rfClock" style="font-variant-numeric:tabular-nums; font-size:12px;',
        '        color:#94a3b8; min-width:70px; text-align:right;">full</span>',
        '</div>',
    ].join('\n');
    document.body.appendChild(el);
    document.body.style.overflow = 'hidden';

    const img = el.querySelector('#rfImg'), cv = el.querySelector('#rfCv');
    applyFieldOrientation(el.querySelector('#rfInner'), doc);
    const vf = doc.field?.visibleFrac;
    el.querySelector('#rfNote').textContent =
        (typeof vf === 'number') ? (Math.round(100 * vf) + '% of the field visible') : '';

    const paint = () => {
        if (!_trackSizeCanvas(img, cv)) return;
        renderFieldRoutes(cv, doc, {
            teams: shown, tNow, trailOnly: tNow < tMax, dots: tNow < tMax,
            tMin: autoOnly ? span.t0 : null, tMax: autoOnly ? autoEnd : null, arrows,
        });
    };
    const style = (b, on) => {
        b.style.border = '1px solid ' + (on ? '#3b82f6' : '#334155');
        b.style.background = on ? '#1e3a5f' : 'transparent';
        b.style.color = on ? '#60a5fa' : '#94a3b8';
    };
    const setT = (t) => {
        tNow = Math.max(tMin, Math.min(tMax, t));
        el.querySelector('#rfScrub').value =
            String(Math.round((tNow - tMin) / Math.max(tMax - tMin, 1e-6) * 1000));
        el.querySelector('#rfClock').textContent =
            (tNow >= tMax) ? 'full' : (tNow.toFixed(1) + 's');
        paint();
    };

    el.querySelector('#rfTeams').innerHTML = (doc.robots || []).map((r, k) => {
        const t = String(r.team), c = trackColourFor(r, k);
        return '<button data-team="' + t + '" style="padding:4px 10px; font-size:12px;'
             + ' border-radius:999px; cursor:pointer; border:1px solid ' + c
             + '; background:transparent; color:' + c + ';">' + t + '</button>';
    }).join('');
    const syncTeams = () => el.querySelectorAll('#rfTeams button').forEach(
        o => { o.style.opacity = shown.has(o.dataset.team) ? '1' : '0.32'; });
    el.querySelectorAll('#rfTeams button').forEach(b => {
        b.onclick = () => {
            const t = b.dataset.team;
            if (shown.has(t)) shown.delete(t); else shown.add(t);
            // Hiding every team shows an empty field: that is a legitimate view (to
            // then add robots back one at a time), not a mistake to undo.
            syncTeams(); paint();
        };
    });
    syncTeams();

    const arrowsBtn = el.querySelector('#rfArrows');
    const autoBtn = el.querySelector('#rfAuto');
    const syncBtns = () => {
        arrowsBtn.textContent = 'Direction ' + (arrows ? 'on' : 'off');
        autoBtn.textContent = autoOnly ? ('Auto only (' + span.t0.toFixed(1) + '–' + autoEnd.toFixed(1) + ' s)') : 'Whole match';
        style(arrowsBtn, arrows); style(autoBtn, autoOnly);
    };
    syncBtns();
    arrowsBtn.onclick = () => { arrows = !arrows; syncBtns(); paint(); };
    autoBtn.onclick = () => {
        autoOnly = !autoOnly; syncBtns();
        if (autoOnly && tNow > autoEnd) setT(autoEnd); else paint();
    };

    el.querySelector('#rfScrub').oninput = (e) =>
        setT(tMin + (e.target.value / 1000) * (tMax - tMin));
    const playBtn = el.querySelector('#rfPlay');
    const step = (last) => {
        if (!playing) return;
        const now = performance.now();
        setT(tNow + (now - last) / 1000);
        if (tNow >= tMax) { playing = false; playBtn.innerHTML = '&#9654;'; return; }
        raf = requestAnimationFrame(() => step(now));
    };
    playBtn.onclick = () => {
        playing = !playing;
        playBtn.innerHTML = playing ? '&#10073;&#10073;' : '&#9654;';
        if (playing) {
            if (tNow >= tMax) setT(tMin);
            raf = requestAnimationFrame(() => step(performance.now()));
        } else cancelAnimationFrame(raf);
    };

    // CLICK A ROUTE TO WATCH IT. The nearest drawn point within reach opens the video at
    // that moment -- how a strategist goes from "why is the scorer over there?" to the
    // footage. Only points currently drawn count, so a hidden team cannot be hit.
    if (routeVideo(doc)) {
        const inner = el.querySelector('#rfInner');
        el.querySelector('#rfWatch').onclick = () => openRouteWatch(doc, {
            t: tNow < tMax ? tNow : null, teams: shown });
        const hitAt = (e) => {
            const r = cv.getBoundingClientRect();
            let X = (e.clientX - r.left) / r.width, Y = (e.clientY - r.top) / r.height;
            if (_trackFlip(doc)) { X = 1 - X; Y = 1 - Y; }
            const N = _trackNorm(doc);
            const lo = autoOnly ? span.t0 : -Infinity, hi = Math.min(autoOnly ? autoEnd : Infinity, tNow);
            const reach = 18 / r.width;
            let best = null, bd = reach * reach;
            for (const rb of doc.robots || []) {
                if (!shown.has(String(rb.team))) continue;
                for (const s of rb.samples || []) {
                    if (s.t < lo || s.t > hi) continue;
                    const [nx, ny] = N(s.x, s.y);
                    const d = (nx - X) ** 2 + ((ny - Y) * r.height / r.width) ** 2;
                    if (d < bd) { bd = d; best = { t: s.t, team: String(rb.team) }; }
                }
            }
            return best;
        };
        inner.addEventListener('click', (e) => {
            const h = hitAt(e);
            if (h) openRouteWatch(doc, { t: h.t, teams: shown });
        });
        inner.addEventListener('mousemove', (e) => {
            const h = hitAt(e);
            inner.style.cursor = h ? 'pointer' : '';
            inner.title = h ? `${h.team} at ${h.t.toFixed(1)} s — click to watch` : '';
        });
    }

    if (img.complete && img.naturalWidth) setT(tNow);
    else img.addEventListener('load', () => setT(tNow), { once: true });
    _fsRoutes = paint;
    window.addEventListener('resize', paint);
    // previous / next match: every tracked match of the event, or opts.navKeys when it was
    // opened from one team's list (then that team stays selected and only its matches count)
    {
        const here = doc.match?.key || doc.key;
        let fsNav = null;
        setStepNav(el.querySelector('#rfNav'), null, null);
        attachStepSwipe(el.firstElementChild, () => fsNav);
        if (here) routeNeighbors(here, opts.navKeys || null).then((nb) => {
            if (document.getElementById('routesFull') !== el) return;
            const mk = (k) => k && { label: shortKey(k), title: k, go: () => stepTo(async () => {
                const d = await loadMatchTracks(k);
                if (!d || document.getElementById('routesFull') !== el) return;
                window.openRoutesFull(d, { teams: opts.navKeys ? shown : undefined, tMax: autoOnly ? 1 : null,
                                           arrows, navKeys: opts.navKeys });
            }) };
            fsNav = { prev: mk(nb.prev), next: mk(nb.next) };
            setStepNav(el.querySelector('#rfNav'), fsNav.prev, fsNav.next);
        }).catch(() => {});
    }
    const onKey = (e) => {
        // The watch view opens ON TOP of this one; Escape there closes only that.
        if (e.key === 'Escape' && !document.getElementById('routeWatch')) {
            closeRoutesFull();
            document.removeEventListener('keydown', onKey);
        }
    };
    document.addEventListener('keydown', onKey);
    navLayerOpen('routesFull', closeRoutesFull, () => !!document.getElementById('routesFull'));
}
window.openRoutesFull = openRoutesFull;
