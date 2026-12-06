// Route inspection: per-robot motion series and suspect segments (jumps, too-fast moves)
// for the route inspector. Pure.

import { trackColourFor } from './geometry.js';

//
// Where to look before asking for follow-up curation. An identity swap is usually a
// place where a route does something no robot can: the 1 s average speed spikes past
// what an FRC drivetrain reaches, often across a gap the tracker could not see. So the
// inspector plots every robot's movement over time on one axis, with the field at the
// chosen moment beside it and the implausible stretches listed as places to check.
//
// GAPS ARE FILLED LINEARLY between the tracked points either side, so a robot that
// vanished at one spot and reappeared at another still produces a speed -- which is the
// point: a swap across a gap shows up as the speed the swap would have required.
// Interpolated stretches are drawn dashed and faded so they are never read as seen.
export const INSPECT_DT = 0.2;      // resample step (s): the export's 5 Hz

export const INSPECT_WIN = 1.0;     // speed = displacement over this window, the "average"

export const INSPECT_GAP = 0.45;    // samples further apart than this bracket an unseen stretch

export const INSPECT_FAST = 4.5;    // m/s: above what FRC drivetrains sustain; worth a look

export const INSPECT_FIELD_S = 5;   // the field shows this many seconds up to the slider time

export const INSPECT_FRAME_S = 2 / 29.97;   // one processed frame (every 2nd video frame)

export const INSPECT_JUMP_MULT = 1.5;       // a step beyond this x the budget is a jump...

export const INSPECT_JUMP_MAX_DT = 1.0;     // ...between samples at most this far apart

// Metres a robot can plausibly cover in dt seconds -- the measured envelope the solver
// uses (rtrack.solve.EMPIRICAL_P999_M), so the inspector and the solver agree on what
// "impossible" means.
export const INSPECT_BUDGET = [[0.15, 0.96], [0.27, 1.20], [0.41, 1.76], [0.62, 2.63], [0.88, 3.33],
                        [1.25, 4.58], [1.75, 5.69], [2.50, 7.32], [3.50, 8.86], [5.00, 10.79]];

export function inspectBudget(dt) {
    const B = INSPECT_BUDGET;
    if (dt <= B[0][0]) return B[0][1];
    for (let k = 1; k < B.length; k++)
        if (dt <= B[k][0]) return B[k - 1][1] + (B[k][1] - B[k - 1][1]) * (dt - B[k - 1][0]) / (B[k][0] - B[k - 1][0]);
    const [a, b] = [B[B.length - 2], B[B.length - 1]];
    return b[1] + (b[1] - a[1]) / (b[0] - a[0]) * (dt - b[0]);
}

export function _alpha(colour, a) {
    const m = /^#([0-9a-f]{6})$/i.exec(String(colour || ''));
    if (!m) return colour;
    const n = parseInt(m[1], 16);
    return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
}

export function inspectSeries(doc) {
    let tMin = Infinity, tMax = -Infinity;
    for (const r of doc.robots || []) for (const s of r.samples || []) {
        tMin = Math.min(tMin, s.t); tMax = Math.max(tMax, s.t);
    }
    if (!isFinite(tMin)) return null;
    const grid = [];
    for (let t = Math.ceil(tMin / INSPECT_DT) * INSPECT_DT; t <= tMax + 1e-9; t += INSPECT_DT)
        grid.push(Math.round(t * 100) / 100);
    const robots = (doc.robots || []).map((r, i) => {
        const S = [...(r.samples || [])].sort((a, b) => a.t - b.t);
        const find = (t) => { let lo = 0, hi = S.length - 1;
            while (hi - lo > 1) { const m = (lo + hi) >> 1; if (S[m].t <= t) lo = m; else hi = m; }
            return lo; };
        const posAt = (t) => {
            if (S.length < 2 || t < S[0].t || t > S[S.length - 1].t) return null;
            const k = find(t), a = S[k], b = S[Math.min(k + 1, S.length - 1)];
            const span = b.t - a.t, f = span > 0 ? (t - a.t) / span : 0;
            return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, interp: span > INSPECT_GAP };
        };
        const speed = [], interp = [], seen = [];
        for (const t of grid) {
            const p = posAt(t - INSPECT_WIN / 2), q = posAt(t + INSPECT_WIN / 2), c = posAt(t);
            seen.push(c ? (c.interp ? 'interp' : 'seen') : null);
            if (!p || !q) { speed.push(null); interp.push(false); continue; }
            speed.push(Math.hypot(q.x - p.x, q.y - p.y) / INSPECT_WIN);
            interp.push(!!(p.interp || q.interp || (c && c.interp)));
        }
        // Single steps no robot can make, judged sample to sample rather than through the
        // 1 s average: a swap between robots 3 m apart moves each route 3 m in 0.2 s, which
        // averages to ~3 m/s and never crosses INSPECT_FAST (2026necmp1_qm23, 571/3654).
        const jumps = [];
        for (let k = 1; k < S.length; k++) {
            const a = S[k - 1], b = S[k], dt = b.t - a.t, d = Math.hypot(b.x - a.x, b.y - a.y);
            if (dt > 0 && dt <= INSPECT_JUMP_MAX_DT && d > INSPECT_JUMP_MULT * inspectBudget(dt))
                jumps.push({ t0: a.t, t1: b.t, d, mps: d / dt });
        }
        const labels = (doc.curatorLabels || []).filter(m => String(m.team) === String(r.team));
        return { team: String(r.team), colour: trackColourFor(r, i), speed, interp, seen,
                 breaks: (r.gaps || []).filter(g => g.reason && g.reason !== 'unobserved'),
                 jumps, labels };
    });
    const avg = grid.map((_t, k) => {
        const v = robots.map(r => r.speed[k]).filter(x => x != null);
        return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
    });
    return { grid, robots, avg, tMin, tMax };
}

// Places worth looking at, most severe first: implausible speed runs (with their peak)
// and the breaks the exporter already drew into the route (teleport / unlinked).
export function inspectSuspects(series) {
    const out = [];
    for (const r of series.robots) {
        let run = null;
        series.grid.forEach((t, k) => {
            const v = r.speed[k];
            // SEEN motion only. Across a tracking gap the speed is a straight line drawn
            // between two sightings, and on 792 robot-matches that is where nearly every
            // 4.5 m/s flag came from (18% of robots overall, 1% on stretches actually
            // seen). A swap across a gap is still listed: as a jump or a route break below.
            if (v != null && v >= INSPECT_FAST && !r.interp[k]) {
                if (!run) run = { team: r.team, t0: t, t1: t, tPeak: t, peak: v, interp: r.interp[k] };
                else { run.t1 = t; if (v > run.peak) { run.peak = v; run.tPeak = t; } run.interp ||= r.interp[k]; }
            } else if (run) { out.push(run); run = null; }
        });
        if (run) out.push(run);
        for (const j of r.jumps)
            out.push({ team: r.team, t0: j.t0, t1: j.t1, tPeak: j.t0, peak: j.mps, jump: j });
        for (const g of r.breaks)
            out.push({ team: r.team, t0: g.tStart, t1: g.tEnd, tPeak: g.tStart, peak: null, reason: g.reason });
    }
    return out.sort((a, b) => (b.peak ?? 99) - (a.peak ?? 99));
}
