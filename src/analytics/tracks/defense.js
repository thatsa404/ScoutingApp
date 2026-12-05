// Defense and interaction scores from robot tracks (opponent zone, goal-side, near
// opponent, shadowing, mirroring), tuned on 2026gal scout calls. Pure.

import { _arMovingCount, autoWindowOf } from './auto-routines.js';
import { ZN_HUB_HI, ZN_HUB_LO, _znOwnLow, _znZone } from './zones.js';

//
// Per team, from routes, in teleop: where it plays relative to the opposition and how
// closely it engages. Every measure here was scored against the scouts' per-shift
// "Defender?" flags on 2026gal (1324 team-shifts, 227 flagged), as AUC -- how well it
// ranks defending shifts above the rest, 0.5 being chance:
//
//   opposing zone 0.81   goal-side 0.75   near opponent 0.75   shadowing 0.73
//   near ally 0.36 (defenders are near allies LESS)   velocity / lateral mirroring 0.52-0.55
//
// The DEFENSE SCORE is opposing-zone time and goal-side time, z-scored across the event's
// teams and averaged: 0.845 per shift, and 0.87 correlation with the share of shifts
// scouts flagged each team as defending (75 teams). Mirroring is shown but kept out of
// the score -- it barely separates scouted defense, though zone-style covering at a
// distance is exactly what a scout might not call defense, so it stays visible.
export const DF_DT = 0.2;

export const DF_FILL = 3.0;          // interpolate across gaps up to this long

export const DF_FROM = 23, DF_TO = 158;   // teleop, seconds after first motion

export const DF_NEAR = 2.0;          // "near": centres within this many metres

export const DF_GOAL_W = 1.25;       // goal-side: within this of the opponent->hub line

export const DF_GOAL_RANGE = 7;      // ...of an opponent this close

export const DF_MIR_WIN = 40, DF_MIR_STEP = 10;   // 8 s windows every 2 s

export const DF_MIN_SEEN = 0.4;      // a team-match counts with at least this share of teleop known

export const DF_MOMENT_S = 3;        // defensive stretches this long are listed as moments

export function _dfGrid(r, on, n) {
    const S = [...(r.samples || [])].sort((a, b) => a.t - b.t);
    const X = new Float32Array(n).fill(NaN), Y = new Float32Array(n).fill(NaN);
    let j = 0;
    for (let i = 0; i < n; i++) {
        const t = on + i * DF_DT;
        while (j < S.length && S[j].t < t - 1e-9) j++;
        if (j < S.length && Math.abs(S[j].t - t) < 1e-6) { X[i] = S[j].x; Y[i] = S[j].y; continue; }
        if (j > 0 && j < S.length) {
            const a = S[j - 1], b = S[j], gap = b.t - a.t;
            if (gap <= DF_FILL) { const f = (t - a.t) / gap; X[i] = a.x + f * (b.x - a.x); Y[i] = a.y + f * (b.y - a.y); }
        }
    }
    return { X, Y };
}

export function _dfCorr(a, b) {
    let ma = 0, mb = 0;
    for (let k = 0; k < a.length; k++) { ma += a[k]; mb += b[k]; }
    ma /= a.length; mb /= b.length;
    let sab = 0, saa = 0, sbb = 0;
    for (let k = 0; k < a.length; k++) { const p = a[k] - ma, q = b[k] - mb; sab += p * q; saa += p * p; sbb += q * q; }
    return saa > 0 && sbb > 0 ? sab / Math.sqrt(saa * sbb) : 0;
}

// One match: per team, counts over teleop, plus defensive moments.
export function defenseMatch(doc) {
    const w = autoWindowOf(doc);
    let on = w.on;
    if (on === undefined) {
        const { cnt, t0, step } = _arMovingCount(doc);
        const i = cnt.findIndex(c => c >= 2);
        on = i >= 0 ? t0 + i * step : 0;
    }
    const own = _znOwnLow(doc, on);
    const [, FW] = doc.field?.sizeM || [16.541, 8.069];
    const n = Math.round(DF_TO / DF_DT);
    const R = (doc.robots || []).map(r => ({ team: String(r.team), alliance: r.alliance, ...(_dfGrid(r, on, n)) }));
    const i0 = Math.round(DF_FROM / DF_DT), span = n - i0;
    const hubOf = (al) => [own[al] ? ZN_HUB_LO : ZN_HUB_HI, FW / 2];
    const out = {};
    for (const A of R) {
        const opp = R.filter(B => B.alliance !== A.alliance), ally = R.filter(B => B.alliance === A.alliance && B !== A);
        const c = { seen: 0, zone: [0, 0, 0], oppZone: 0, goal: 0, nearOpp: 0, nearOppN: 0, nearAlly: 0, nearAllyN: 0,
                    shadow: {}, mirWin: 0, mirHit: 0, mirWith: {}, moments: [] };
        let run = null;
        const close = (i) => {
            if (run && (i - run.i) * DF_DT >= DF_MOMENT_S) {
                const tgt = Object.entries(run.with).sort((a, b) => b[1] - a[1])[0]?.[0] || null;
                c.moments.push({ t: on + run.i * DF_DT, dur: (i - run.i) * DF_DT, target: tgt });
            }
            run = null;
        };
        for (let i = i0; i < n; i++) {
            const x = A.X[i], y = A.Y[i];
            if (Number.isNaN(x)) { close(i); continue; }
            c.seen++;
            const z = _znZone(x, own[A.alliance]);
            c.zone[z]++;
            if (z === 2) c.oppZone++;
            let dOpp = Infinity, nearest = null, goalHit = null;
            for (const B of opp) {
                const bx = B.X[i], by = B.Y[i];
                if (Number.isNaN(bx)) continue;
                const d = Math.hypot(x - bx, y - by);
                if (d < dOpp) { dOpp = d; nearest = B.team; }
                if (d < DF_NEAR) c.shadow[B.team] = (c.shadow[B.team] || 0) + 1;
                // Goal-side: standing on the line from an opponent to the hub it scores in.
                if (!goalHit && d <= DF_GOAL_RANGE) {
                    const [hx, hy] = hubOf(B.alliance);
                    const vx = hx - bx, vy = hy - by, vv = vx * vx + vy * vy;
                    if (vv > 1) {
                        const s = Math.max(0, Math.min(1, ((x - bx) * vx + (y - by) * vy) / vv));
                        if (s > 0.05 && Math.hypot(x - bx - s * vx, y - by - s * vy) < DF_GOAL_W) goalHit = B.team;
                    }
                }
            }
            if (dOpp < Infinity) { c.nearOppN++; if (dOpp < DF_NEAR) c.nearOpp++; }
            let dAlly = Infinity;
            for (const B of ally) {
                if (Number.isNaN(B.X[i])) continue;
                dAlly = Math.min(dAlly, Math.hypot(x - B.X[i], y - B.Y[i]));
            }
            if (dAlly < Infinity) { c.nearAllyN++; if (dAlly < DF_NEAR) c.nearAlly++; }
            if (goalHit) c.goal++;
            // A defensive moment: away from its own zone, and either goal-side or close.
            const engaged = z !== 0 && (goalHit || dOpp < DF_NEAR);
            if (engaged) {
                run ||= { i, with: {} };
                const who = goalHit || nearest;
                run.with[who] = (run.with[who] || 0) + 1;
            } else close(i);
        }
        close(n);
        // Lateral mirroring at a distance (experimental): its y follows an opponent's y.
        for (let wI = i0; wI + DF_MIR_WIN <= n; wI += DF_MIR_STEP) {
            c.mirWin++;
            const ay = A.Y.subarray(wI, wI + DF_MIR_WIN), ax = A.X.subarray(wI, wI + DF_MIR_WIN);
            if (ay.some(Number.isNaN)) continue;
            for (const B of opp) {
                const by = B.Y.subarray(wI, wI + DF_MIR_WIN), bx = B.X.subarray(wI, wI + DF_MIR_WIN);
                if (by.some(Number.isNaN)) continue;
                let m = 0, s = 0;
                const d = [];
                for (let k = 0; k < by.length; k++) { m += by[k]; d.push(Math.hypot(ax[k] - bx[k], ay[k] - by[k])); }
                m /= by.length;
                for (let k = 0; k < by.length; k++) s += (by[k] - m) ** 2;
                d.sort((p, q) => p - q);
                const med = d[d.length >> 1];
                if (Math.sqrt(s / by.length) < 0.4 || med < 1.5 || med > 8) continue;
                if (_dfCorr(ay, by) >= 0.7) { c.mirHit++; c.mirWith[B.team] = (c.mirWith[B.team] || 0) + 1; break; }
            }
        }
        out[A.team] = { ...c, span, key: doc.match?.key || doc.key };
    }
    return out;
}

// Every tracked match of the event -> per team aggregates.
export function defenseTeams(docs) {
    const T = {};
    for (const doc of docs) {
        let per;
        try { per = defenseMatch(doc); } catch { continue; }
        for (const [team, c] of Object.entries(per)) {
            if (c.seen < DF_MIN_SEEN * c.span) continue;
            const t = (T[team] ||= { team, matches: 0, seen: 0, zone: [0, 0, 0], oppZone: 0, goal: 0, nearOpp: 0, nearOppN: 0,
                                     nearAlly: 0, nearAllyN: 0, shadow: {}, mirWin: 0, mirHit: 0, mirWith: {}, moments: [] });
            t.matches++;
            for (let z = 0; z < 3; z++) t.zone[z] += c.zone[z];
            for (const k of ['seen', 'oppZone', 'goal', 'nearOpp', 'nearOppN', 'nearAlly', 'nearAllyN', 'mirWin', 'mirHit']) t[k] += c[k];
            for (const [o, v] of Object.entries(c.shadow)) t.shadow[o] = (t.shadow[o] || 0) + v;
            for (const [o, v] of Object.entries(c.mirWith)) t.mirWith[o] = (t.mirWith[o] || 0) + v;
            for (const m of c.moments) t.moments.push({ ...m, key: c.key, doc });
        }
    }
    const list = Object.values(T).map(t => ({
        team: t.team, matches: t.matches,
        ownZone: t.zone[0] / t.seen, neutral: t.zone[1] / t.seen,
        oppZone: t.oppZone / t.seen, goal: t.goal / t.seen,
        nearOpp: t.nearOppN ? t.nearOpp / t.nearOppN : null,
        nearAlly: t.nearAllyN ? t.nearAlly / t.nearAllyN : null,
        // most-shadowed opponent: seconds within DF_NEAR, per match it was tracked in
        shadowTop: Object.entries(t.shadow).sort((a, b) => b[1] - a[1])[0] || null,
        shadowS: Object.values(t.shadow).reduce((s, v) => s + v, 0) * DF_DT / t.matches,
        mirror: t.mirWin ? t.mirHit / t.mirWin : null,
        mirrorTop: Object.entries(t.mirWith).sort((a, b) => b[1] - a[1])[0] || null,
        moments: t.moments.sort((a, b) => b.dur - a.dur),
    }));
    // Defense score: opposing-zone and goal-side time, z-scored across the event, averaged,
    // then shown as a 0-100 rank so it reads without knowing the scale.
    const z = (k) => {
        const v = list.map(r => r[k]), m = v.reduce((s, x) => s + x, 0) / (v.length || 1);
        const sd = Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / (v.length || 1)) || 1;
        return (x) => (x - m) / sd;
    };
    const zo = z('oppZone'), zg = z('goal');
    list.forEach(r => { r.raw = (zo(r.oppZone) + zg(r.goal)) / 2; });
    const order = [...list].sort((a, b) => a.raw - b.raw);
    order.forEach((r, i) => { r.score = list.length > 1 ? Math.round(100 * i / (list.length - 1)) : 50; });
    return list;
}
