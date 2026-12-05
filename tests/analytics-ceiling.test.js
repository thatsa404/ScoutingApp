// Characterization tests for src/analytics/ceiling.js (EPA ceiling projection).
// Pins current behaviour, quirks included; see notes on the CURRENT BEHAVIOUR cases.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fitExponentialGrowth, getBootstrappedCeiling } from '../src/analytics/ceiling.js';
import { loadArchive } from './fixtures.js';

const NECMP = '2026necmp1_full_archive.json';

// Park-Miller minimal standard generator: deterministic stand-in for Math.random.
function seeded(seed = 1) {
    let s = seed;
    return () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; };
}

// How main.js builds the timeline in runManualAnalysis (full range selected).
function epaTimeline(teamNumber) {
    const team = loadArchive(NECMP).teams.find(t => t.teamNumber === teamNumber);
    return team.rawStatboticsData.filter(m => m.epa?.post).map(m => m.epa.post);
}

const curve = (A, B, k, n) => Array.from({ length: n }, (_, i) => A - B * Math.exp(-k * (i + 1)));

describe('fitExponentialGrowth', () => {
    it('recovers A, B, k from an exact curve (A to within the 0.5 grid step)', () => {
        const fit = fitExponentialGrowth(curve(50, 40, 0.3, 10));
        expect(fit.n).toBe(10);
        expect(Math.abs(fit.A - 50)).toBeLessThan(0.5);
        expect(fit.B).toBeCloseTo(40, 0);
        expect(fit.k).toBeCloseTo(0.3, 1);
        // pinned: grid is max + 0.1 + 0.5j, so A lands at 50.1085..., not 50
        expect(fit.A).toBeCloseTo(50.10852, 4);
        expect(fit.B).toBeCloseTo(39.66211, 4);
        expect(fit.k).toBeCloseTo(0.294883, 5);
    });

    it('A is always above the observed max and at most 3x it', () => {
        const tl = [10, 20, 25, 28, 30];
        const fit = fitExponentialGrowth(tl);
        expect(fit.A).toBeGreaterThan(30);
        expect(fit.A).toBeLessThanOrEqual(90);
        expect(fit).toEqual({ A: 32.1, B: expect.any(Number), k: expect.any(Number), n: 5 });
        expect(fit.B).toBeCloseTo(39.53594, 4);
        expect(fit.k).toBeCloseTo(0.578950, 5);
    });

    it('falls back to {A: max, B: 0, k: 0.1} when every candidate has k <= 0 (declining)', () => {
        expect(fitExponentialGrowth([30, 20, 10])).toEqual({ A: 30, B: 0, k: 0.1, n: 3 });
    });

    it('falls back for a single point (regression denominator is 0)', () => {
        expect(fitExponentialGrowth([5])).toEqual({ A: 5, B: 0, k: 0.1, n: 1 });
    });

    it('falls back when the search range is empty (max <= ~0.05, so 3*max < max + 0.1)', () => {
        expect(fitExponentialGrowth([0, 0, 0])).toEqual({ A: 0, B: 0, k: 0.1, n: 3 });
        expect(fitExponentialGrowth([-5, -3, -1])).toEqual({ A: -1, B: 0, k: 0.1, n: 3 });
    });

    // A flat series gives a slope of ~ -2e-17 from float noise, which passes `k <= 0`,
    // so it does NOT hit the flat-data fallback.
    it('CURRENT BEHAVIOUR: perfectly flat data returns A = max + 1.1 with k ~ 0, not the fallback', () => {
        const fit = fitExponentialGrowth([7, 7, 7, 7]);
        expect(fit.A).toBeCloseTo(8.1, 10);
        expect(fit.B).toBeCloseTo(1.1, 10);
        expect(fit.k).toBeGreaterThan(0);
        expect(fit.k).toBeLessThan(1e-12);
    });

    // NOTE: fitExponentialGrowth([]) never returns (A starts at -Infinity and
    // -Infinity + 0.5 <= -Infinity forever). Not tested because it would hang the run;
    // getBootstrappedCeiling's length < 5 guard keeps main.js away from it.

    it('real data: team 58 at 2026necmp1 (43 Statbotics matches)', () => {
        const tl = epaTimeline(58);
        expect(tl).toHaveLength(43);
        const fit = fitExponentialGrowth(tl);
        expect(fit.n).toBe(43);
        expect(fit.A).toBeCloseTo(282.11, 6);
        expect(fit.B).toBeCloseTo(236.68604, 3);
        expect(fit.k).toBeCloseTo(0.00560128, 7);
    });

    it('real data: every team at 2026necmp1 gets a finite fit above its max', () => {
        for (const team of loadArchive(NECMP).teams) {
            const tl = team.rawStatboticsData.filter(m => m.epa?.post).map(m => m.epa.post);
            if (tl.length < 5) continue;
            const fit = fitExponentialGrowth(tl);
            for (const v of [fit.A, fit.B, fit.k]) expect(Number.isFinite(v)).toBe(true);
            expect(fit.A).toBeGreaterThanOrEqual(Math.max(...tl));
        }
    });
});

describe('getBootstrappedCeiling', () => {
    beforeEach(() => { vi.spyOn(Math, 'random').mockImplementation(seeded(1)); });
    afterEach(() => { vi.restoreAllMocks(); });

    it('returns N/A for fewer than 5 points (without drawing randoms)', () => {
        expect(getBootstrappedCeiling([])).toEqual({ ceiling: 'N/A' });
        expect(getBootstrappedCeiling([1, 2, 3, 4])).toEqual({ ceiling: 'N/A' });
        expect(Math.random).not.toHaveBeenCalled();
    });

    it('returns strings to 1 dp, with rawParams = the plain fit', () => {
        const tl = [10, 20, 25, 28, 30];
        const r = getBootstrappedCeiling(tl);
        expect(r).toEqual({
            ceiling: '32.1', lowerBound: '31.4', upperBound: '32.8',
            rawParams: fitExponentialGrowth(tl),
        });
        // 100 bootstrap samples x one draw per point
        expect(Math.random).toHaveBeenCalledTimes(100 * tl.length);
    });

    it('near-exact curve gives a tight interval around the true A (seed 1)', () => {
        // Residuals are small but not zero: the 0.5-step A grid cannot hit 50 exactly.
        const r = getBootstrappedCeiling(curve(50, 40, 0.3, 10));
        expect(r.ceiling).toBe('50.1');
        expect(r.lowerBound).toBe('49.9');
        expect(r.upperBound).toBe('50.2');
    });

    it('real data: team 58 at 2026necmp1, seed 1', () => {
        const r = getBootstrappedCeiling(epaTimeline(58));
        expect(r.ceiling).toBe('282.1');
        expect(r.lowerBound).toBe('116.3');
        expect(r.upperBound).toBe('320.5');
    });

    it('is deterministic under the same seed', () => {
        const a = getBootstrappedCeiling(epaTimeline(58));
        Math.random.mockImplementation(seeded(1));
        const b = getBootstrappedCeiling(epaTimeline(58));
        expect(b).toEqual(a);
    });
});
