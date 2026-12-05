// Characterization tests for the backtest statistics. Known-answer checks against
// textbook values, plus pinned outputs so a future refactor can't drift silently.

import { describe, expect, it } from 'vitest';
import {
    btChi2P, btHosmerLemeshow, btNormalCDF, btP2, btSpiegelhalter, btWilson,
} from '../src/analytics/calibration.js';

describe('btNormalCDF', () => {
    it('matches standard normal table values', () => {
        expect(btNormalCDF(0)).toBeCloseTo(0.5, 6);
        expect(btNormalCDF(1)).toBeCloseTo(0.841345, 6);
        expect(btNormalCDF(1.96)).toBeCloseTo(0.975, 5);
        expect(btNormalCDF(-1.96)).toBeCloseTo(0.025, 5);
        expect(btNormalCDF(-3)).toBeCloseTo(0.0013499, 6);
    });
    it('is symmetric: Φ(z) + Φ(−z) = 1', () => {
        for (const z of [0.3, 1, 2.2, 4]) {
            expect(btNormalCDF(z) + btNormalCDF(-z)).toBeCloseTo(1, 12);
        }
    });
    it('is monotone increasing', () => {
        let prev = -1;
        for (let z = -5; z <= 5; z += 0.25) {
            const v = btNormalCDF(z);
            expect(v).toBeGreaterThan(prev);
            prev = v;
        }
    });
    // A&S 26.2.17 is an approximation: Φ(0) is 3e-8 off, not exactly 0.5.
    it('pins the approximation error at 0', () => {
        expect(btNormalCDF(0)).toBe(0.5000000302177999);
    });
});

describe('btP2 (two-sided p-value)', () => {
    it('gives 0.05 at |z| = 1.96 and 0.01 at |z| = 2.5758', () => {
        expect(btP2(1.96)).toBeCloseTo(0.05, 4);
        expect(btP2(-1.96)).toBeCloseTo(0.05, 4);
        expect(btP2(-2.5758)).toBeCloseTo(0.01, 4);
    });
    it('is (almost) 1 at z = 0', () => {
        expect(btP2(0)).toBeCloseTo(1, 6);
    });
});

describe('btChi2P', () => {
    // Exact closed forms for whole-number df; 6-decimal critical values from standard tables.
    it('is 0.05 at the textbook 95% critical values, df 1 to 30', () => {
        const crit = { 1: 3.841459, 2: 5.991465, 3: 7.814728, 4: 9.487729, 5: 11.070498, 10: 18.307038, 30: 43.772972 };
        for (const [df, x] of Object.entries(crit)) expect(btChi2P(x, +df)).toBeCloseTo(0.05, 6);
    });
    it('is 0.5 at the median', () => {
        expect(btChi2P(3.356694, 4)).toBeCloseTo(0.5, 6);   // median of chi2(4)
    });
    // Regression: Wilson-Hilferty was used for every df and gave 0.0472 here.
    it('is exact for df = 1 and 2, which Hosmer-Lemeshow can use', () => {
        expect(btChi2P(3.841459, 1)).toBeCloseTo(0.05, 6);
        expect(btChi2P(2, 2)).toBeCloseTo(Math.exp(-1), 12);   // df 2: p = e^(-x/2)
    });
    it('underflows to 0, not NaN, for a huge statistic', () => {
        expect(btChi2P(1e6, 7)).toBe(0);
        expect(btChi2P(1e6, 8)).toBe(0);
    });
    it('falls back to Wilson-Hilferty for non-integer df', () => {
        expect(btChi2P(7.815, 3.0001)).toBeCloseTo(0.05, 2);
    });
    it('returns 1 for a non-positive statistic or df < 1', () => {
        expect(btChi2P(0, 5)).toBe(1);
        expect(btChi2P(-2, 5)).toBe(1);
        expect(btChi2P(5, 0)).toBe(1);
    });
    it('decreases as the statistic grows', () => {
        expect(btChi2P(2, 4)).toBeGreaterThan(btChi2P(6, 4));
        expect(btChi2P(6, 4)).toBeGreaterThan(btChi2P(20, 4));
    });
});

describe('btWilson', () => {
    it('returns [0, 1] for n = 0', () => {
        expect(btWilson(0, 0)).toEqual([0, 1]);
    });
    it('is symmetric around 0.5 for k = n/2', () => {
        const [lo, hi] = btWilson(5, 10);
        expect(lo).toBeCloseTo(0.236590, 5);
        expect(hi).toBeCloseTo(0.763410, 5);
        expect(lo + hi).toBeCloseTo(1, 12);
    });
    it('clamps to [0, 1] at the extremes but keeps a non-zero width', () => {
        const [lo0, hi0] = btWilson(0, 10);
        expect(lo0).toBe(0);
        expect(hi0).toBeCloseTo(0.277540, 5);
        const [lo1, hi1] = btWilson(10, 10);
        expect(lo1).toBeCloseTo(0.722460, 5);
        expect(hi1).toBe(1);
    });
    it('matches a published example (81/263)', () => {
        const [lo, hi] = btWilson(81, 263);
        expect(lo).toBeCloseTo(0.2553, 4);
        expect(hi).toBeCloseTo(0.3662, 4);
    });
    it('contains the point estimate and narrows with n', () => {
        const a = btWilson(3, 10), b = btWilson(30, 100);
        expect(a[0]).toBeLessThan(0.3); expect(a[1]).toBeGreaterThan(0.3);
        expect(b[1] - b[0]).toBeLessThan(a[1] - a[0]);
    });
});

// Build results where exactly round(p·n) of n predictions at probability p came true.
function resultsAt(pairs) {
    const out = [];
    for (const [p, n, k] of pairs) for (let i = 0; i < n; i++) out.push({ p, won: i < k });
    return out;
}

describe('btSpiegelhalter', () => {
    it('Z = 0 for perfectly calibrated predictions', () => {
        const r = btSpiegelhalter(resultsAt([[0.1, 10, 1], [0.3, 10, 3], [0.7, 10, 7], [0.9, 10, 9]]));
        expect(r.z).toBeCloseTo(0, 12);
        expect(r.p).toBeCloseTo(1, 6);
    });
    it('Z > 0 and tiny p when overconfident (probs too extreme)', () => {
        const r = btSpiegelhalter(resultsAt([[0.1, 10, 5], [0.9, 10, 5]]));
        expect(r.z).toBeCloseTo(5.962848, 5);
        expect(r.p).toBeLessThan(1e-8);
    });
    it('Z < 0 when underconfident (probs too conservative)', () => {
        const r = btSpiegelhalter(resultsAt([[0.4, 10, 1], [0.6, 10, 9]]));
        expect(r.z).toBeCloseTo(-2.738613, 5);
        expect(r.p).toBeCloseTo(0.006170, 5);
    });
    it('returns {z: 0, p: 1} when the denominator vanishes (all p = 0.5, or empty)', () => {
        expect(btSpiegelhalter([{ p: 0.5, won: true }, { p: 0.5, won: false }])).toEqual({ z: 0, p: 1 });
        expect(btSpiegelhalter([])).toEqual({ z: 0, p: 1 });
    });
});

describe('btHosmerLemeshow', () => {
    it('C = 0, p = 1 when every bin hits its expectation', () => {
        const r = btHosmerLemeshow([
            { count: 10, predicted: 2, actual: 2 },
            { count: 10, predicted: 5, actual: 5 },
            { count: 10, predicted: 8, actual: 8 },
            { count: 10, predicted: 3, actual: 3 },
        ]);
        expect(r).toEqual({ C: 0, df: 2, p: 1 });
    });
    it('large C and tiny p for badly calibrated bins', () => {
        const r = btHosmerLemeshow([
            { count: 20, predicted: 4, actual: 10 },
            { count: 20, predicted: 10, actual: 10 },
            { count: 20, predicted: 16, actual: 10 },
            { count: 20, predicted: 2, actual: 9 },
            { count: 20, predicted: 18, actual: 11 },
        ]);
        expect(r.C).toBeCloseTo(76.944444, 5);
        expect(r.df).toBe(3);
        expect(r.p).toBeLessThan(1e-10);
    });
    it('skips empty bins and bins with mean p of 0 or 1; df floors at 1', () => {
        const r = btHosmerLemeshow([
            { count: 0, predicted: 0, actual: 0 },
            { count: 5, predicted: 0, actual: 1 },
            { count: 5, predicted: 5, actual: 4 },
            { count: 10, predicted: 5, actual: 7 },
        ]);
        // Only the last bin is used: (7-5)² / (10·0.5·0.5) = 1.6
        expect(r.C).toBeCloseTo(1.6, 12);
        expect(r.df).toBe(1);
        expect(r.p).toBeCloseTo(0.205903, 5);   // exact: 2(1 - Phi(sqrt 1.6)); was 0.2029 approximated
    });
});
