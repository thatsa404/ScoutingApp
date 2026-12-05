// Contract test for every registered season config. When a new game is added
// (games/NEW_GAME_CHECKLIST.md), this fails loudly on any hook main.js relies on.

import { describe, expect, it } from 'vitest';
import { getGameConfig } from '../games/registry.js';

const YEARS = ['2025', '2026'];   // add the new season here when it is registered

const fn = expect.any(Function);

describe.each(YEARS)('games config %s', (year) => {
    const cfg = getGameConfig(`${year}test`);

    it('is registered under its own year', () => {
        expect(cfg).not.toBeNull();
        expect(String(cfg.year)).toBe(year);
        expect(cfg.name).toEqual(expect.any(String));
    });

    it('has the scouting sheet hooks', () => {
        expect(cfg.defaultColumns).toEqual(expect.any(Object));
        expect(cfg.processRow).toEqual(fn);
        expect(cfg.aggregateTeam).toEqual(fn);
    });

    it('has the TBA breakdown hooks', () => {
        expect(cfg.matchBreakdown.scoreRows).toEqual(fn);
        expect(Array.isArray(cfg.matchBreakdown.bonusRPFields)).toBe(true);
        for (const f of cfg.matchBreakdown.bonusRPFields) {
            expect(f).toEqual({ label: expect.any(String), field: expect.any(String) });
        }
        expect(cfg.resultRP).toEqual({ win: expect.any(Number), tie: expect.any(Number), loss: expect.any(Number) });
        expect(cfg.periodActuals).toEqual(fn);
    });

    it('lists COPR components as arrays of names, if it lists them', () => {
        if (!cfg.coprComponents) return;
        for (const period of ['auto', 'teleop', 'endgame']) {
            expect(cfg.coprComponents[period]).toEqual(expect.arrayContaining([]));
            for (const name of cfg.coprComponents[period]) expect(name).toEqual(expect.any(String));
        }
    });

    it('names a componentScores key for every threshold RP', () => {
        for (const t of cfg.rpThresholds ?? []) {
            if (t.threshold == null) continue;
            expect(cfg.componentScores).toEqual(fn);
            expect(t.scoreComponent).toEqual(expect.any(String));
        }
    });
});
