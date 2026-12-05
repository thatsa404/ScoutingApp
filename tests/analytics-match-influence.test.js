// Characterization tests for src/analytics/match-influence.js and src/analytics/ignored.js.
//
// computeMatchInfluences takes no arguments: it reads every match from the app's Dexie db
// (src/core/db.js). The tests replace that module with a fake whose matches.toArray()
// returns the matches each test sets (the real module needs a browser).

import { describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({ matches: [] }));
vi.mock('../src/core/db.js', () => ({
    db: { matches: { toArray: async () => fake.matches } },
}));

import { computeMatchInfluences } from '../src/analytics/match-influence.js';
import { getTeamIgnoredKeys } from '../src/analytics/ignored.js';
import { loadArchive } from './fixtures.js';

const NECMP = '2026necmp1_full_archive.json';

function useMatches(matches) {
    fake.matches = matches;
}

// Single-team alliances with exact scores: every leave-one-out solve stays exact.
const truth = { 1: 10, 2: 20, 3: 30, 4: 40 };
const m = (n, r, b, extra = {}) => ({
    key: `x_qm${n}`, red: [String(r)], blue: [String(b)],
    redScore: truth[r], blueScore: truth[b], ...extra,
});
const clean = () => [m(1, 1, 2), m(2, 3, 4), m(3, 1, 3), m(4, 2, 4), m(5, 1, 4), m(6, 2, 3)];

describe('computeMatchInfluences', () => {
    it('returns null when there are no played matches', async () => {
        useMatches([]);
        expect(await computeMatchInfluences()).toBeNull();
        useMatches([{ key: 'a', red: ['1'], blue: ['2'] }, { key: 'b', red: ['1'], blue: ['2'], redScore: -1, blueScore: -1 }]);
        expect(await computeMatchInfluences()).toBeNull();
    });

    it('returns null when every played match is globally ignored', async () => {
        useMatches(clean().map(x => ({ ...x, globallyIgnored: true })));
        expect(await computeMatchInfluences()).toBeNull();
    });

    it('one entry per played match (both scores >= 0), in db order', async () => {
        const unplayed = { key: 'x_qm99', red: ['1'], blue: ['2'], redScore: 5 }; // no blueScore
        const all = [...clean(), unplayed];
        useMatches(all);
        const r = await computeMatchInfluences();
        expect(r.map(x => x.m.key)).toEqual(clean().map(x => x.key));
        expect(r[0].m).toBe(all[0]);
        expect(r.every(x => x.isIgnored === false)).toBe(true);
    });

    it('exact data: removing any one match leaves OPR unchanged (influence ~ 0)', async () => {
        useMatches(clean());
        for (const { influence } of await computeMatchInfluences()) {
            expect(influence).toBeCloseTo(0, 9);
        }
    });

    it('an inconsistent match is the most influential', async () => {
        const noisy = m(7, 1, 2, { redScore: 10 + 30 });
        useMatches([...clean(), noisy]);
        const r = await computeMatchInfluences();
        const top = [...r].sort((a, b) => b.influence - a.influence)[0];
        expect(top.m.key).toBe('x_qm7');
        expect(top.influence).toBeGreaterThan(1);
    });

    it('a globally ignored match is measured by adding it back', async () => {
        const noisy = m(7, 1, 2, { redScore: 40, globallyIgnored: true });
        useMatches([...clean(), noisy]);
        const r = await computeMatchInfluences();
        expect(r).toHaveLength(7);
        const ign = r.find(x => x.m.key === 'x_qm7');
        expect(ign.isIgnored).toBe(true);
        expect(ign.influence).toBeGreaterThan(1);
        // the base solve excludes it, so the clean matches have no influence
        for (const x of r.filter(x => !x.isIgnored)) expect(x.influence).toBeCloseTo(0, 9);
    });

    it('influence is null when the leave-one-out set is too small to solve', async () => {
        // 2 teams, 1 match: base has 2 rows (ok), LOO has 0 rows (< 2 teams)
        useMatches([m(1, 1, 2)]);
        const r = await computeMatchInfluences();
        expect(r).toHaveLength(1);
        expect(r[0].influence).toBeNull();
    });

    it('returns null when the base solve is underdetermined', async () => {
        // 1 match with 3-team alliances: 2 rows < 6 teams
        useMatches([{ key: 'k', red: ['1', '2', '3'], blue: ['4', '5', '6'], redScore: 1, blueScore: 1 }]);
        expect(await computeMatchInfluences()).toBeNull();
    });

    describe('2026necmp1, all archived matches (as db.matches would hold them)', () => {
        const fresh = () => loadArchive(NECMP).matches.map(x => ({ ...x }));

        // Note: playoff matches are included both as candidates and in the base OPR.
        it('covers every match with a finite, non-negative influence', async () => {
            useMatches(fresh());
            const r = await computeMatchInfluences();
            expect(r).toHaveLength(116);
            for (const x of r) {
                expect(Number.isFinite(x.influence)).toBe(true);
                expect(x.influence).toBeGreaterThanOrEqual(0);
            }
            const byKey = Object.fromEntries(r.map(x => [x.m.key, x.influence]));
            expect(byKey['2026necmp1_f1m1']).toBeCloseTo(25.69331, 3);
            expect(byKey['2026necmp1_qm39']).toBeCloseTo(142.60415, 3);
            expect(byKey['2026necmp1_qm53']).toBeCloseTo(129.59535, 3);
            const top = [...r].sort((a, b) => b.influence - a.influence).slice(0, 3).map(x => x.m.key);
            expect(top).toEqual(['2026necmp1_qm39', '2026necmp1_qm53', '2026necmp1_qm37']);
        });

        it('with qm1 globally ignored', async () => {
            const ms = fresh();
            ms.find(x => x.key === '2026necmp1_qm1').globallyIgnored = true;
            useMatches(ms);
            const r = await computeMatchInfluences();
            expect(r).toHaveLength(116);
            const ignored = r.filter(x => x.isIgnored);
            expect(ignored.map(x => x.m.key)).toEqual(['2026necmp1_qm1']);
            expect(ignored[0].influence).toBeCloseTo(54.76106, 3);
            expect(r.find(x => x.m.key === '2026necmp1_qm2').influence).toBeCloseTo(31.69857, 3);
        });
    });
});

describe('getTeamIgnoredKeys', () => {
    it('returns [] for null / undefined / a record with neither field', () => {
        expect(getTeamIgnoredKeys(null)).toEqual([]);
        expect(getTeamIgnoredKeys(undefined)).toEqual([]);
        expect(getTeamIgnoredKeys({ teamNumber: 1 })).toEqual([]);
    });

    it('returns the array field as-is (same reference)', () => {
        const keys = ['a_qm1', 'a_qm2'];
        expect(getTeamIgnoredKeys({ ignoredMatchKeys: keys })).toBe(keys);
    });

    it('wraps the legacy single-key field', () => {
        expect(getTeamIgnoredKeys({ ignoredMatchKey: 'a_qm3' })).toEqual(['a_qm3']);
    });

    it('prefers the array field over the legacy field, even when the array is empty', () => {
        expect(getTeamIgnoredKeys({ ignoredMatchKeys: ['x'], ignoredMatchKey: 'y' })).toEqual(['x']);
        expect(getTeamIgnoredKeys({ ignoredMatchKeys: [], ignoredMatchKey: 'y' })).toEqual([]);
    });

    it('null array field (as applyAdjBundle writes) falls through to the legacy field', () => {
        expect(getTeamIgnoredKeys({ ignoredMatchKeys: null, ignoredMatchKey: 'y' })).toEqual(['y']);
        expect(getTeamIgnoredKeys({ ignoredMatchKeys: null })).toEqual([]);
    });

    it('ignores an empty-string legacy key', () => {
        expect(getTeamIgnoredKeys({ ignoredMatchKey: '' })).toEqual([]);
    });

    it('real tbaTeams records from 2026necmp1 have no ignores', () => {
        for (const t of loadArchive(NECMP).tbaTeams) expect(getTeamIgnoredKeys(t)).toEqual([]);
    });
});
