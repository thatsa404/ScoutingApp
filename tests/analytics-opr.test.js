// Characterization tests for src/analytics/opr.js. These pin current behaviour (moved
// verbatim out of main.js) so later refactors cannot change results unnoticed.

import { describe, expect, it } from 'vitest';
import { computeLocalOPR, gaussianElim } from '../src/analytics/opr.js';
import { loadArchive, isQual } from './fixtures.js';

const NECMP = '2026necmp1_full_archive.json';

describe('gaussianElim', () => {
    it('solves a known 3x3 system', () => {
        // 2x + y - z = 8, -3x - y + 2z = -11, -2x + y + 2z = -3  =>  (2, 3, -1)
        const x = gaussianElim([[2, 1, -1], [-3, -1, 2], [-2, 1, 2]], [8, -11, -3]);
        expect(x).toHaveLength(3);
        expect(x[0]).toBeCloseTo(2, 10);
        expect(x[1]).toBeCloseTo(3, 10);
        expect(x[2]).toBeCloseTo(-1, 10);
    });

    it('needs partial pivoting (zero on the first diagonal)', () => {
        const x = gaussianElim([[0, 1], [1, 0]], [5, 7]);
        expect(x[0]).toBeCloseTo(7, 10);
        expect(x[1]).toBeCloseTo(5, 10);
    });

    it('does not mutate its inputs', () => {
        const A = [[4, 1], [1, 3]];
        const b = [1, 2];
        gaussianElim(A, b);
        expect(A).toEqual([[4, 1], [1, 3]]);
        expect(b).toEqual([1, 2]);
    });

    it('singular system: skips the dead pivot and returns 0 for it (no throw, no NaN)', () => {
        expect(gaussianElim([[1, 1], [1, 1]], [2, 2])).toEqual([2, 0]);
        expect(gaussianElim([[0, 0], [0, 0]], [0, 0])).toEqual([0, 0]);
    });

    it('empty system returns []', () => {
        expect(gaussianElim([], [])).toEqual([]);
    });
});

describe('computeLocalOPR on synthetic schedules', () => {
    // Four teams with known contributions; every alliance score is an exact sum.
    const truth = { 1: 10, 2: 20, 3: 30, 4: 40 };
    const sum = ts => ts.reduce((s, t) => s + truth[t], 0);
    const pairs = [
        [['1', '2'], ['3', '4']],
        [['1', '3'], ['2', '4']],
        [['1', '4'], ['2', '3']],
    ];
    const matches = pairs.map(([red, blue], i) => ({
        key: `x_qm${i + 1}`, red, blue, redScore: sum(red), blueScore: sum(blue),
    }));

    it('recovers exact per-team contributions', () => {
        const opr = computeLocalOPR(matches, [1, 2, 3, 4]);
        [10, 20, 30, 40].forEach((v, i) => expect(opr[i]).toBeCloseTo(v, 9));
    });

    it('result is indexed by teamNumbers order, and accepts strings or numbers', () => {
        const opr = computeLocalOPR(matches, ['4', '2', 3, 1]);
        [40, 20, 30, 10].forEach((v, i) => expect(opr[i]).toBeCloseTo(v, 9));
    });

    it('returns null for no teams', () => {
        expect(computeLocalOPR(matches, [])).toBeNull();
    });

    it('returns null when there are fewer alliance rows than teams', () => {
        // 1 match = 2 rows < 4 teams
        expect(computeLocalOPR(matches.slice(0, 1), [1, 2, 3, 4])).toBeNull();
        expect(computeLocalOPR([], [1])).toBeNull();
    });

    it('skips matches with missing or negative redScore', () => {
        const extra = [
            { key: 'x_qm9', red: ['1', '2'], blue: ['3', '4'], redScore: -1, blueScore: 999 },
            { key: 'x_qm10', red: ['1', '2'], blue: ['3', '4'], blueScore: 999 },
            { key: 'x_qm11', red: ['1', '2'], blue: ['3', '4'], redScore: null, blueScore: 999 },
        ];
        const opr = computeLocalOPR([...matches, ...extra], [1, 2, 3, 4]);
        [10, 20, 30, 40].forEach((v, i) => expect(opr[i]).toBeCloseTo(v, 9));
    });

    // Regression: only redScore used to be checked, so a match with no blue score put
    // NaN into the solve and every team's OPR came back NaN.
    it('skips a match with a missing blueScore instead of returning NaN', () => {
        expect(computeLocalOPR([{ red: ['1'], blue: ['2'], redScore: 10 }], [1, 2])).toBeNull();
        const opr = computeLocalOPR([...matches, { red: ['1'], blue: ['2'], redScore: 999 }], [1, 2, 3, 4]);
        expect(opr).toEqual(computeLocalOPR(matches, [1, 2, 3, 4]));
    });

    it('teams outside teamNumbers are ignored; a listed team that never plays gets 0', () => {
        const opr = computeLocalOPR(matches, [1, 2, 3, 4, 99]);
        expect(opr).toHaveLength(5);
        expect(opr[4]).toBe(0);
        [10, 20, 30, 40].forEach((v, i) => expect(opr[i]).toBeCloseTo(v, 9));
    });

    it('tolerates missing red/blue arrays (rows of zeros)', () => {
        const opr = computeLocalOPR([...matches, { key: 'x', redScore: 5, blueScore: 5 }], [1, 2, 3, 4]);
        expect(opr.every(Number.isFinite)).toBe(true);
    });
});

describe('computeLocalOPR on 2026necmp1 (as main.js calls it: tbaTeams numbers)', () => {
    const archive = loadArchive(NECMP);
    const quals = archive.matches.filter(isQual);
    const teamNums = archive.tbaTeams.map(t => t.teamNumber);
    const opr = computeLocalOPR(quals, teamNums);

    it('solves for every team with finite values', () => {
        expect(quals).toHaveLength(100);
        expect(opr).toHaveLength(teamNums.length);
        expect(opr.every(Number.isFinite)).toBe(true);
    });

    it("matches TBA's published OPR to within 0.01 on qual matches", () => {
        teamNums.forEach((n, i) => expect(Math.abs(opr[i] - archive.tbaTeams[i].opr)).toBeLessThan(0.01));
    });

    it('OPR sums reproduce alliance scores on average (zero mean residual)', () => {
        const at = Object.fromEntries(teamNums.map((n, i) => [String(n), opr[i]]));
        let resid = 0, count = 0;
        for (const m of quals) {
            for (const [al, s] of [[m.red, m.redScore], [m.blue, m.blueScore]]) {
                resid += al.reduce((x, t) => x + at[t], 0) - s;
                count++;
            }
        }
        expect(Math.abs(resid / count)).toBeLessThan(1e-6);
    });

    it('pins current values (quals only, teams in tbaTeams order)', () => {
        expect(teamNums.slice(0, 5)).toEqual([58, 78, 125, 131, 133]);
        expect(opr[0]).toBeCloseTo(74.5055, 3);
        expect(opr[1]).toBeCloseTo(158.0410, 3);
        expect(opr[2]).toBeCloseTo(329.8066, 3);
        expect(opr[3]).toBeCloseTo(192.1980, 3);
        expect(opr[4]).toBeCloseTo(203.6219, 3);
    });

    it('including playoff matches changes the answer (no comp-level filter inside)', () => {
        const all = computeLocalOPR(archive.matches, teamNums);
        expect(all[0]).toBeCloseTo(81.1486, 3);
    });
});
