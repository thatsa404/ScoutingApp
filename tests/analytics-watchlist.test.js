// Characterization tests for the watch list prediction engine. These pin today's
// behaviour (moved verbatim out of main.js) so later refactors can't drift silently;
// they are not a spec. Monte Carlo functions run under a seeded Math.random.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getGameConfig } from '../games/registry.js';
import { state } from '../src/core/state.js';
import {
    getEffectiveThresholds, wlAlliancePredictedScore, wlAllianceSigmaRel, wlBuildDiffPool,
    wlBuildRelPool, wlCollectResiduals, wlComputeActualRP, wlComputeFuelOPR, wlComputeImpact,
    wlEventAvgOPR, wlGaussian, wlHistoricalRPRate, wlPredictedContribution, wlSample,
    wlSimulateMatch, wlSimulateStandings, wlStd, wlTeamFusionStats,
} from '../src/analytics/watchlist.js';
import { isQual, loadArchive } from './fixtures.js';

const NECMP = '2026necmp1_full_archive.json';

// Small deterministic PRNG (mulberry32) for stubbing Math.random.
function mulberry32(seed) {
    let s = seed;
    return function () {
        s = (s + 0x6D2B79F5) | 0;
        let t = Math.imul(s ^ (s >>> 15), 1 | s);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
const seedRandom = seed => vi.spyOn(Math, 'random').mockImplementation(mulberry32(seed));
const fixedRandom = (...vals) => {
    let i = 0;
    return vi.spyOn(Math, 'random').mockImplementation(() => vals[i++ % vals.length]);
};

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

describe('wlStd', () => {
    it('is the sample (N-1) standard deviation', () => {
        expect(wlStd([2, 4, 4, 4, 5, 5, 7, 9])).toBeCloseTo(Math.sqrt(32 / 7), 12);
        expect(wlStd([1, 3])).toBeCloseTo(Math.SQRT2, 12);
        expect(wlStd([5, 5, 5])).toBe(0);
    });
    it('is Infinity for fewer than two values', () => {
        expect(wlStd([])).toBe(Infinity);
        expect(wlStd([3])).toBe(Infinity);
    });
});

describe('wlEventAvgOPR', () => {
    it('averages positive, non-null OPRs only', () => {
        expect(wlEventAvgOPR({ 1: { opr: 10 }, 2: { opr: 20 }, 3: { opr: 0 }, 4: { opr: -5 }, 5: { opr: null }, 6: {} }))
            .toBe(15);
    });
    it('falls back to 30 when no team has a usable OPR', () => {
        expect(wlEventAvgOPR({})).toBe(30);
        expect(wlEventAvgOPR({ 1: { opr: 0 } })).toBe(30);
    });
});

describe('getEffectiveThresholds', () => {
    const cfg = getGameConfig('2026necmp1');

    it('returns the game config defaults without saved overrides', () => {
        vi.stubGlobal('localStorage', { getItem: () => null });
        const th = getEffectiveThresholds(cfg, '2026test');
        expect(th.map(r => [r.rpField, r.threshold])).toEqual([
            ['energizedAchieved', 190], ['superchargedAchieved', 360],
        ]);
        expect(th[0]).not.toBe(cfg.rpThresholds[0]); // copies, not the config objects
    });
    it('applies per-event overrides from localStorage, coercing to Number', () => {
        const getItem = vi.fn(() => JSON.stringify({ energizedAchieved: '150' }));
        vi.stubGlobal('localStorage', { getItem });
        const th = getEffectiveThresholds(cfg, '2026test');
        expect(getItem).toHaveBeenCalledWith('rpThresholds_2026test');
        expect(th[0].threshold).toBe(150);
        expect(th[1].threshold).toBe(360);
        expect(cfg.rpThresholds[0].threshold).toBe(190); // config untouched
    });
    it('ignores corrupt saved JSON and a missing localStorage', () => {
        vi.stubGlobal('localStorage', { getItem: () => '{not json' });
        expect(getEffectiveThresholds(cfg, 'x')[0].threshold).toBe(190);
        vi.stubGlobal('localStorage', undefined);
        expect(getEffectiveThresholds(cfg, 'x')[0].threshold).toBe(190);
    });
    it('returns [] for a missing config or one without rpThresholds', () => {
        vi.stubGlobal('localStorage', { getItem: () => null });
        expect(getEffectiveThresholds(null, 'x')).toEqual([]);
        expect(getEffectiveThresholds({}, 'x')).toEqual([]);
    });
});

describe('wlTeamFusionStats / wlPredictedContribution', () => {
    const tbaMap = {
        1: { opr: 50 },
        2: { opr: 40, adjustedOPR: 35, ignoredMatchKeys: ['k_qm1'] },
        4: { opr: 20 },
    };
    const teamsMap = {
        1: { currentEPA: 60, matchCount: 4, epa: { total_points: { sd: 10 } } },
        2: { currentEPA: 45 },
        3: { currentEPA: 25 },
    };

    it('uses pure EPA when OPR has no measured precision (oprSigmaRel = Infinity)', () => {
        const s = wlTeamFusionStats('1', tbaMap, teamsMap, Infinity);
        expect(s.tn).toBe(1);
        expect(s.sigmaEpaEst).toBe(5);              // 10 / √4
        expect(s.sigmaEpaGen).toBeCloseTo(7.2, 12); // 12% of 60
        expect(s.sigmaEpa).toBeCloseTo(Math.sqrt(25 + 51.84), 12);
        expect(s.sigmaOpr).toBe(Infinity);
        expect(s.fused).toBe(60);
        expect(s.oprWeightPct).toBe(0);
    });
    it('inverse-variance fuses EPA and OPR when OPR precision is known', () => {
        const s = wlTeamFusionStats(1, tbaMap, teamsMap, 0.2);
        const wE = 1 / (25 + 51.84), wO = 1 / 100;
        expect(s.sigmaOpr).toBeCloseTo(10, 12);
        expect(s.fused).toBeCloseTo((wE * 60 + wO * 50) / (wE + wO), 12);
        expect(s.oprWeightPct).toBeCloseTo(wO / (wE + wO) * 100, 12);
        expect(s.fused).toBeGreaterThan(50);
        expect(s.fused).toBeLessThan(60);
    });
    it('adjusted OPR always wins for teams with ignored matches', () => {
        const s = wlTeamFusionStats(2, tbaMap, teamsMap, 0.2);
        expect(s.hasAdj).toBe(true);
        expect(s.opr).toBe(35);
        expect(s.fused).toBe(35);
        expect(s.oprWeightPct).toBe(100);
    });
    it('EPA-only and OPR-only teams use what they have', () => {
        expect(wlTeamFusionStats(3, tbaMap, teamsMap, 0.2)).toMatchObject({ fused: 25, oprWeightPct: 0 });
        expect(wlTeamFusionStats(4, tbaMap, teamsMap, 0.2)).toMatchObject({ fused: 20, oprWeightPct: 100 });
    });
    it('EPA without an sd uses 15% of |EPA| for the estimation sd', () => {
        const s = wlTeamFusionStats(3, tbaMap, teamsMap, Infinity);
        expect(s.sigmaEpaEst).toBeCloseTo(3.75, 12);
    });
    it('unknown team: fused null, and the contribution falls back to the event average', () => {
        expect(wlTeamFusionStats(99, tbaMap, teamsMap, 0.2)).toMatchObject({ fused: null, oprWeightPct: null });
        expect(wlPredictedContribution(99, tbaMap, teamsMap, 33)).toBe(33);
    });
    it('wlAlliancePredictedScore sums contributions (missing teams → avg, null list → 0)', () => {
        expect(wlAlliancePredictedScore(['1', '3', '99'], tbaMap, teamsMap, 33)).toBe(60 + 25 + 33);
        expect(wlAlliancePredictedScore(null, tbaMap, teamsMap, 33)).toBe(0);
    });
});

describe('wlAllianceSigmaRel', () => {
    const teamsMap = {
        1: { epa: { total_points: { sd: 3 } } },
        2: { epa: { total_points: { sd: 4 } } },
        3: {},
    };
    it('is √(Σ sd²) / predicted over teams that have an sd', () => {
        expect(wlAllianceSigmaRel(['1', '2', '3'], teamsMap, 50)).toBeCloseTo(0.1, 12);
    });
    it('falls back to a flat 18% with no sds or a non-positive prediction', () => {
        expect(wlAllianceSigmaRel(['3'], teamsMap, 50)).toBe(0.18);
        expect(wlAllianceSigmaRel(['1'], teamsMap, 0)).toBe(0.18);
        expect(wlAllianceSigmaRel(null, teamsMap, 50)).toBe(0.18);
    });
});

describe('wlGaussian / wlSample', () => {
    it('wlGaussian is Box-Muller on two Math.random draws', () => {
        fixedRandom(Math.exp(-0.5), 0);           // √(-2·ln e^-0.5) · cos 0 = 1
        expect(wlGaussian()).toBeCloseTo(1, 12);
        fixedRandom(Math.exp(-2), 0.5);           // 2 · cos π = -2
        expect(wlGaussian()).toBeCloseTo(-2, 12);
    });
    it('wlGaussian has mean ≈ 0 and sd ≈ 1 under a seeded PRNG', () => {
        seedRandom(7);
        const xs = Array.from({ length: 20000 }, wlGaussian);
        const mean = xs.reduce((s, v) => s + v, 0) / xs.length;
        expect(Math.abs(mean)).toBeLessThan(0.03);
        expect(wlStd(xs)).toBeCloseTo(1, 1);
    });
    it('wlSample indexes by floor(random · length)', () => {
        fixedRandom(0, 0.5, 0.9999);
        expect([wlSample(['a', 'b', 'c']), wlSample(['a', 'b', 'c']), wlSample(['a', 'b', 'c'])])
            .toEqual(['a', 'b', 'c']);
        expect(wlSample([])).toBeUndefined();
    });
});

describe('wlBuildRelPool / wlBuildDiffPool', () => {
    const teamsMap = { 1: { epa: { total_points: { sd: 6 } } }, 2: { epa: { total_points: { sd: 8 } } } };
    it('append 500 Gaussian prior draws after the empirical residuals', () => {
        fixedRandom(Math.exp(-0.5), 0);           // every Gaussian draw = 1
        const rel = wlBuildRelPool([0.1, -0.2], ['1', '2'], teamsMap, 100);
        expect(rel).toHaveLength(502);
        expect(rel.slice(0, 2)).toEqual([0.1, -0.2]);
        expect(rel[2]).toBeCloseTo(0.1, 12);      // √(36+64)/100
        const diff = wlBuildDiffPool([5], ['1'], ['2'], teamsMap, 60, 80);
        expect(diff).toHaveLength(501);
        expect(diff[0]).toBe(5);
        expect(diff[1]).toBeCloseTo(10, 12);      // √(6² + 8²)
    });
});

describe('wlCollectResiduals', () => {
    const tbaMap = { 1: { opr: 10 }, 2: { opr: 10 } };
    const teamsMap = { 1: { currentEPA: 20 }, 2: { currentEPA: 30 } };
    it('uses pure EPA until two residuals exist, and skips unplayed matches', () => {
        const matches = [
            { red: ['1'], blue: ['2'], redScore: 25, blueScore: 27 },
            { red: ['1'], blue: ['2'], redScore: -1, blueScore: -1 },
            { red: ['1'], blue: ['2'] },
        ];
        const { relResiduals, diffResiduals } = wlCollectResiduals(matches, tbaMap, teamsMap);
        expect(relResiduals).toEqual([0.25, -0.1]);  // (25-20)/20, (27-30)/30
        expect(diffResiduals).toEqual([8]);          // (25-27) - (20-30)
    });
    it('returns empty arrays for no matches', () => {
        expect(wlCollectResiduals([], tbaMap, teamsMap)).toEqual({ relResiduals: [], diffResiduals: [] });
    });
});

describe('wlHistoricalRPRate', () => {
    const played = [
        { red: ['1', '2', '3'], blue: ['4', '5', '6'], redScore: 10, blueScore: 5,
          redBreakdown: { bonus: true }, blueBreakdown: { bonus: false } },
        { red: ['1', '4', '5'], blue: ['2', '3', '6'], redScore: 10, blueScore: 5,
          redBreakdown: { bonus: false }, blueBreakdown: { bonus: true } },
        { red: ['1', '2', '3'], blue: ['4', '5', '6'], redScore: -1, blueScore: -1,
          redBreakdown: { bonus: true }, blueBreakdown: { bonus: true } },
    ];
    it('returns the best per-team hit rate among the alliance (optimistic max)', () => {
        expect(wlHistoricalRPRate(['1', '4', '6'], 'bonus', played)).toBe(0.5);
        expect(wlHistoricalRPRate([2], 'bonus', played)).toBe(1);   // numbers are matched as strings
        expect(wlHistoricalRPRate(['4', '5'], 'bonus', played)).toBe(0);
    });
    it('defaults to 0.5 when no team has played', () => {
        expect(wlHistoricalRPRate(['99'], 'bonus', played)).toBe(0.5);
        expect(wlHistoricalRPRate(null, 'bonus', played)).toBe(0.5);
    });
});

describe('wlComputeActualRP', () => {
    it('prefers breakdown rp, else 3/1/0 from the score; skips unplayed', () => {
        const rp = wlComputeActualRP([
            { red: ['1', '2'], blue: ['3', '4'], redScore: 50, blueScore: 40,
              redBreakdown: { rp: 5 }, blueBreakdown: { rp: 1 } },
            { red: ['1', '3'], blue: ['2', '4'], redScore: 30, blueScore: 30 },
            { red: [2, '3'], blue: ['1', '4'], redScore: 10, blueScore: 20 },
            { red: ['1', '2'], blue: ['3', '4'], redScore: -1, blueScore: -1 },
        ]);
        expect(rp).toEqual({ 1: 5 + 1 + 3, 2: 5 + 1 + 0, 3: 1 + 1 + 0, 4: 1 + 1 + 3 });
    });
    it('reproduces the sum of TBA rp over real 2026 quals', () => {
        const quals = loadArchive(NECMP).matches.filter(isQual);
        const rp = wlComputeActualRP(quals);
        const expected = {};
        for (const m of quals) {
            for (const tn of m.red) expected[tn] = (expected[tn] ?? 0) + m.redBreakdown.rp;
            for (const tn of m.blue) expected[tn] = (expected[tn] ?? 0) + m.blueBreakdown.rp;
        }
        expect(rp).toEqual(expected);
        expect(Object.keys(rp)).toHaveLength(50);
    });
});

describe('wlComputeFuelOPR', () => {
    const cfg = { componentScores: bd => ({ fuel: bd?.fuel ?? null }) };
    const mk = (red, blue, rf, bf) => ({ red, blue, redScore: 1, blueScore: 1,
        redBreakdown: { fuel: rf }, blueBreakdown: { fuel: bf } });

    it('returns null without componentScores or with fewer than two usable matches', () => {
        expect(wlComputeFuelOPR([mk(['1'], ['2'], 1, 1)], [1, 2], 'fuel', {})).toBeNull();
        expect(wlComputeFuelOPR([mk(['1'], ['2'], 1, 1), mk(['1'], ['2'], null, 3)], [1, 2], 'fuel', cfg)).toBeNull();
    });
    it('solves exactly on a determined system', () => {
        // Teams 1,2,3 with true fuel 10, 20, 30.
        const ms = [mk(['1', '2'], ['3'], 30, 30), mk(['1', '3'], ['2'], 40, 20), mk(['2', '3'], ['1'], 50, 10)];
        const opr = wlComputeFuelOPR(ms, [1, 2, 3], 'fuel', cfg);
        expect(opr.map(v => +v.toFixed(9))).toEqual([10, 20, 30]);
    });
    it('re-expands a reduced solve onto allTeamNums, zero-filling unseen teams', () => {
        const ms = [mk(['1', '2'], ['3'], 30, 30), mk(['1', '3'], ['2'], 40, 20), mk(['2', '3'], ['1'], 50, 10)];
        const opr = wlComputeFuelOPR(ms, [9, 1, 2, 3, 8], 'fuel', cfg);
        expect(opr).toHaveLength(5);
        expect(opr[0]).toBe(0);
        expect(opr[4]).toBe(0);
        expect(opr.slice(1, 4).map(v => +v.toFixed(9))).toEqual([10, 20, 30]);
    });
});

// ---------------------------------------------------------------------------
// Simulation: synthetic event
// ---------------------------------------------------------------------------

const SYN_TBA = { 1: { opr: 80 }, 2: { opr: 70 }, 3: { opr: 60 }, 4: { opr: 20 }, 5: { opr: 15 }, 6: { opr: 10 } };
const SYN_TEAMS = Object.fromEntries(Object.entries(SYN_TBA).map(([tn, t]) =>
    [tn, { currentEPA: t.opr, matchCount: 10, epa: { total_points: { sd: 0.2 * t.opr } } }]));
const SYN_TH = [
    { rpField: 'bigScore', scoreComponent: 'fuel', threshold: 100 },
    { rpField: 'climb', threshold: null },
];
const SYN_PLAYED = [
    { key: 's_qm1', red: ['1', '2', '3'], blue: ['4', '5', '6'], redScore: 205, blueScore: 50,
      redBreakdown: { climb: true }, blueBreakdown: { climb: false } },
    { key: 's_qm2', red: ['1', '5', '6'], blue: ['2', '3', '4'], redScore: 100, blueScore: 150,
      redBreakdown: { climb: true }, blueBreakdown: { climb: false } },
];
const STRONG = { key: 's_qm3', red: ['1', '2', '3'], blue: ['4', '5', '6'] };
const ALL6 = [1, 2, 3, 4, 5, 6];

function simStrong(N = 500, match = STRONG) {
    return wlSimulateMatch(match, SYN_TBA, SYN_TEAMS, ALL6, [], [], {}, SYN_TH, SYN_PLAYED, {}, N);
}

describe('wlSimulateMatch (synthetic)', () => {
    let beta;
    beforeEach(() => { beta = state.wlCalibrationBeta; });
    afterEach(() => { state.wlCalibrationBeta = beta; });

    it('defaults state.wlCalibrationBeta to 0.982', () => {
        expect(beta).toBe(0.982);
    });

    it('returns probabilities that sum to 1 and favour the stronger alliance', () => {
        seedRandom(1);
        const r = simStrong();
        expect(r.redPredicted).toBe(210);
        expect(r.bluePredicted).toBe(45);
        expect(r.redProb + r.tieProb + r.blueProb).toBeCloseTo(1, 12);
        for (const p of [r.redProb, r.tieProb, r.blueProb]) {
            expect(p).toBeGreaterThanOrEqual(0);
            expect(p).toBeLessThanOrEqual(1);
        }
        expect(r.redProb).toBeGreaterThan(0.9);
        expect(r.redProb).toBeGreaterThan(r.blueProb);
    });

    // Regression: a near-zero margin used to count as a red win when positive but a tie
    // when negative, so an even match favoured red by the tie probability.
    it('treats an even match evenly (ties do not lean red)', () => {
        const even = Object.fromEntries(ALL6.map(tn => [tn, { opr: 50 }]));
        const evenTeams = Object.fromEntries(ALL6.map(tn =>
            [tn, { currentEPA: 50, matchCount: 10, epa: { total_points: { sd: 1 } } }]));
        // One run's 500-sample noise pool has a random median offset (about +/-0.05 in
        // red - blue, either sign), so average over seeds: noise cancels, a bias doesn't.
        // Old code: about +0.06 here. Fixed: about 0.
        let lean = 0, ties = 0;
        const SEEDS = 40;
        for (let seed = 1; seed <= SEEDS; seed++) {
            seedRandom(seed);
            const r = wlSimulateMatch(STRONG, even, evenTeams, ALL6, [], [], {}, [], [], {}, 2000);
            expect(r.redPredicted).toBe(r.bluePredicted);
            lean += (r.redProb - r.blueProb) / SEEDS;
            ties += r.tieProb / SEEDS;
        }
        expect(ties).toBeGreaterThan(0.01);                         // enough mass near 0 to matter
        expect(Math.abs(lean)).toBeLessThan(0.02);
    });

    it('is symmetric when the alliances are swapped', () => {
        seedRandom(1);
        const a = simStrong();
        seedRandom(1);
        const b = simStrong(500, { key: 's_qm3', red: STRONG.blue, blue: STRONG.red });
        expect(b.redPredicted).toBe(a.bluePredicted);
        expect(b.blueProb).toBeGreaterThan(0.9);
    });

    it('threshold RPs: no fuel OPR and no fuelEPAKey → 40% of predicted score vs threshold', () => {
        seedRandom(1);
        const r = simStrong();
        // red fuel ≈ 84 (40% of 210) vs threshold 100; blue ≈ 18 never gets there.
        expect(r.rpProbs.red.bigScore).toBeGreaterThan(0);
        expect(r.rpProbs.red.bigScore).toBeLessThan(0.5);
        expect(r.rpProbs.blue.bigScore).toBe(0);
    });

    it('binary RPs use the historical rate, not sampling', () => {
        seedRandom(1);
        const r = simStrong();
        // Team 1 climbed in both of its red appearances → 1; teams 4/5/6: 5 & 6 climbed once of 2.
        expect(r.rpProbs.red.climb).toBe(1);
        expect(r.rpProbs.blue.climb).toBe(0.5);
    });

    it('uses a valid fuel OPR array, clipping negatives to 0', () => {
        seedRandom(3);
        const fuel = [100, 50, -40, 0, 0, 0];   // red fuel = 150, blue = 0
        const r = wlSimulateMatch(STRONG, SYN_TBA, SYN_TEAMS, ALL6, [], [], {}, SYN_TH, SYN_PLAYED, { fuel }, 500);
        expect(r.rpProbs.red.bigScore).toBeGreaterThan(0.9);
        expect(r.rpProbs.blue.bigScore).toBe(0);
    });

    it('ignores an all-near-zero fuel OPR array and falls through to fuelEPAKey', () => {
        seedRandom(3);
        const th = [{ rpField: 'bigScore', scoreComponent: 'fuel', threshold: 100, fuelEPAKey: 'f' }];
        const teams = { ...SYN_TEAMS, 4: { ...SYN_TEAMS[4], epa: { ...SYN_TEAMS[4].epa, breakdown: { f: 300 } } } };
        const r = wlSimulateMatch(STRONG, SYN_TBA, teams, ALL6, [], [], {}, th, [], { fuel: [0.5, 0, 0, 0, 0, 0] }, 500);
        // Blue has team 4's 300 EPA fuel; red has no breakdown → 0.
        expect(r.rpProbs.blue.bigScore).toBeGreaterThan(0.9);
        expect(r.rpProbs.red.bigScore).toBe(0);
    });

    it('pins exact output for seed 1', () => {
        seedRandom(1);
        const r = simStrong();
        expect(r.redProb).toBeCloseTo(PIN_SYN.redProb, 12);
        expect(r.tieProb).toBeCloseTo(PIN_SYN.tieProb, 12);
        expect(r.blueProb).toBeCloseTo(PIN_SYN.blueProb, 12);
        expect(r.rpProbs).toEqual(PIN_SYN.rpProbs);
    });

    it('wlCalibrationBeta < 1 shrinks win probabilities toward 0.5; 1 leaves them raw', () => {
        state.wlCalibrationBeta = 1;
        seedRandom(5);
        const raw = simStrong();
        state.wlCalibrationBeta = 0.5;
        seedRandom(5);
        const shrunk = simStrong();
        expect(Math.abs(shrunk.redProb - 0.5)).toBeLessThan(Math.abs(raw.redProb - 0.5));
        expect(shrunk.redProb).toBeLessThan(raw.redProb);
        expect(shrunk.blueProb).toBeGreaterThan(raw.blueProb);
        expect(shrunk.redProb + shrunk.tieProb + shrunk.blueProb).toBeCloseTo(1, 12);
        // Same seed → identical RP probabilities; beta only touches win/tie/loss.
        expect(shrunk.rpProbs).toEqual(raw.rpProbs);
        // With no ties, calibrated red = 0.5 + β(raw − 0.5).
        if (raw.tieProb === 0) expect(shrunk.redProb).toBeCloseTo(0.5 + 0.5 * (raw.redProb - 0.5), 12);
        state.wlCalibrationBeta = 0;
        seedRandom(5);
        const flat = simStrong();
        expect(flat.redProb).toBeCloseTo(flat.blueProb, 12);
    });
});

// Values captured from the current implementation (characterization).
// Raw red win rate is 500/500; β = 0.982 gives 0.5 + 0.982·0.5 = 0.991.
const PIN_SYN = {
    redProb: 0.991, tieProb: 0, blueProb: 0.009,
    rpProbs: { red: { bigScore: 0.054, climb: 1 }, blue: { bigScore: 0, climb: 0.5 } },
};

// ---------------------------------------------------------------------------
// Standings and impact
// ---------------------------------------------------------------------------

const TH1 = [{ rpField: 'bonus', threshold: 1 }];
const pred = (redProb, tieProb, rb = 0, bb = 0) =>
    ({ redProb, tieProb, blueProb: 1 - redProb - tieProb, rpProbs: { red: { bonus: rb }, blue: { bonus: bb } } });

describe('wlSimulateStandings', () => {
    const unplayed = [
        { key: 'u1', red: ['1', '2'], blue: ['3', '4'] },
        { key: 'u2', red: ['1', '3'], blue: ['2', '4'] },
        { key: 'u3', red: ['9'], blue: ['8'] },         // no prediction → skipped
    ];
    const preds = { u1: pred(0.8, 0.1, 0.5, 0.2), u2: pred(0.6, 0, 1, 0) };

    it('computes meanRP analytically from expected win and bonus RP', () => {
        seedRandom(11);
        const st = wlSimulateStandings({ 1: 2, 5: 7 }, unplayed, preds, TH1, 200);
        // team 1: 2 + (3·0.8+0.1+0.5) + (3·0.6+0+1) = 2 + 3.0 + 2.8
        expect(st['1'].meanRP).toBe(7.8);
        // team 4: blue in both: (3·0.1+0.1+0.2) + (3·0.4+0) = 0.6 + 1.2
        expect(st['4'].meanRP).toBe(1.8);
        expect(st['5'].meanRP).toBe(7);
        expect(st['8']).toBeUndefined();
    });

    it('rank stats are ordered and within [1, team count]', () => {
        seedRandom(11);
        const st = wlSimulateStandings({ 1: 2, 5: 7 }, unplayed, preds, TH1, 500);
        const n = Object.keys(st).length;
        expect(n).toBe(5);
        for (const s of Object.values(st)) {
            expect(s.p10).toBeLessThanOrEqual(s.mean);
            expect(s.mean).toBeLessThanOrEqual(s.p90);
            expect(s.p10).toBeGreaterThanOrEqual(1);
            expect(s.p90).toBeLessThanOrEqual(n);
            expect(s.meanRP).toBeGreaterThanOrEqual(0);
        }
        // Team 1 is the strongest; team 4 the weakest.
        expect(st['1'].mean).toBeLessThan(st['4'].mean);
    });

    it('with no unplayed matches ranks follow baseRP (ties keep insertion order)', () => {
        const st = wlSimulateStandings({ 10: 5, 11: 9, 12: 5 }, [], {}, TH1, 10);
        expect(st).toEqual({
            10: { mean: 2, p10: 2, p90: 2, meanRP: 5 },
            11: { mean: 1, p10: 1, p90: 1, meanRP: 9 },
            12: { mean: 3, p10: 3, p90: 3, meanRP: 5 },
        });
    });

    it('certain outcomes give deterministic ranks', () => {
        seedRandom(2);
        const st = wlSimulateStandings({}, [{ key: 'c', red: ['1'], blue: ['2'] }], { c: pred(1, 0, 1, 0) }, TH1, 50);
        expect(st['1']).toEqual({ mean: 1, p10: 1, p90: 1, meanRP: 4 });
        expect(st['2']).toEqual({ mean: 2, p10: 2, p90: 2, meanRP: 0 });
    });
});

describe('wlComputeImpact', () => {
    it('measures the rank swing of forcing a match outcome', () => {
        // Team 1 vs team 2 decides who finishes first; nothing else is random.
        const unplayed = [{ key: 'x', red: ['1'], blue: ['2'] }];
        const preds = { x: pred(0.5, 0) };
        seedRandom(4);
        const r = wlComputeImpact('1', 1.5, 'x', unplayed, preds, { 1: 0, 2: 0 }, [], 20);
        expect(r).toEqual({ impact: 0.5, rankIfRedWins: 1, rankIfBlueWins: 2 });
    });
    it('a team not in the standings is ranked last + 1', () => {
        seedRandom(4);
        const r = wlComputeImpact('77', 0, 'x', [{ key: 'x', red: ['1'], blue: ['2'] }], { x: pred(0.5, 0) }, {}, [], 5);
        expect(r).toEqual({ impact: 3, rankIfRedWins: 3, rankIfBlueWins: 3 });
    });
    it('impact is the larger of the two deltas from the baseline', () => {
        seedRandom(9);
        const unplayed = [
            { key: 'a', red: ['1', '2'], blue: ['3', '4'] },
            { key: 'b', red: ['1', '3'], blue: ['2', '4'] },
        ];
        const preds = { a: pred(0.5, 0.1, 0.3, 0.3), b: pred(0.4, 0, 0.2, 0.6) };
        const r = wlComputeImpact('3', 2.5, 'a', unplayed, preds, {}, TH1, 300);
        expect(r.impact).toBeCloseTo(Math.max(Math.abs(2.5 - r.rankIfRedWins), Math.abs(2.5 - r.rankIfBlueWins)), 12);
        // Team 3 is blue in match 'a': a red win should hurt its rank.
        expect(r.rankIfRedWins).toBeGreaterThan(r.rankIfBlueWins);
    });
});

// ---------------------------------------------------------------------------
// Full pipeline on a real event (2026necmp1), assembled the way renderWatchList does
// ---------------------------------------------------------------------------

describe('watch list pipeline on 2026necmp1', () => {
    const archive = loadArchive(NECMP);
    const gameConfig = getGameConfig('2026necmp1');
    const quals = archive.matches.filter(isQual).sort((a, b) => a.matchNumber - b.matchNumber);
    const tbaMap = Object.fromEntries(archive.tbaTeams.map(t => [t.teamNumber, t]));
    // Archived team records store Statbotics data under `eventEPA`; the live db uses `epa`.
    const teamsMap = Object.fromEntries(archive.teams.map(t => [t.teamNumber, { ...t, epa: t.eventEPA }]));
    const allTeamNums = [...new Set(quals.flatMap(m => [...m.red, ...m.blue]).map(n => parseInt(n)))];
    const played = quals.filter(m => m.matchNumber <= 60);
    const unplayed = quals.filter(m => m.matchNumber > 60);

    let beta;
    beforeEach(() => {
        beta = state.wlCalibrationBeta;
        state.wlCalibrationBeta = 0.982;
        vi.stubGlobal('localStorage', { getItem: () => null });
    });
    afterEach(() => { state.wlCalibrationBeta = beta; });

    function run(seed) {
        seedRandom(seed);
        const th = getEffectiveThresholds(gameConfig, '2026necmp1');
        const { relResiduals, diffResiduals } = wlCollectResiduals(played, tbaMap, teamsMap);
        const fuelOPRCache = {};
        for (const rpt of th) {
            if (rpt.threshold != null && rpt.scoreComponent && !(rpt.scoreComponent in fuelOPRCache)) {
                fuelOPRCache[rpt.scoreComponent] = wlComputeFuelOPR(played, allTeamNums, rpt.scoreComponent, gameConfig);
            }
        }
        const preds = {};
        for (const m of unplayed) {
            preds[m.key] = wlSimulateMatch(m, tbaMap, teamsMap, allTeamNums, relResiduals, diffResiduals,
                gameConfig, th, played, fuelOPRCache);
        }
        const baseRP = wlComputeActualRP(played);
        const standings = wlSimulateStandings(baseRP, unplayed, preds, th, 200);
        return { th, relResiduals, diffResiduals, fuelOPRCache, preds, baseRP, standings };
    }

    it('has the expected shape of data', () => {
        expect(quals).toHaveLength(100);
        expect(played).toHaveLength(60);
        expect(allTeamNums).toHaveLength(50);
        expect(wlEventAvgOPR(tbaMap)).toBeCloseTo(113.0968, 4);
    });

    it('collects one rel residual per alliance and one diff residual per match', () => {
        const { relResiduals, diffResiduals, fuelOPRCache } = run(42);
        expect(relResiduals).toHaveLength(120);
        expect(diffResiduals).toHaveLength(60);
        expect(wlStd(relResiduals)).toBeCloseTo(0.200782, 5);
        expect(fuelOPRCache.allianceFuel).toHaveLength(50);
    });

    it('every prediction is a valid distribution', () => {
        const { preds, th } = run(42);
        expect(Object.keys(preds)).toHaveLength(40);
        for (const p of Object.values(preds)) {
            expect(p.redProb + p.tieProb + p.blueProb).toBeCloseTo(1, 12);
            for (const v of [p.redProb, p.tieProb, p.blueProb]) {
                expect(v).toBeGreaterThanOrEqual(0);
                expect(v).toBeLessThanOrEqual(1);
            }
            expect(p.redPredicted).toBeGreaterThan(0);
            for (const rpt of th) {
                for (const side of ['red', 'blue']) {
                    expect(p.rpProbs[side][rpt.rpField]).toBeGreaterThanOrEqual(0);
                    expect(p.rpProbs[side][rpt.rpField]).toBeLessThanOrEqual(1);
                }
            }
            // The harder Supercharged threshold is never likelier than Energized.
            expect(p.rpProbs.red.superchargedAchieved).toBeLessThanOrEqual(p.rpProbs.red.energizedAchieved);
            expect(p.rpProbs.blue.superchargedAchieved).toBeLessThanOrEqual(p.rpProbs.blue.energizedAchieved);
        }
    });

    it('bigger predicted margins mean more confident predictions on average', () => {
        const { preds } = run(42);
        const rows = Object.values(preds).map(p => ({
            margin: Math.abs(p.redPredicted - p.bluePredicted),
            conf: Math.abs(p.redProb - p.blueProb),
        })).sort((a, b) => a.margin - b.margin);
        const half = rows.length / 2;
        const avg = xs => xs.reduce((s, r) => s + r.conf, 0) / xs.length;
        expect(avg(rows.slice(half))).toBeGreaterThan(avg(rows.slice(0, half)));
    });

    it('standings: meanRP ≥ baseRP, ranks ordered and in range', () => {
        const { standings, baseRP } = run(42);
        expect(Object.keys(standings)).toHaveLength(50);
        for (const [tn, s] of Object.entries(standings)) {
            expect(s.meanRP).toBeGreaterThanOrEqual(+(baseRP[tn] ?? 0).toFixed(1));
            expect(s.p10).toBeLessThanOrEqual(s.p90);
            expect(s.mean).toBeGreaterThanOrEqual(s.p10);
            expect(s.mean).toBeLessThanOrEqual(s.p90);
            expect(s.p10).toBeGreaterThanOrEqual(1);
            expect(s.p90).toBeLessThanOrEqual(50);
        }
    });

    it('pins exact outputs for seed 42', () => {
        const { preds, standings } = run(42);
        const p = preds['2026necmp1_qm61'];
        expect(p.redPredicted).toBeCloseTo(PIN_NECMP.redPredicted, 9);
        expect(p.bluePredicted).toBeCloseTo(PIN_NECMP.bluePredicted, 9);
        expect(p.redProb).toBeCloseTo(PIN_NECMP.redProb, 12);
        expect(p.tieProb).toBeCloseTo(PIN_NECMP.tieProb, 12);
        expect(p.rpProbs).toEqual(PIN_NECMP.rpProbs);
        expect(standings['125']).toEqual(PIN_NECMP.standings125);
    });

    it('is reproducible for the same seed', () => {
        const a = run(42), b = run(42);
        expect(b.preds).toEqual(a.preds);
        expect(b.standings).toEqual(a.standings);
    });

    it('wlComputeImpact on a real match returns finite, consistent numbers', () => {
        const { preds, baseRP, standings, th } = run(42);
        seedRandom(8);
        const r = wlComputeImpact('125', standings['125'].mean, '2026necmp1_qm61', unplayed, preds, baseRP, th, 100);
        expect(Number.isFinite(r.impact)).toBe(true);
        expect(r.impact).toBeCloseTo(Math.max(
            Math.abs(standings['125'].mean - r.rankIfRedWins),
            Math.abs(standings['125'].mean - r.rankIfBlueWins)), 12);
        expect(r).toEqual(PIN_NECMP.impact125);
    });
});

const PIN_NECMP = {
    redPredicted: 276.25692814439515,
    bluePredicted: 269.50024010758113,
    redProb: 0.49210856818309073,
    tieProb: 0.003999712020734507,
    rpProbs: {
        red: { energizedAchieved: 0.98, superchargedAchieved: 0.026 },
        blue: { energizedAchieved: 0.894, superchargedAchieved: 0 },
    },
    standings125: { mean: 1.5, p10: 1, p90: 3, meanRP: 55.2 },
    impact125: { impact: 0.010000000000000009, rankIfRedWins: 1.5, rankIfBlueWins: 1.49 },
};
