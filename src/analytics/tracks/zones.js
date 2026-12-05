// Zone presence: where on the field each robot spends teleop (own / middle / far),
// split at the 2026 hub lines (ZN_HUB_LO/HI -- game-specific, see NEW_GAME_CHECKLIST).

import { AR_AUTO_S, _arMovingCount, autoWindowOf } from './auto-routines.js';

//
// How long a team spends in its own alliance zone, the neutral zone and the opposing
// alliance zone. The zones are split by the two hub lines (hub, bumps and trenches form
// one barrier across the field), x = 4.626 and 11.915 m in the 2026 AprilTag layout.
// Which end is "own" is read from each match: the side the alliance's robots start on.
//
// OCCLUSION AND FRAME LIMITS. A robot is seen ~72% of the match on necmp1; ~26% falls
// between two sightings and ~2% lies before the first or after the last. Counting only
// what is seen is BIASED, not just thinner: robots vanish behind the hubs and into the
// far corners, both inside alliance zones, so seen-only time under-counts those zones
// (necmp1: alliance zones 63% of gap time vs 55% of seen time). So gaps are filled with
// the straight line between the sightings either side -- measured by hiding stretches of
// real track: right zone 99% of the time for gaps up to 3 s, 96% to 12 s, 85% at 20 s --
// and filled time is shown apart from seen time, so a reader can tell the difference.
export const ZN_HUB_LO = 4.626, ZN_HUB_HI = 11.915;

export const ZN_DT = 0.2;

export const ZN_SEEN_GAP = 0.45;     // samples closer than this: continuously seen

export const ZN_LONG_GAP = 20;       // fills across longer gaps are shown as less certain

export const ZN_MATCH_S = 160;       // auto (20) + pause (3) + teleop, from first motion

export const ZN_TELEOP_FROM = 23;    // teleop starts after the auto pause

export const ZN_BIN_M = 0.5;         // heatmap cell

export const ZN_NAMES = ['Own zone', 'Neutral', 'Opposing zone'];

export const ZN_COLOURS = ['#22c55e', '#eab308', '#ef4444'];

// Which end each alliance starts at, from its robots in the first second of auto.
export function _znOwnLow(doc, on) {
    const by = {};
    for (const r of doc.robots || []) {
        const xs = (r.samples || []).filter(s => s.t >= on - 0.5 && s.t <= on + 1).map(s => s.x).sort((a, b) => a - b);
        if (xs.length) (by[r.alliance] ||= []).push(xs[Math.floor(xs.length / 2)]);
    }
    const L = doc.field?.sizeM?.[0] || 16.541, out = {};
    for (const [a, v] of Object.entries(by)) out[a] = v.reduce((s, x) => s + x, 0) / v.length < L / 2;
    if (out.red === undefined && out.blue !== undefined) out.red = !out.blue;
    if (out.blue === undefined && out.red !== undefined) out.blue = !out.red;
    if (out.red === undefined) { out.red = true; out.blue = false; }   // necmp1: 48/48
    return out;
}

export const _znZone = (x, ownLow) => x < ZN_HUB_LO ? (ownLow ? 0 : 2) : x > ZN_HUB_HI ? (ownLow ? 2 : 0) : 1;

// One team in one match: seconds per zone, split by how they are known, per phase.
// kinds: seen | gap (filled, <= ZN_LONG_GAP) | long (filled, longer) ; plus unknown.
export function zoneMatch(doc, team) {
    const r = (doc.robots || []).find(x => String(x.team) === String(team));
    if (!r) return null;
    const w = autoWindowOf(doc);
    // the pause check is about AUTO; for zones the first motion is a good enough start
    let on = w.on;
    if (on === undefined) {
        const { cnt, t0, step } = _arMovingCount(doc);
        const i = cnt.findIndex(c => c >= 2);
        on = i >= 0 ? t0 + i * step : 0;
    }
    const ownLow = _znOwnLow(doc, on)[r.alliance];
    const [FL, FW] = doc.field?.sizeM || [16.541, 8.069];
    const S = [...(r.samples || [])].sort((a, b) => a.t - b.t);
    const blank = () => ({ seen: [0, 0, 0], gap: [0, 0, 0], long: [0, 0, 0], unknown: 0 });
    const out = { key: doc.match?.key || doc.key, alliance: r.alliance, whole: blank(), auto: blank(), teleop: blank(), cells: [] };
    let j = 0;
    for (let t = on; t < on + ZN_MATCH_S; t += ZN_DT) {
        const rel = t - on;
        const phases = [out.whole, rel < AR_AUTO_S ? out.auto : rel >= ZN_TELEOP_FROM ? out.teleop : null].filter(Boolean);
        while (j < S.length && S[j].t < t - 1e-9) j++;
        let x = null, y = null, kind = null;
        if (j < S.length && Math.abs(S[j].t - t) < 1e-6) { x = S[j].x; y = S[j].y; kind = 'seen'; }
        else if (j > 0 && j < S.length) {
            const a = S[j - 1], b = S[j], gap = b.t - a.t, f = (t - a.t) / gap;
            x = a.x + f * (b.x - a.x); y = a.y + f * (b.y - a.y);
            kind = gap <= ZN_SEEN_GAP ? 'seen' : gap <= ZN_LONG_GAP ? 'gap' : 'long';
        }
        if (kind === null) { phases.forEach(p => { p.unknown += ZN_DT; }); continue; }
        const z = _znZone(x, ownLow);
        phases.forEach(p => { p[kind][z] += ZN_DT; });
        // heatmap in the team's own frame: own zone on the left (rotate when it is not)
        if (!ownLow) { x = FL - x; y = FW - y; }
        out.cells.push([x, y, kind === 'long' ? 0.5 : 1]);
    }
    return out;
}

export function zonePresence(docs, team) {
    const matches = docs.map(d => zoneMatch(d, team)).filter(Boolean);
    const sum = (ph) => {
        const t = { seen: [0, 0, 0], gap: [0, 0, 0], long: [0, 0, 0], unknown: 0 };
        for (const m of matches) {
            for (const k of ['seen', 'gap', 'long']) for (let z = 0; z < 3; z++) t[k][z] += m[ph][k][z];
            t.unknown += m[ph].unknown;
        }
        return t;
    };
    return { matches, whole: sum('whole'), auto: sum('auto'), teleop: sum('teleop') };
}

// Shares of KNOWN time (seen + filled), the headline numbers.
export function _znShares(p) {
    const known = [0, 1, 2].map(z => p.seen[z] + p.gap[z] + p.long[z]);
    const tot = known.reduce((s, x) => s + x, 0) || 1;
    return known.map(v => v / tot);
}
