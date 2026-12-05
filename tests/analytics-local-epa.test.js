// Tests for src/analytics/local-epa.js (replayLocalEPA), the pure core of the local
// Statbotics-style EPA replay that computeLocalEPA in main.js loads data for and applies.

import { describe, expect, it } from 'vitest';
import { replayLocalEPA } from '../src/analytics/local-epa.js';
import { loadArchive } from './fixtures.js';

const EVENT = '2026test';
const match = (n, red, blue, redScore, blueScore, extra = {}) => ({
    key: `${EVENT}_qm${n}`, matchNumber: n, compLevel: 'qm',
    red: red.map(String), blue: blue.map(String), redScore, blueScore, actualTime: n, ...extra,
});
const team = (teamNumber, epa, extra = {}) => ({ teamNumber, preEventEPA: epa, rawStatboticsData: [], ...extra });
const fieldsOf = (res, tn) => res.updates.find(u => u.teamNumber === tn)?.fields;

describe('replayLocalEPA: hand-computed updates', () => {
    // New team (0 career matches): after n++ = 1, prev = clamp(0.5 - (0.2/6)(1-6)) = 0.5, K = 1/3.
    it('moves EPA by K x (score - prediction) / alliance size', () => {
        const res = replayLocalEPA({
            eventKey: EVENT,
            teams: [team(1, 10), team(2, 20)],
            matches: [match(1, [1], [2], 16, 20)],
            tbaTeams: [],
        });
        expect(res.hasLocalTeams).toBe(true);
        expect(res.sbRestores).toEqual([]);
        expect(fieldsOf(res, 1).currentEPA).toBeCloseTo(10 + (16 - 10) / 3, 10);   // 12
        expect(fieldsOf(res, 2).currentEPA).toBeCloseTo(20, 10);                    // on prediction
        expect(fieldsOf(res, 1).localEPATimeline).toEqual([{ label: 'Q1', epa: fieldsOf(res, 1).currentEPA }]);
    });

    it('splits the error across the alliance and leaves auto/endgame alone without a breakdown', () => {
        const res = replayLocalEPA({
            eventKey: EVENT,
            teams: [team(1, 10), team(2, 10), team(3, 10), team(4, 10)],
            matches: [match(1, [1, 2], [3, 4], 26, 20)],
            tbaTeams: [],
        });
        // red predicted 20, scored 26: each red team gains (1/3) * 6 / 2 = 1
        expect(fieldsOf(res, 1).currentEPA).toBeCloseTo(11, 10);
        expect(fieldsOf(res, 3).currentEPA).toBeCloseTo(10, 10);
        expect(fieldsOf(res, 1).autoEPA).toBe(0);
        expect(fieldsOf(res, 1).teleopEPA).toBeCloseTo(11, 10);
    });

    it('skips unplayed, globally ignored and per-team ignored matches', () => {
        const res = replayLocalEPA({
            eventKey: EVENT,
            teams: [team(1, 10), team(2, 20)],
            matches: [
                match(1, [1], [2], 40, 20),                           // per-team ignored for team 1
                match(2, [1], [2], 40, 20, { globallyIgnored: true }),
                match(3, [1], [2], -1, -1),                           // not played
            ],
            tbaTeams: [{ teamNumber: 1, ignoredMatchKeys: [`${EVENT}_qm1`] }],
        });
        expect(fieldsOf(res, 1)).toBeUndefined();                    // never updated: no fields
        expect(fieldsOf(res, 2).localEPATimeline.map(p => p.label)).toEqual(['Q1']);
    });
});

describe('replayLocalEPA: Statbotics partition', () => {
    it('restores teams that already have current-event Statbotics data', () => {
        const sbTeam = team(1, 10, {
            rawStatboticsData: [
                { event: EVENT, time: 2, epa: { pre: 11, post: 15 } },
                { event: EVENT, time: 1, epa: { pre: 10, post: 11 } },
            ],
        });
        const res = replayLocalEPA({
            eventKey: EVENT,
            teams: [sbTeam, team(2, 20)],
            matches: [match(1, [1], [2], 10, 20)],
            tbaTeams: [],
        });
        expect(res.sbRestores).toEqual([{ teamNumber: 1, currentEPA: 15 }]);   // latest post
        expect(fieldsOf(res, 1)).toBeUndefined();                             // not replayed
        expect(fieldsOf(res, 2)).toBeDefined();
    });

    it('reports hasLocalTeams false when every team has Statbotics event data', () => {
        const sb = n => team(n, 10, { rawStatboticsData: [{ event: EVENT, time: 1, epa: { pre: 10, post: 12 } }] });
        const res = replayLocalEPA({ eventKey: EVENT, teams: [sb(1), sb(2)], matches: [], tbaTeams: [] });
        expect(res).toEqual({
            sbRestores: [{ teamNumber: 1, currentEPA: 12 }, { teamNumber: 2, currentEPA: 12 }],
            hasLocalTeams: false,
            updates: [],
        });
    });
});

describe('replayLocalEPA on 2026necmp1', () => {
    const arc = loadArchive('2026necmp1_full_archive.json');
    // Pretend Statbotics has nothing for the event, so every team is replayed locally.
    const res = replayLocalEPA({ eventKey: 'none', teams: structuredClone(arc.teams), matches: arc.matches, tbaTeams: arc.tbaTeams });

    it('replays every team that played', () => {
        expect(res.hasLocalTeams).toBe(true);
        expect(res.sbRestores).toEqual([]);
        expect(res.updates.length).toBe(arc.teams.length);
    });

    it('produces finite values and one timeline point per match played', () => {
        const played = arc.matches.filter(m => (m.redScore ?? -1) >= 0 && (m.blueScore ?? -1) >= 0);
        for (const { teamNumber, fields } of res.updates) {
            for (const k of ['currentEPA', 'autoEPA', 'teleopEPA', 'endgameEPA']) expect(Number.isFinite(fields[k])).toBe(true);
            const n = played.filter(m => [...(m.red || []), ...(m.blue || [])].map(String).includes(String(teamNumber))).length;
            expect(fields.localEPATimeline.length).toBe(n);
            expect(fields.teleopEPA).toBeCloseTo(fields.currentEPA - fields.autoEPA - fields.endgameEPA, 9);
        }
    });

    it('keeps the event-wide average close to the average alliance score per robot', () => {
        const played = arc.matches.filter(m => (m.redScore ?? -1) >= 0);
        const perRobot = played.reduce((s, m) => s + m.redScore + m.blueScore, 0) / (played.length * 6);
        const mean = res.updates.reduce((s, u) => s + u.fields.currentEPA, 0) / res.updates.length;
        expect(Math.abs(mean - perRobot) / perRobot).toBeLessThan(0.15);
    });
});
