import { describe, expect, it } from 'vitest';
import { allianceRP, getGameConfig, periodActuals, resultRP } from '../games/registry.js';
import { archiveMatches, isQual } from './fixtures.js';

const NECMP = '2026necmp1_full_archive.json';

describe('getGameConfig', () => {
    it('picks the config by the year prefix of an event or match key', () => {
        expect(getGameConfig('2026necmp1').year).toBe(2026);
        expect(getGameConfig('2026necmp1_qm4').year).toBe(2026);
        expect(getGameConfig('2025mawor').year).toBe(2025);
    });
    it('returns null for an unregistered year or junk', () => {
        expect(getGameConfig('1999xyz')).toBeNull();
        expect(getGameConfig(undefined)).toBeNull();
    });
});

describe('resultRP', () => {
    const cfg = { resultRP: { win: 2, tie: 1, loss: 0 } };
    it('uses the config win/tie/loss values', () => {
        expect(resultRP(cfg, 10, 5)).toBe(2);
        expect(resultRP(cfg, 5, 5)).toBe(1);
        expect(resultRP(cfg, 4, 5)).toBe(0);
    });
    it('defaults to 3/1/0 without a config', () => {
        expect(resultRP(null, 10, 5)).toBe(3);
    });
});

describe('allianceRP on real 2026 matches', () => {
    const quals = archiveMatches(NECMP).filter(isQual);

    it('has data to test against', () => {
        expect(quals.length).toBeGreaterThan(40);
    });

    it("uses TBA's rp when present", () => {
        for (const m of quals) {
            expect(allianceRP(m, 'red')).toBe(m.redBreakdown.rp);
        }
    });

    // The fallback path (no TBA rp) must reproduce TBA's own number on every qual.
    // Playoffs are excluded: TBA reports rp = 0 there and no caller counts them.
    it('computes the same RP as TBA when rp is missing', () => {
        const bad = [];
        for (const m of quals) {
            for (const c of ['red', 'blue']) {
                const bd = m[`${c}Breakdown`];
                if (bd.rp == null) continue;
                const stripped = { ...m, [`${c}Breakdown`]: { ...bd, rp: undefined } };
                const got = allianceRP(stripped, c);
                if (got !== bd.rp) bad.push(`${m.key} ${c}: tba ${bd.rp}, computed ${got}`);
            }
        }
        expect(bad).toEqual([]);
    });
});

describe('periodActuals', () => {
    it('returns nulls without a breakdown', () => {
        expect(periodActuals('2026necmp1', null)).toEqual({ auto: null, endgame: null });
    });

    // Regression: endgame used to read the COPR name 'Hub Endgame Fuel Count', which
    // never exists in a match breakdown, so endgame fuel was silently dropped.
    it('2026 endgame = tower points + endgame-window hub points', () => {
        const matches = archiveMatches(NECMP);
        expect(matches.some(m => 'Hub Endgame Fuel Count' in m.redBreakdown)).toBe(false);
        for (const m of matches) {
            const bd = m.redBreakdown;
            const { auto, endgame } = periodActuals(m.key, bd);
            expect(auto).toBe(bd.totalAutoPoints);
            expect(endgame).toBe((bd.endGameTowerPoints || 0) + (bd.hubScore?.endgamePoints || 0));
        }
    });
});
