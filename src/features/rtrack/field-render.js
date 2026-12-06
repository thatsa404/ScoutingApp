// Route drawing on the top-down field image: sizes a canvas to its backing image and
// draws a match's robot routes onto it (trails, dots, direction arrows, the camera's
// blind area). Shared by the match modal, full-screen view, route inspector and video
// watch view. Registers window.renderFieldRoutes. Writes no shared state.

import { _trackNorm, trackColourFor } from '../../analytics/tracks/geometry.js';

// Size a track canvas against its backing image. Same guards as _fSizeCanvas: the rect
// can be zero while hidden, and the image may or may not have loaded yet.
export function _trackSizeCanvas(img, canvas) {
    const r = img.getBoundingClientRect();
    if (!r.width || !r.height) return false;
    canvas.width  = Math.round(r.width);
    canvas.height = Math.round(r.height);
    return true;
}

/**
 * Draw routes onto a canvas overlaying a field image.
 * opts: { teams:Set|null (null = all), tNow:number|null, trailOnly:bool, dots:bool }
 */
export function renderFieldRoutes(canvas, doc, opts = {}) {
    if (!canvas || !doc) return;
    const ctx = canvas.getContext('2d');
    const W = canvas.width, H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    if (!W || !H) return;

    const N = _trackNorm(doc);
    const only = opts.teams || null;
    const tNow = (opts.tNow === undefined || opts.tNow === null) ? null : opts.tNow;
    const trailOnly = !!opts.trailOnly;
    const dots = opts.dots !== false;
    // Sample times are relative to AUTO START, so the autonomous period is simply
    // t <= autoEndT. Clipping here rather than filtering the doc keeps one source of
    // truth for the routes and lets the caller toggle without re-fetching.
    const tMax = (opts.tMax === undefined || opts.tMax === null) ? null : opts.tMax;
    // Lower bound, for a moving window (the route inspector's slider +- a few seconds).
    const tMin = (opts.tMin === undefined || opts.tMin === null) ? null : opts.tMin;
    // Direction is on by default: it is information the plot otherwise loses entirely.
    const arrows = opts.arrows !== false;

    // BLIND AREA FIRST, so routes draw on top of it and stay legible.
    //
    // A route that stops dead at the far-left corner looks like the tracker failing and
    // is nothing of the sort: on the 2026necmp1 camera 13.5% of the field is simply off
    // frame, almost all of it the two far corners. Without this the missing data is
    // indistinguishable from lost data, and a reader concludes something about a robot
    // that was never observable.
    //
    // Drawn as the field MINUS the visible polygon, using the even-odd fill rule: the
    // outer rectangle and the polygon together leave only the unseen part filled. A doc
    // with no polygon (older export, or a camera whose visibility could not be computed)
    // draws nothing at all -- unknown visibility must never render as "all visible".
    const vis = doc.field?.visiblePolyM;
    if (opts.visibility !== false && Array.isArray(vis) && vis.length >= 3) {
        const [FL, FW] = doc.field.sizeM;
        const poly = (arr) => arr.forEach(([x, y], k) => {
            const [nx, ny] = N(x, y);
            k ? ctx.lineTo(nx * W, ny * H) : ctx.moveTo(nx * W, ny * H);
        });
        ctx.save();
        // CLIP to the unseen area, then paint freely inside it. Building the region as
        // field-rect + visible-polygon under the even-odd rule leaves exactly the blind
        // part selected; clipping rather than filling lets the hatch below be drawn as
        // plain lines across the whole canvas without any per-wedge geometry.
        ctx.beginPath();
        poly([[0, 0], [FL, 0], [FL, FW], [0, FW]]);
        ctx.closePath();
        poly(vis);
        ctx.closePath();
        ctx.clip('evenodd');

        // LIGHTEN, DO NOT DARKEN. The obvious treatment -- a dark wash over the unseen
        // area -- barely registers, because 2026-field.png is itself dark: darkening a
        // dark image cannot create a boundary. Rendering the three candidates over the
        // real field art settled it; only lifting the region off the background reads
        // as a mask at a glance.
        ctx.fillStyle = 'rgba(170,180,190,0.22)';
        ctx.fillRect(0, 0, W, H);
        // Diagonal hatch over the wash, because a plain lighter patch reads as
        // EMPHASIS -- the opposite of the meaning. Hatching is not a texture the field
        // can produce accidentally, so it says "no data" rather than "look here", and
        // it survives whatever is underneath.
        ctx.strokeStyle = 'rgba(220,228,235,0.55)';
        ctx.lineWidth = 1;
        const step = Math.min(14, Math.max(6, Math.round(W / 110)));
        ctx.beginPath();
        for (let d = -H; d < W + H; d += step) {
            ctx.moveTo(d, 0);
            ctx.lineTo(d + H, H);
        }
        ctx.stroke();
        ctx.restore();

        // Boundary last and unclipped, so the edge stays crisp rather than being
        // half-covered by the hatch that ends on it.
        ctx.save();
        ctx.beginPath();
        poly(vis);
        ctx.closePath();
        ctx.strokeStyle = 'rgba(226,232,240,0.75)';
        ctx.setLineDash([5, 4]);
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.restore();
    }

    // OCCLUDERS — structures robots pass BEHIND, as floor shadows in field metres.
    //
    // Deliberately a different treatment from the blind-area hatch above, because they
    // mean different things and a reader must not confuse them. Outside camera coverage
    // is "we never saw this part of the field". Behind a hub is "we saw it, and a robot
    // standing here would be hidden by a structure" — the route can legitimately pass
    // through and reappear. Same idea, opposite hatch slope and a warm hue.
    //
    // CLIPPED TO THE FIELD, and that is not cosmetic. These are the projection of a
    // silhouette onto the floor plane, and a silhouette's upper edge lies well beyond
    // the structure's base — on 2026mawor the two hub shadows reach y = -3.5 m and
    // -4.6 m, several metres off the near end. Drawing them unclipped would paint over
    // the margin and misrepresent how much of the field is affected.
    const occ = doc.field?.occluderPolysM;
    if (opts.occluders !== false && Array.isArray(occ) && occ.length) {
        const [OFL, OFW] = doc.field.sizeM;
        const opoly = (arr) => arr.forEach(([x, y], k) => {
            const [nx, ny] = N(x, y);
            k ? ctx.lineTo(nx * W, ny * H) : ctx.moveTo(nx * W, ny * H);
        });
        const step = Math.min(13, Math.max(6, Math.round(W / 120)));
        occ.forEach(o => {
            const p = o?.poly;
            if (!Array.isArray(p) || p.length < 3) return;
            ctx.save();
            ctx.beginPath(); opoly([[0, 0], [OFL, 0], [OFL, OFW], [0, OFW]]);
            ctx.closePath(); ctx.clip();
            ctx.beginPath(); opoly(p); ctx.closePath(); ctx.clip();
            ctx.fillStyle = 'rgba(240,168,51,0.18)';
            ctx.fillRect(0, 0, W, H);
            // Counter-diagonal: the blind hatch runs the other way, so the two are
            // distinguishable even where they abut.
            ctx.strokeStyle = 'rgba(240,168,51,0.50)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            for (let d = -H; d < W + H; d += step) {
                ctx.moveTo(W - d, 0);
                ctx.lineTo(W - d - H, H);
            }
            ctx.stroke();
            ctx.restore();

            // Boundary unclipped by the polygon but still inside the field, so the edge
            // stays crisp rather than being half-covered by its own hatch.
            ctx.save();
            ctx.beginPath(); opoly([[0, 0], [OFL, 0], [OFL, OFW], [0, OFW]]);
            ctx.closePath(); ctx.clip();
            ctx.beginPath(); opoly(p); ctx.closePath();
            ctx.strokeStyle = 'rgba(240,168,51,0.85)';
            ctx.setLineDash([4, 3]);
            ctx.lineWidth = 1.5;
            ctx.stroke();
            ctx.restore();
        });
    }

    doc.robots.forEach((r, i) => {
        if (only && !only.has(String(r.team))) return;
        let pts = r.samples || [];
        if (tMax !== null) pts = pts.filter(s => s.t <= tMax);
        if (tMin !== null) pts = pts.filter(s => s.t >= tMin);
        if (!pts.length) return;
        const col = trackColourFor(r, i);
        const gaps = r.gaps || [];
        // Break the line across recorded gaps. Drawing straight through a stretch
        // nobody observed invents a route that reads as real.
        const spans = (a, b) => gaps.some(g => g.tStart <= a.t && b.t <= g.tEnd);

        ctx.lineWidth = 2;
        ctx.strokeStyle = col;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.globalAlpha = 0.85;
        ctx.beginPath();
        let started = false;
        for (let k = 0; k < pts.length; k++) {
            const p = pts[k];
            if (trailOnly && tNow !== null && p.t > tNow) break;
            const [nx, ny] = N(p.x, p.y);
            const X = nx * W, Y = ny * H;
            if (!started || (k && spans(pts[k - 1], p))) { ctx.moveTo(X, Y); started = true; }
            else ctx.lineTo(X, Y);
        }
        if (started) ctx.stroke();

        // DIRECTION ARROWS. A route is a closed scribble without them: the same loop
        // driven clockwise and anticlockwise means different things about where a robot
        // collected and where it scored, and the polyline alone cannot say which.
        //
        // Spaced by DISTANCE ALONG THE PATH rather than by sample index, so a robot
        // sitting still does not pile up arrowheads on one spot while a fast traverse
        // gets none. Skipped across gaps for the same reason the line is.
        if (arrows) {
            const step = Math.max(34, Math.min(W, H) / 9);
            let acc = step * 0.6, px = null, py = null;
            ctx.globalAlpha = 0.95;
            ctx.fillStyle = col;
            for (let k = 0; k < pts.length; k++) {
                const p = pts[k];
                if (trailOnly && tNow !== null && p.t > tNow) break;
                const [nx, ny] = N(p.x, p.y);
                const X = nx * W, Y = ny * H;
                const broke = k && spans(pts[k - 1], p);
                if (px !== null && !broke) {
                    const dx = X - px, dy = Y - py;
                    const d = Math.hypot(dx, dy);
                    acc += d;
                    // Only where the robot is actually travelling: a heading computed
                    // from a sub-pixel step is noise pointing nowhere in particular.
                    if (acc >= step && d > 1.2) {
                        acc = 0;
                        const a = Math.atan2(dy, dx), L = 7, Wd = 4.2;
                        ctx.beginPath();
                        ctx.moveTo(X, Y);
                        ctx.lineTo(X - L * Math.cos(a) + Wd * Math.sin(a),
                                   Y - L * Math.sin(a) - Wd * Math.cos(a));
                        ctx.lineTo(X - L * Math.cos(a) - Wd * Math.sin(a),
                                   Y - L * Math.sin(a) + Wd * Math.cos(a));
                        ctx.closePath();
                        ctx.fill();
                    }
                } else if (broke) acc = step * 0.6;
                px = X; py = Y;
            }
            ctx.globalAlpha = 1;
        }

        if (dots && tNow !== null) {
            let cur = null;
            for (const p of pts) { if (p.t <= tNow) cur = p; else break; }
            if (cur) {
                const [nx, ny] = N(cur.x, cur.y);
                ctx.globalAlpha = 1;
                ctx.beginPath();
                ctx.arc(nx * W, ny * H, 6, 0, Math.PI * 2);
                ctx.fillStyle = col; ctx.fill();
                ctx.lineWidth = 2; ctx.strokeStyle = '#0f1115'; ctx.stroke();
            }
        }
        ctx.globalAlpha = 1;
    });
}

window.renderFieldRoutes = renderFieldRoutes;
