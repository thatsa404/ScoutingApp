// Route watch: a match's YouTube video side by side with its routes, which follow the
// playback (window.openRouteWatch / window.closeRouteWatch). Also routeVideo, the video
// lookup the other route views use (window.routeVideo). _watchTeardown is module-private.
//
// The video plays on the left; the routes on the right follow it, drawn over the
// camera's own calibration frame so the picture beside the video is the same view. Click
// anywhere on a route and the video jumps to that moment.
//
// BESIDE, NEVER ON TOP. YouTube's embed rules forbid drawing anything in front of the
// player ("You must not display overlays, frames, or other visual elements in front of
// any part of a YouTube embedded player" -- Required Minimum Functionality), so the
// routes get their own pane. The player is driven only through the documented API.
//
// Time comes from player.getCurrentTime(), which the player refreshes a few times a
// second; between refreshes it is extrapolated at the playback rate. Close enough to
// follow a robot, and "Routes off" drops the routes when buffering makes them disagree.

import { _camPoints, _trackFlip, _trackNorm, trackColourFor } from '../../analytics/tracks/geometry.js';
import { navLayerClosed, navLayerOpen } from '../../core/nav.js';
import { _trackSizeCanvas, renderFieldRoutes } from './field-render.js';
import { _YT_ID_RE, loadYTApi } from '../schedule/video.js';

export const WATCH_LEAD_S = 2;          // a clicked moment opens this much earlier: the lead-up

export const WATCH_HIT_PX = 22;         // how close a click must land to a route point

export const WATCH_TRAILS = [5, 15, null];   // seconds of route behind the dots; null = all so far

// {id, start} for the YouTube video a route came from, or null. Exports from before
// rtrack.vsource put the LOCAL CLIP NAME in videoId -- '2026gal_qm8' is itself eleven
// characters and passes the id pattern -- so an id that starts with the event key is a
// clip name, not a video, and must not be handed to a player.
export function routeVideo(doc) {
    const s = doc?.source || {};
    const ev = doc?.match?.eventKey || doc?.eventKey || '';
    if (!s.videoId || !_YT_ID_RE.test(s.videoId) || (ev && s.videoId.startsWith(ev))) return null;
    if (typeof s.matchStartVideoSec !== 'number') return null;
    return { id: s.videoId, start: s.matchStartVideoSec };
}

window.routeVideo = routeVideo;

export function hasCameraView(doc) {
    return !!doc?.cameraView && (doc.robots || []).some(r => Array.isArray(r.uv) && r.uv.length);
}

export function renderCameraRoutes(canvas, doc, opts = {}) {
    const ctx = canvas.getContext('2d');
    const W = canvas.width, H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    const hits = [];
    const cvw = doc.cameraView;
    if (!W || !H || !cvw) return hits;
    const [VW, VH] = cvw.videoSize || [1920, 1080];
    const sx = W / VW, sy = H / VH;
    const tNow = opts.tNow ?? null, trail = opts.trailS ?? null;
    const lo = (tNow !== null && trail !== null) ? tNow - trail : -Infinity;
    const hi = tNow !== null ? tNow : Infinity;
    const labels = [];
    doc.robots.forEach((r, i) => {
        if (opts.teams && !opts.teams.has(String(r.team))) return;
        const col = trackColourFor(r, i);
        const gaps = r.gaps || [];
        const pts = _camPoints(r).filter(s => s.t >= lo && s.t <= hi);
        if (!pts.length) return;
        ctx.strokeStyle = col; ctx.lineWidth = 2.5; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
        ctx.beginPath();
        for (let k = 0; k < pts.length; k++) {
            const p = pts[k], X = p.u * sx, Y = p.v * sy;
            const q = pts[k - 1];
            const brk = !q || p.t - q.t > 0.45 || gaps.some(g => g.tStart <= q.t && p.t <= g.tEnd);
            if (brk) ctx.moveTo(X, Y); else ctx.lineTo(X, Y);
            hits.push({ X, Y, t: p.t, team: String(r.team) });
        }
        ctx.globalAlpha = 0.9; ctx.stroke(); ctx.globalAlpha = 1;
        // The dot is where the robot IS, so only when the route has a point near now; a
        // robot out of view keeps its trail but loses its dot rather than freezing.
        const cur = pts[pts.length - 1];
        if (tNow !== null && tNow - cur.t <= 0.6) {
            const X = cur.u * sx, Y = cur.v * sy;
            ctx.beginPath(); ctx.arc(X, Y, 7, 0, Math.PI * 2);
            ctx.fillStyle = col; ctx.fill();
            ctx.lineWidth = 2; ctx.strokeStyle = '#0f1115'; ctx.stroke();
            labels.push({ X, Y, col, text: String(r.team) });
        }
    });
    // Labels last, over every route, on a dark pill so they read over any background.
    ctx.font = '600 12px system-ui, sans-serif';
    for (const l of labels) {
        const w = ctx.measureText(l.text).width + 10;
        const x = Math.min(W - w - 2, Math.max(2, l.X - w / 2)), y = Math.max(2, l.Y - 28);
        ctx.fillStyle = 'rgba(15,17,21,0.82)';
        ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x, y, w, 17, 5) : ctx.rect(x, y, w, 17); ctx.fill();
        ctx.fillStyle = l.col; ctx.fillText(l.text, x + 5, y + 13);
    }
    return hits;
}

let _watchTeardown = null;

export function _closeRouteWatchDom() {
    if (_watchTeardown) { try { _watchTeardown(); } catch {} _watchTeardown = null; }
    document.getElementById('routeWatch')?.remove();
    if (!document.getElementById('routesFull') && !document.getElementById('routeInspector')) {
        document.body.style.overflow = '';
    }
}

export function closeRouteWatch() {
    _closeRouteWatchDom();
    navLayerClosed('routeWatch');
}

window.closeRouteWatch = closeRouteWatch;

/**
 * The video beside its routes. opts: { t: match time to open at (null = just before
 * auto), teams: Set of teams to show }.
 */
export function openRouteWatch(doc, opts = {}) {
    const vid = routeVideo(doc);
    if (!doc || !vid) return;
    _closeRouteWatchDom();
    const BASE = import.meta.env.BASE_URL;
    const hasCam = hasCameraView(doc);
    let view = hasCam ? 'camera' : 'field';
    try { const v = localStorage.getItem('rtrackWatchView'); if (v === 'field' || (v === 'camera' && hasCam)) view = v; } catch {}
    let trailIx = 0;
    try { const k = Number(localStorage.getItem('rtrackWatchTrail')); if (k >= 0 && k < WATCH_TRAILS.length) trailIx = k; } catch {}
    let routesOn = true;
    const shown = new Set(opts.teams ? [...opts.teams].map(String) : (doc.robots || []).map(r => String(r.team)));
    let tNow = null, hits = [];

    const el = document.createElement('div');
    el.id = 'routeWatch';
    el.style.cssText = 'position:fixed; inset:0; z-index:9050; background:#0b1220; overflow:auto;'
        + 'display:flex; flex-direction:column; padding:10px; gap:8px;';
    const btn = 'padding:5px 11px; font-size:12px; border-radius:6px; cursor:pointer;';
    el.innerHTML = `
        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
          <b style="font-size:15px;">${doc.match?.key || doc.key || ''}</b>
          <span id="rwClock" style="color:#94a3b8; font-size:12px; font-variant-numeric:tabular-nums;"></span>
          <span style="flex:1;"></span>
          <button id="rwRoutes" style="${btn}"></button>
          <button id="rwView" style="${btn}" ${hasCam ? '' : 'disabled title="This route has no camera view yet"'}></button>
          <button id="rwTrail" style="${btn}"></button>
          <button id="rwClose" style="padding:6px 14px; border-radius:8px; border:1px solid #334155;
                  background:#1e293b; color:#e2e8f0; cursor:pointer;">Close</button>
        </div>
        <div id="rwTeams" style="display:flex; gap:6px; flex-wrap:wrap;"></div>
        <div id="rwPanes" style="display:flex; gap:10px; flex-wrap:wrap; align-items:flex-start;">
          <div style="flex:1 1 480px; min-width:0;">
            <div style="position:relative; width:100%; aspect-ratio:16/9; background:#000; border-radius:8px; overflow:hidden;">
              <div id="rwPlayer" style="position:absolute; inset:0;"></div>
            </div>
          </div>
          <div style="flex:1 1 480px; min-width:0;">
            <div id="rwStage" style="position:relative; width:100%; border-radius:8px; overflow:hidden; cursor:crosshair;">
              <img id="rwImg" alt="" style="display:block; width:100%; height:auto;">
              <canvas id="rwCv" style="position:absolute; inset:0; width:100%; height:100%;"></canvas>
            </div>
            <div id="rwHint" style="color:#64748b; font-size:12px; margin-top:6px;">
              Click a route to jump the video there.</div>
          </div>
        </div>`;
    document.body.appendChild(el);
    document.body.style.overflow = 'hidden';

    const img = el.querySelector('#rwImg'), cv = el.querySelector('#rwCv');
    const stage = el.querySelector('#rwStage');
    const style = (b, on) => {
        b.style.border = '1px solid ' + (on ? '#3b82f6' : '#334155');
        b.style.background = on ? '#1e3a5f' : 'transparent';
        b.style.color = on ? '#60a5fa' : '#94a3b8';
    };
    const flipped = () => view === 'field' && _trackFlip(doc);

    const paint = () => {
        if (!_trackSizeCanvas(img, cv)) return;
        if (!routesOn) { cv.getContext('2d').clearRect(0, 0, cv.width, cv.height); hits = []; return; }
        const trail = WATCH_TRAILS[trailIx];
        if (view === 'camera') {
            hits = renderCameraRoutes(cv, doc, { teams: shown, tNow, trailS: trail });
            return;
        }
        renderFieldRoutes(cv, doc, {
            teams: shown, tNow, trailOnly: tNow !== null, dots: tNow !== null,
            tMin: (tNow !== null && trail !== null) ? tNow - trail : null, arrows: false,
        });
        const N = _trackNorm(doc), W = cv.width, H = cv.height;
        const lo = (tNow !== null && trail !== null) ? tNow - trail : -Infinity;
        hits = [];
        for (const r of doc.robots || []) {
            if (!shown.has(String(r.team))) continue;
            for (const s of r.samples || []) {
                if (s.t < lo || (tNow !== null && s.t > tNow)) continue;
                const [nx, ny] = N(s.x, s.y);
                hits.push({ X: nx * W, Y: ny * H, t: s.t, team: String(r.team) });
            }
        }
    };
    const setView = (v) => {
        view = v;
        try { localStorage.setItem('rtrackWatchView', v); } catch {}
        img.src = view === 'camera' ? BASE + doc.cameraView.image : BASE + doc.field.imageRef;
        stage.style.transform = flipped() ? 'rotate(180deg)' : '';
        syncBtns();
    };
    const syncBtns = () => {
        const rb = el.querySelector('#rwRoutes'), vb = el.querySelector('#rwView'), tb = el.querySelector('#rwTrail');
        rb.textContent = 'Routes ' + (routesOn ? 'on' : 'off'); style(rb, routesOn);
        vb.textContent = view === 'camera' ? 'Camera view' : 'Field view'; style(vb, false);
        const tr = WATCH_TRAILS[trailIx];
        tb.textContent = tr === null ? 'Trail: whole match' : `Trail: ${tr} s`; style(tb, false);
    };
    el.querySelector('#rwRoutes').onclick = () => { routesOn = !routesOn; syncBtns(); paint(); };
    el.querySelector('#rwView').onclick = () => { if (hasCam) setView(view === 'camera' ? 'field' : 'camera'); };
    el.querySelector('#rwTrail').onclick = () => {
        trailIx = (trailIx + 1) % WATCH_TRAILS.length;
        try { localStorage.setItem('rtrackWatchTrail', String(trailIx)); } catch {}
        syncBtns(); paint();
    };
    el.querySelector('#rwClose').onclick = closeRouteWatch;

    el.querySelector('#rwTeams').innerHTML = (doc.robots || []).map((r, k) => {
        const t = String(r.team), c = trackColourFor(r, k);
        return `<button data-team="${t}" style="padding:4px 10px; font-size:12px; border-radius:999px;
                cursor:pointer; border:1px solid ${c}; background:transparent; color:${c};">${t}</button>`;
    }).join('');
    const syncTeams = () => el.querySelectorAll('#rwTeams button').forEach(
        o => { o.style.opacity = shown.has(o.dataset.team) ? '1' : '0.32'; });
    el.querySelectorAll('#rwTeams button').forEach(b => {
        b.onclick = () => {
            const t = b.dataset.team;
            if (shown.has(t)) shown.delete(t); else shown.add(t);
            syncTeams(); paint();
        };
    });
    syncTeams();

    // Click -> nearest drawn route point -> seek. The stage may be rotated (field view
    // with the camera on the far side), so undo that before comparing.
    const nearest = (e) => {
        const r = cv.getBoundingClientRect();
        let X = (e.clientX - r.left) * cv.width / r.width, Y = (e.clientY - r.top) * cv.height / r.height;
        if (flipped()) { X = cv.width - X; Y = cv.height - Y; }
        let best = null, bd = WATCH_HIT_PX * WATCH_HIT_PX * (cv.width / r.width) ** 2;
        for (const h of hits) {
            const d = (h.X - X) ** 2 + (h.Y - Y) ** 2;
            if (d < bd) { bd = d; best = h; }
        }
        return best;
    };
    let player = null, ready = false;
    stage.addEventListener('click', (e) => {
        const h = nearest(e);
        if (!h || !player || !ready) return;
        player.seekTo(Math.max(0, vid.start + h.t - WATCH_LEAD_S), true);
        player.playVideo();
    });
    stage.addEventListener('mousemove', (e) => {
        const h = nearest(e);
        stage.style.cursor = h ? 'pointer' : 'crosshair';
        stage.title = h ? `${h.team} at ${h.t.toFixed(1)} s — click to watch` : '';
    });

    // Sync loop. getCurrentTime() steps a few times a second; extrapolate between steps.
    let raf = 0, lastVT = null, lastAt = 0, lastPainted = null;
    const clock = el.querySelector('#rwClock');
    const tick = () => {
        raf = requestAnimationFrame(tick);
        if (!ready) return;
        let vt;
        try { vt = player.getCurrentTime(); } catch { return; }
        const now = performance.now();
        const playingNow = player.getPlayerState?.() === 1;
        if (vt !== lastVT) { lastVT = vt; lastAt = now; }
        const est = playingNow ? lastVT + Math.min(0.5, (now - lastAt) / 1000) * (player.getPlaybackRate?.() || 1) : lastVT;
        const t = est - vid.start;
        clock.textContent = t < 0 ? `${(-t).toFixed(1)} s before auto` : `match ${t.toFixed(1)} s`;
        if (lastPainted === null || Math.abs(t - lastPainted) > 0.033) { tNow = t; lastPainted = t; paint(); }
    };

    const t0 = (opts.t ?? null) !== null ? Math.max(0, vid.start + opts.t - WATCH_LEAD_S) : Math.max(0, vid.start - 3);
    loadYTApi().then((YT) => {
        if (document.getElementById('routeWatch') !== el) return;
        player = new YT.Player(el.querySelector('#rwPlayer'), {
            videoId: vid.id, host: 'https://www.youtube-nocookie.com',
            width: '100%', height: '100%',
            playerVars: { start: Math.floor(t0), autoplay: 1, playsinline: 1, rel: 0 },
            events: {
                onReady: () => { ready = true; try { player.seekTo(t0, true); } catch {} },
            },
        });
    }).catch(() => {
        el.querySelector('#rwHint').textContent = 'The YouTube player could not load (offline?). Routes are shown without video.';
        tNow = opts.t ?? null; paint();
    });
    raf = requestAnimationFrame(tick);

    const onResize = () => paint();
    window.addEventListener('resize', onResize);
    const onKey = (e) => { if (e.key === 'Escape') closeRouteWatch(); };
    document.addEventListener('keydown', onKey);
    img.addEventListener('load', paint);
    _watchTeardown = () => {
        cancelAnimationFrame(raf);
        window.removeEventListener('resize', onResize);
        document.removeEventListener('keydown', onKey);
        try { player?.destroy(); } catch {}
    };
    setView(view);
    navLayerOpen('routeWatch', closeRouteWatch, () => !!document.getElementById('routeWatch'));
}
window.openRouteWatch = openRouteWatch;
