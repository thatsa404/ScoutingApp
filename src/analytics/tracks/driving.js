// Driving statistics from robot tracks: speed, stops, trips. Pure.

import { _arMovingCount, autoWindowOf } from './auto-routines.js';
import { DF_TO } from './defense.js';

//
// How a robot moves, from SEEN motion only: consecutive samples no more than
// DV_SEEN_GAP apart. Speeds across a gap would be the straight line between sightings,
// which is slower than the robot (it took some path) or, across an identity swap,
// impossibly fast -- neither is driving. Smoothed routes make speed and acceleration
// usable at all: before smoothing, box wobble alone produced 1-2 m/s of fake motion.
//
// Per match first, then the MEDIAN across matches for the peaks (top speed, hard
// acceleration), so one bad match -- a swap the solver missed -- cannot set a team's
// number. Distance is per minute TRACKED, so coverage does not masquerade as driving.
export const DV_SEEN_GAP = 0.45;

export const DV_MOVING = 0.5;        // m/s: above this a robot is "moving"

export const DV_STOP = 0.3;          // m/s: below this for DV_STOP_S, a trip ends

export const DV_STOP_S = 0.6;

export const DV_TRIP_MIN = 2;        // m: trips shorter than this are not scored for efficiency

export const DV_MIN_SEEN_S = 30;     // a team-match counts with this much seen motion data

export function drivingMatch(doc) {
    const w = autoWindowOf(doc);
    let on = w.on;
    if (on === undefined) {
        const { cnt, t0, step } = _arMovingCount(doc);
        const i = cnt.findIndex(c => c >= 2);
        on = i >= 0 ? t0 + i * step : 0;
    }
    const out = {};
    for (const r of doc.robots || []) {
        const S = [...(r.samples || [])].filter(s => s.t >= on && s.t <= on + DF_TO).sort((a, b) => a.t - b.t);
        // contiguous runs of seen samples
        const runs = [];
        let cur = [];
        for (const s of S) {
            if (cur.length && s.t - cur[cur.length - 1].t > DV_SEEN_GAP) { if (cur.length > 2) runs.push(cur); cur = []; }
            cur.push(s);
        }
        if (cur.length > 2) runs.push(cur);
        let seen = 0, dist = 0, mov = 0, nv = 0, top = 0;
        const speeds = [], accs = [], effs = [];
        for (const R of runs) {
            seen += R[R.length - 1].t - R[0].t;
            for (let k = 1; k < R.length; k++) dist += Math.hypot(R[k].x - R[k - 1].x, R[k].y - R[k - 1].y);
            // central-difference velocity
            const V = [];
            for (let k = 1; k < R.length - 1; k++) {
                const dt = R[k + 1].t - R[k - 1].t;
                V.push({ t: R[k].t, vx: (R[k + 1].x - R[k - 1].x) / dt, vy: (R[k + 1].y - R[k - 1].y) / dt, k });
            }
            for (const v of V) {
                const sp = Math.hypot(v.vx, v.vy);
                nv++;
                if (sp > DV_MOVING) { mov++; speeds.push(sp); }
            }
            for (let k = 1; k < V.length - 1; k++) {
                const dt = V[k + 1].t - V[k - 1].t;
                if (Math.hypot(V[k].vx, V[k].vy) > DV_MOVING)
                    accs.push(Math.hypot(V[k + 1].vx - V[k - 1].vx, V[k + 1].vy - V[k - 1].vy) / dt);
            }
            // top speed: best 1 s average along the run
            for (let a = 0, b = 0; a < R.length; a++) {
                while (b < R.length && R[b].t - R[a].t < 1.0) b++;
                if (b < R.length) top = Math.max(top, Math.hypot(R[b].x - R[a].x, R[b].y - R[a].y) / (R[b].t - R[a].t));
            }
            // trips between stops: straight-line distance over distance driven
            let start = 0, still = 0, len = 0;
            const endTrip = (k) => {
                if (len >= DV_TRIP_MIN) effs.push(Math.hypot(R[k].x - R[start].x, R[k].y - R[start].y) / len);
                start = k; len = 0;
            };
            for (const v of V) {
                const k = v.k;
                len += Math.hypot(R[k].x - R[k - 1].x, R[k].y - R[k - 1].y);
                if (Math.hypot(v.vx, v.vy) < DV_STOP) {
                    still += R[k].t - R[k - 1].t;
                    if (still >= DV_STOP_S && len > 0) endTrip(k);
                } else still = 0;
            }
            endTrip(R.length - 1);
        }
        if (seen < DV_MIN_SEEN_S) continue;
        const q = (a, p) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
        out[String(r.team)] = { seen, dist, moving: nv ? mov / nv : null, cruise: q(speeds, 0.5), top,
                                accel: q(accs, 0.9), effs };
    }
    return out;
}

export function drivingTeams(docs) {
    const T = {};
    for (const doc of docs) {
        let per;
        try { per = drivingMatch(doc); } catch { continue; }
        for (const [team, m] of Object.entries(per)) {
            const t = (T[team] ||= { team, matches: 0, seen: 0, dist: 0, movingW: 0, cruise: [], top: [], accel: [], effs: [] });
            t.matches++; t.seen += m.seen; t.dist += m.dist;
            if (m.moving != null) t.movingW += m.moving * m.seen;
            if (m.cruise != null) t.cruise.push(m.cruise);
            t.top.push(m.top);
            if (m.accel != null) t.accel.push(m.accel);
            t.effs.push(...m.effs);
        }
    }
    const med = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
    return Object.values(T).map(t => ({
        team: t.team, matches: t.matches,
        distMin: t.dist / (t.seen / 60), moving: t.movingW / t.seen,
        cruise: med(t.cruise), top: med(t.top), accel: med(t.accel), eff: med(t.effs), trips: t.effs.length,
        seenPerMatch: t.seen / t.matches,
    }));
}
