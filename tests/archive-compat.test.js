import { describe, expect, it } from 'vitest';
import { normaliseArchiveTeam } from '../src/core/archive-compat.js';
import { loadArchive } from './fixtures.js';

describe('normaliseArchiveTeam', () => {
    it('copies a legacy eventEPA to epa', () => {
        const e = { total_points: { mean: 50, sd: 9 } };
        expect(normaliseArchiveTeam({ teamNumber: 1, eventEPA: e }).epa).toBe(e);
    });
    it('keeps an existing epa', () => {
        const t = { teamNumber: 1, epa: { a: 1 }, eventEPA: { b: 2 } };
        expect(normaliseArchiveTeam(t)).toBe(t);
    });
    it('leaves teams with neither untouched', () => {
        const t = { teamNumber: 1 };
        expect(normaliseArchiveTeam(t)).toBe(t);
    });
    it('gives every 2026necmp1 archive team the spread and fuel breakdown the watch list reads', () => {
        const teams = loadArchive('2026necmp1_full_archive.json').teams.map(normaliseArchiveTeam);
        expect(teams.length).toBe(50);
        for (const t of teams) {
            expect(Number.isFinite(t.epa.total_points.sd)).toBe(true);
            expect(Number.isFinite(t.epa.breakdown.total_fuel)).toBe(true);
        }
    });
});
