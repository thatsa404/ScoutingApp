// How much each played match moved each team's OPR (leave-one-out). Not pure: it
// reads every stored match from the db itself.

import { db } from '../core/db.js';
import { computeLocalOPR } from './opr.js';

// Returns [{m, influence, isIgnored}] for every played match.
// influence = Σ|ΔOPR| across all teams when this match is removed (or added back if ignored).
// Playoff matches are included on purpose: this measures the app's local OPR, which is
// recomputed from quals AND playoffs whenever a match is ignored (see the activePlayed
// recomputations in main.js). Ranking-point code is the part that is quals-only.
export async function computeMatchInfluences() {
    const allMatches = await db.matches.toArray();
    const globalIgnored = new Set(allMatches.filter(m => m.globallyIgnored).map(m => m.key));
    const allPlayed = allMatches.filter(m => (m.redScore ?? -1) >= 0 && (m.blueScore ?? -1) >= 0);
    const activePlayed = allPlayed.filter(m => !globalIgnored.has(m.key));

    if (!activePlayed.length) return null;

    // Use only teams from active played matches — allows OPR to be solved for early-event
    // states where far fewer than all registered teams have appeared on the field.
    const allTeamNums = [...new Set(
        activePlayed.flatMap(m => [...(m.red ?? []), ...(m.blue ?? [])]).map(Number)
    )];

    const baseOPRs = computeLocalOPR(activePlayed, allTeamNums);
    if (!baseOPRs) return null;

    return allPlayed.map(m => {
        const isIgnored = globalIgnored.has(m.key);
        // Non-ignored: LOO (remove m). Ignored: reverse (add m back to active set).
        const subset = isIgnored ? [...activePlayed, m] : activePlayed.filter(pm => pm.key !== m.key);
        const looOPRs = computeLocalOPR(subset, allTeamNums);
        const influence = looOPRs
            ? baseOPRs.reduce((sum, opr, i) => sum + Math.abs(opr - looOPRs[i]), 0)
            : null;
        return { m, influence, isIgnored };
    });
}
