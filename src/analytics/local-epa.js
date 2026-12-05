// Local EPA: a Statbotics-style per-match EPA replay for teams Statbotics hasn't updated
// for this event yet. Pure: computeLocalEPA (main.js) loads the data, calls this, then
// writes the results and refreshes the UI.
//
// Teams with current-event Statbotics data keep Statbotics' value (sbRestores); every
// other team is replayed from its pre-event EPA through this event's played matches.

import { periodActuals } from '../../games/registry.js';
import { getTeamIgnoredKeys } from './ignored.js';

// teams/matches/tbaTeams: all rows of the corresponding db tables.
// Returns {
//   sbRestores:    [{ teamNumber, currentEPA }]  teams whose Statbotics value must be restored,
//   hasLocalTeams: false when every team has Statbotics event data (nothing to replay),
//   updates:       [{ teamNumber, fields }]      db.teams fields for each replayed team,
// }
export function replayLocalEPA({ eventKey, teams, matches, tbaTeams }) {
    // Build ignore maps to mirror OPR ignore behaviour in the local EPA replay.
    const globalIgnoredKeys = new Set(matches.filter(m => m.globallyIgnored).map(m => m.key));
    // teamNumber (int) → Set of match keys ignored for that team specifically
    const teamIgnoredKeys = {};
    for (const t of tbaTeams) {
        const keys = getTeamIgnoredKeys(t);
        if (keys.length) teamIgnoredKeys[t.teamNumber] = new Set(keys);
    }

    // Partition teams: those where statbotics already has current-event match data
    // should never be overwritten by local estimates — restore their statbotics values.
    const sbTeams = [];
    const localTeams = [];
    for (const t of teams) {
        const sbEventMatches = (t.rawStatboticsData || [])
            .filter(m => eventKey && m.event === eventKey && m.epa?.post)
            .sort((a, b) => (a.time || 0) - (b.time || 0));
        if (sbEventMatches.length > 0) {
            t._sbLastEPA = sbEventMatches[sbEventMatches.length - 1].epa.post;
            sbTeams.push(t);
        } else {
            localTeams.push(t);
        }
    }
    const sbRestores = sbTeams.map(t => ({ teamNumber: t.teamNumber, currentEPA: t._sbLastEPA }));

    if (!localTeams.length) return { sbRestores, hasLocalTeams: false, updates: [] };

    // Local Kalman computation for teams without statbotics event data.
    // Seed n from career match count so K starts at the right level per Statbotics percent_func.
    const epaState = {};
    for (const t of localTeams) {
        const careerN = (t.rawStatboticsData || []).filter(m => m.epa?.post).length;
        epaState[t.teamNumber] = {
            current:  t.preEventEPA        ?? t.currentEPA  ?? 0,
            auto:     t.preEventAutoEPA     ?? t.autoEPA     ?? 0,
            endgame:  t.preEventEndgameEPA  ?? t.endgameEPA  ?? 0,
            n: careerN,
        };
    }
    // Seed sbTeams with their pre-event EPA so alliance predictions are accurate during replay.
    // Without this, getE() falls back to {current:0}, corrupting error terms for localTeams
    // that share alliances with sbTeams and causing their EPA to drift on every sync.
    for (const t of sbTeams) {
        const firstEventMatch = (t.rawStatboticsData || [])
            .filter(m => eventKey && m.event === eventKey && m.epa?.post)
            .sort((a, b) => (a.time || 0) - (b.time || 0))[0];
        const preEpa = firstEventMatch?.epa?.pre ?? t.preEventEPA ?? t.currentEPA ?? 0;
        const careerN = (t.rawStatboticsData || []).filter(m => m.epa?.post).length;
        epaState[t.teamNumber] = {
            current: preEpa,
            auto:    t.preEventAutoEPA    ?? t.autoEPA    ?? 0,
            endgame: t.preEventEndgameEPA ?? t.endgameEPA ?? 0,
            n:       careerN,
        };
    }
    const getE = tn => epaState[tn] || (epaState[tn] = { current: 0, auto: 0, endgame: 0, n: 0 });

    const played = matches
        .filter(m => (m.redScore ?? -1) >= 0 && (m.blueScore ?? -1) >= 0 && !globalIgnoredKeys.has(m.key))
        .sort((a, b) => (a.actualTime || a.predictedTime || 0) - (b.actualTime || b.predictedTime || 0));

    // Per-team timeline: String(teamNumber) -> [{label, epa}]
    const teamTimeline = {};

    for (const m of played) {
        const matchLabel = (!m.compLevel || m.compLevel === 'qm') ? `Q${m.matchNumber}` : `P${m.matchNumber}`;
        const teamsInMatch = [];

        for (const [alliance, score, bd] of [
            [m.red  || [], m.redScore,  m.redBreakdown],
            [m.blue || [], m.blueScore, m.blueBreakdown],
        ]) {
            const members = alliance.map(t => String(t).replace(/^frc/i, ''));
            if (!members.length) continue;

            // Predictions use all alliance members (including any ignored ones) so
            // the baseline score expectation is accurate even when a team is skipped.
            const predTotal   = members.reduce((s, t) => s + getE(t).current, 0);
            const predAuto    = members.reduce((s, t) => s + getE(t).auto,    0);
            const predEndgame = members.reduce((s, t) => s + getE(t).endgame, 0);
            const { auto: autoActual, endgame: endgameActual } = periodActuals(m.key, bd);
            const N = members.length || 1;

            for (const t of members) {
                // Skip EPA update if this match is individually ignored for this team.
                // The team still participates in the alliance prediction above.
                if (teamIgnoredKeys[parseInt(t)]?.has(m.key)) continue;
                const e = getE(t);
                e.n++;
                const prev = Math.min(0.5, Math.max(0.3, 0.5 - (0.2 / 6) * (e.n - 6)));
                const K = (2 / 3) * prev; // matches Statbotics percent_func for 2016+
                e.current += K * (score - predTotal)   / N;
                if (autoActual    != null) e.auto    += K * (autoActual    - predAuto)    / N;
                if (endgameActual != null) e.endgame += K * (endgameActual - predEndgame) / N;
                teamsInMatch.push(t);
            }
        }

        // Snapshot EPA for all teams that played in this match (after both alliances updated)
        for (const t of teamsInMatch) {
            if (!teamTimeline[t]) teamTimeline[t] = [];
            teamTimeline[t].push({ label: matchLabel, epa: getE(t).current });
        }
    }

    const updates = localTeams.map(t => {
        const e = epaState[t.teamNumber];
        if (!e || e.n === 0) return null;
        return {
            teamNumber: t.teamNumber,
            fields: {
                currentEPA:         e.current,
                autoEPA:            e.auto,
                teleopEPA:          e.current - e.auto - e.endgame,
                endgameEPA:         e.endgame,
                localEPATimeline:   teamTimeline[String(t.teamNumber)] || [],
            },
        };
    }).filter(Boolean);

    return { sbRestores, hasLocalTeams: true, updates };
}
