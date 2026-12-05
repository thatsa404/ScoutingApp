// Autonomous routine detection: resample each robot's auto path, align repeats across
// matches (time-shifted templates) and group them into routines. Pure.

import { AUTO_END_DEFAULT, autoEndOf } from './geometry.js';

//
// Teams pre-code a handful of autos (~5) and pick one per match. This groups every auto a
// team has been tracked running into the routines they appear to have, so a scout can see
// what a team has shown before. Measured and tuned on 2026necmp1 (48 matches); see the
// notes on each constant.
//
// THE AUTO WINDOW comes from the match itself, not the export's clock: the published t=0 is
// 1-3.5 s off from the real start, varying by match. Auto starts when two robots first move
// at once; the 20 s auto is followed by a 3 s pause, so the window is checked by requiring
// first-motion + 20.5..23 s to be still. That check holds in 48 of 50 necmp1 matches; the
// two that fail (a camera that changes view, a pause cut short) are skipped, not guessed.
//
// RED AND BLUE are put in one frame by rotating blue 180 degrees: a routine is defined by
// how the drive team sees the field from behind their own driver station, and that view
// rotates between the two alliances.
export const AR_DT = 0.2;            // resample step (s): the export's 5 Hz

export const AR_AUTO_S = 20.5;       // auto length measured from first motion (motion lags the start)

export const AR_PAUSE = [20.5, 23];  // must be still: the pause between auto and teleop

export const AR_PAUSE_MAX = 0.8;     // mean robots moving allowed in that pause

export const AR_MOVE_MS = 0.5;       // a robot is "moving" above this speed

export const AR_MAX_FILL = 0.45;     // interpolate only across gaps this short

export const AR_MIN_OBS_S = 4;       // an auto tracked for less than this is not compared

export const AR_MIN_COMMON_S = 3;    // two autos need this much commonly tracked time to compare

export const AR_BAND_S = 2;          // time warping may pair moments this far apart

export const AR_STILL_M = 1;         // never more than this from where it started: "did not move"

// Merge threshold (median matched distance, m). 0.8 split identical loops driven through
// fuel; 1.3 started joining different sides of the field. Same-routine pairs measured
// 0.1-0.8 m, different routines 1.5-5 m.
export const AR_TAU = 1.0;

export function _arMovingCount(doc) {
    const t0 = -3, step = 0.1, n = Math.round(43 / step), cnt = new Float32Array(n);
    for (const r of doc.robots || []) {
        const S = [...(r.samples || [])].sort((a, b) => a.t - b.t);
        const mv = new Uint8Array(n);
        for (let k = 1; k < S.length; k++) {
            const a = S[k - 1], b = S[k], dt = b.t - a.t;
            if (dt > 0 && dt <= 0.45 && Math.hypot(b.x - a.x, b.y - a.y) / dt > AR_MOVE_MS) {
                const i0 = Math.max(0, Math.ceil((a.t - t0) / step - 1e-9));
                const i1 = Math.min(n, Math.ceil((b.t - t0) / step - 1e-9));
                for (let i = i0; i < i1; i++) mv[i] = 1;
            }
        }
        for (let i = 0; i < n; i++) cnt[i] += mv[i];
    }
    return { cnt, t0, step };
}

// Auto onset in the doc's own time, or { why } when the window cannot be trusted.
export function autoWindowOf(doc) {
    const { cnt, t0, step } = _arMovingCount(doc);
    const i = cnt.findIndex(c => c >= 2);
    if (i < 0) return { why: 'no robots seen moving' };
    const on = t0 + i * step;
    let s = 0, n = 0;
    for (let k = 0; k < cnt.length; k++) {
        const t = t0 + k * step;
        if (t >= on + AR_PAUSE[0] && t < on + AR_PAUSE[1]) { s += cnt[k]; n++; }
    }
    if (n && s / n > AR_PAUSE_MAX) return { why: 'no clear pause after auto' };
    return { on };
}

// The span to SHOW for "auto only": first motion to +20.5 s, not the export's 0-20 s. The
// export's clock puts auto's start a median 2.5 s too early (1.1-4.1 s across necmp1) and
// its end a median 3 s too early (real end 21.6-24.6 s), so clipping at 20 s dropped the
// last seconds of auto and kept the idle seconds before it. A match whose pause check
// fails has no trustworthy onset and falls back to the export's span.
export const _autoSpanCache = new WeakMap();

export function autoSpanOf(doc) {
    if (!doc || typeof doc !== 'object') return { t0: 0, t1: AUTO_END_DEFAULT, motion: false };
    let sp = _autoSpanCache.get(doc);
    if (!sp) {
        const w = autoWindowOf(doc);
        sp = (w.on !== undefined) ? { t0: w.on, t1: w.on + AR_AUTO_S, motion: true }
                                  : { t0: 0, t1: autoEndOf(doc), motion: false };
        _autoSpanCache.set(doc, sp);
    }
    return sp;
}

// Positions on a 0.2 s grid from auto onset, in red's frame; null where untracked.
export function _arResample(robot, on, doc) {
    const [FL, FW] = doc.field?.sizeM || [16.541, 8.069];
    const S = [...(robot.samples || [])].sort((a, b) => a.t - b.t);
    const n = Math.round(AR_AUTO_S / AR_DT) + 1, out = new Array(n).fill(null);
    let j = 0;
    for (let k = 0; k < n; k++) {
        const g = on + k * AR_DT;
        while (j < S.length && S[j].t < g - 1e-9) j++;
        let p = null;
        if (j < S.length && Math.abs(S[j].t - g) < 1e-6) p = [S[j].x, S[j].y];
        else if (j > 0 && j < S.length && S[j].t - S[j - 1].t <= AR_MAX_FILL) {
            const a = S[j - 1], b = S[j], f = (g - a.t) / (b.t - a.t);
            p = [a.x + f * (b.x - a.x), a.y + f * (b.y - a.y)];
        }
        if (p && robot.alliance === 'blue') p = [FL - p[0], FW - p[1]];
        out[k] = p;
    }
    return out;
}

export const _arObs = (R) => R.filter(Boolean).length * AR_DT;

// How far the robot ever got from where it was first seen. NOT the distance travelled:
// summed over 20 s, tracking jitter alone adds up to more than a metre on a robot that
// never moved (2026necmp1 58, qm13 and qm48).
export function _arReach(R) {
    const first = R.find(Boolean); let d = 0;
    for (const p of R) if (p) d = Math.max(d, Math.hypot(p[0] - first[0], p[1] - first[1]));
    return d;
}

// Time-warped distance between two autos over the moments BOTH were tracked: a gap in
// either is a gap in both, so partial tracking never counts as a difference. Open ends
// (either may skip up to the band at the start or finish), and scored by the MEDIAN
// matched distance so a routine cut short or bumped late still matches its twin.
// Returns Infinity when the two cannot be compared.
export function _arDist(A, B) {
    const common = [];
    for (let k = 0; k < A.length; k++) if (A[k] && B[k]) common.push(k);
    if (common.length * AR_DT < AR_MIN_COMMON_S) return Infinity;
    const n = common.length, band = Math.round(AR_BAND_S / AR_DT);
    const P = common.map(k => A[k]), Q = common.map(k => B[k]);
    const acc = Array.from({ length: n + 1 }, () => new Float64Array(n + 1).fill(Infinity));
    const len = Array.from({ length: n + 1 }, () => new Float64Array(n + 1));
    acc[0][0] = 0;
    for (let i = 1; i <= n; i++) if (common[i - 1] - common[0] <= band) acc[i][0] = 0;
    for (let j = 1; j <= n; j++) if (common[j - 1] - common[0] <= band) acc[0][j] = 0;
    const cost = (i, j) => Math.hypot(P[i][0] - Q[j][0], P[i][1] - Q[j][1]);
    for (let i = 1; i <= n; i++) {
        for (let j = 1; j <= n; j++) {
            if (Math.abs(common[i - 1] - common[j - 1]) > band) continue;
            const a0 = acc[i - 1][j - 1], a1 = acc[i - 1][j], a2 = acc[i][j - 1];
            let b, l;
            if (a0 <= a1 && a0 <= a2) { b = a0; l = len[i - 1][j - 1]; }
            else if (a1 <= a2) { b = a1; l = len[i - 1][j]; }
            else { b = a2; l = len[i][j - 1]; }
            if (b < Infinity) { acc[i][j] = b + cost(i - 1, j - 1); len[i][j] = l + 1; }
        }
    }
    let best = null;
    const consider = (i, j) => {
        if (acc[i][j] < Infinity && len[i][j] * AR_DT >= AR_MIN_COMMON_S) {
            const v = acc[i][j] / len[i][j];
            if (!best || v < best.v) best = { v, i, j };
        }
    };
    for (let j = 1; j <= n; j++) if (common[n - 1] - common[j - 1] <= band) consider(n, j);
    for (let i = 1; i <= n; i++) if (common[n - 1] - common[i - 1] <= band) consider(i, n);
    if (!best) return Infinity;
    const path = [];
    let i = best.i, j = best.j;
    while (i > 0 && j > 0) {
        path.push(cost(i - 1, j - 1));
        const c = [[acc[i - 1][j - 1], i - 1, j - 1], [acc[i - 1][j], i - 1, j], [acc[i][j - 1], i, j - 1]]
            .reduce((m, x) => (x[0] < m[0] ? x : m));
        i = c[1]; j = c[2];
        if (acc[i][j] === 0) break;
    }
    path.sort((a, b) => a - b);
    return path[Math.floor(path.length / 2)];
}

// ALIGNED MEDIAN TEMPLATE. The medoid is one real run and shows only what that run had
// tracked (16.3 s of the 20.4 s auto on necmp1, against 18.8 s for the members together).
// The template takes, at every moment, the median position of whichever runs were tracked
// then, so it spans everything any run saw. Two things keep that honest:
//  - the runs are first lined up in time. Each run is shifted by a whole number of 0.2 s
//    steps (at most 2.4 s in total) to the offset where it sits closest to an
//    already-aligned run, starting from the medoid and chaining through whichever run it
//    is comparable with. A rigid shift, not a warp: a warp only yields a common time axis
//    over the part two runs share, and the point here is the union. A small penalty per
//    step of shift keeps a stationary start from drifting to an arbitrary offset.
//  - the number of runs behind each moment is kept, so a stretch only one run saw can be
//    drawn as such. A median of two is their midpoint; coordinate-wise, not a path.
export const AR_SHIFT_MAX = 12;       // total shift cap, steps (2.4 s)

export const AR_SHIFT_STEP_PEN = 0.01; // m of penalty per step shifted from the partner

export function _arShifted(R, k) {     // value at index i is R[i + k]
    const out = new Array(R.length).fill(null);
    for (let i = 0; i < R.length; i++) { const j = i + k; if (j >= 0 && j < R.length) out[i] = R[j]; }
    return out;
}

export function _arZeroWarp(A, B) {   // median distance where both are tracked at the same index
    const d = [];
    for (let i = 0; i < A.length; i++) if (A[i] && B[i]) d.push(Math.hypot(A[i][0] - B[i][0], A[i][1] - B[i][1]));
    if (d.length * AR_DT < AR_MIN_COMMON_S) return null;
    d.sort((a, b) => a - b);
    return d[Math.floor(d.length / 2)];
}

export function _arTemplate(members, medoid) {
    const shifts = new Map([[medoid, 0]]), grids = new Map([[medoid, medoid.R]]);
    let rest = members.filter(m => m !== medoid);
    while (rest.length) {
        let best = null;
        for (const m of rest) for (const a of shifts.keys()) {
            const ka = shifts.get(a), ga = grids.get(a);
            for (let k = Math.max(-AR_SHIFT_MAX, ka - 10); k <= Math.min(AR_SHIFT_MAX, ka + 10); k++) {
                const d = _arZeroWarp(ga, _arShifted(m.R, k));
                if (d === null) continue;
                const score = d + AR_SHIFT_STEP_PEN * Math.abs(k - ka);
                if (!best || score < best.score) best = { m, k, score };
            }
        }
        if (!best) break;                                   // nothing left is comparable
        shifts.set(best.m, best.k); grids.set(best.m, _arShifted(best.m.R, best.k));
        rest = rest.filter(m => m !== best.m);
    }
    const nIdx = medoid.R.length, pts = new Array(nIdx).fill(null), n = new Array(nIdx).fill(0);
    const med = (v) => { v.sort((a, b) => a - b); const h = v.length >> 1; return v.length % 2 ? v[h] : (v[h - 1] + v[h]) / 2; };
    for (let i = 0; i < nIdx; i++) {
        const xs = [], ys = [];
        for (const g of grids.values()) if (g[i]) { xs.push(g[i][0]); ys.push(g[i][1]); }
        n[i] = xs.length;
        if (xs.length) pts[i] = [med(xs), med(ys)];
    }
    return { pts, n, covered: n.filter(c => c >= 1).length * AR_DT, supported: n.filter(c => c >= 2).length * AR_DT,
             shifts: [...shifts.values()].map(k => k * AR_DT) };
}

// Group one team's autos into routines. docs: match track documents that include the team.
export function autoRoutines(docs, team) {
    team = String(team);
    const autos = [], skipped = [], tooLittle = [], still = [];
    for (const doc of docs) {
        const key = doc.match?.key || doc.key;
        const r = (doc.robots || []).find(x => String(x.team) === team);
        if (!r) continue;
        const w = autoWindowOf(doc);
        if (w.why) { skipped.push({ key, why: w.why }); continue; }
        const R = _arResample(r, w.on, doc);
        const item = { key, alliance: r.alliance, on: w.on, R, obs: _arObs(R), doc };
        if (item.obs < AR_MIN_OBS_S) { tooLittle.push(item); continue; }
        if (_arReach(R) < AR_STILL_M) { still.push(item); continue; }
        autos.push(item);
    }
    const n = autos.length;
    const D = Array.from({ length: n }, () => new Array(n).fill(Infinity));
    for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) D[a][b] = D[b][a] = _arDist(autos[a].R, autos[b].R);
    // Average linkage over COMPARABLE pairs only (an incomparable pair -- too little
    // common tracking -- neither joins nor blocks), and no single pair may exceed 2x.
    let groups = autos.map((_, i) => [i]);
    for (;;) {
        let best = null;
        for (let a = 0; a < groups.length; a++) for (let b = a + 1; b < groups.length; b++) {
            const v = [];
            for (const i of groups[a]) for (const j of groups[b]) if (Number.isFinite(D[i][j])) v.push(D[i][j]);
            if (!v.length) continue;
            const m = v.reduce((s, x) => s + x, 0) / v.length, mx = Math.max(...v);
            if (m < AR_TAU && mx < 2 * AR_TAU && (!best || m < best.m)) best = { m, a, b };
        }
        if (!best) break;
        groups[best.a] = groups[best.a].concat(groups[best.b]);
        groups.splice(best.b, 1);
    }
    // A lone auto comparable with nothing else is "not comparable", not a new routine.
    const alone = groups.filter(g => g.length === 1
        && autos.every((_, j) => j === g[0] || !Number.isFinite(D[g[0]][j])));
    groups = groups.filter(g => !alone.includes(g));
    const routines = groups.map(g => {
        // medoid: the member closest on average to the rest -- drawn boldest
        let med = g[0], bestS = Infinity;
        for (const i of g) {
            const s = g.reduce((t, j) => t + (i === j ? 0 : (Number.isFinite(D[i][j]) ? D[i][j] : 3)), 0);
            if (s < bestS) { bestS = s; med = i; }
        }
        const members = g.map(i => autos[i]);
        return { members, medoid: autos[med], template: _arTemplate(members, autos[med]) };
    }).sort((a, b) => b.members.length - a.members.length);
    return { routines, still, tooLittle, notComparable: alone.map(g => autos[g[0]]), skipped };
}
