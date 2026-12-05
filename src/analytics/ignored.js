// Match keys a user has chosen to ignore for one team, from its tbaTeams record. Pure.

// Returns the array of individually-ignored match keys for a tbaTeam record.
// Supports both the legacy single-key field and the new array field.
export function getTeamIgnoredKeys(tba) {
    if (!tba) return [];
    if (Array.isArray(tba.ignoredMatchKeys)) return tba.ignoredMatchKeys;
    if (tba.ignoredMatchKey) return [tba.ignoredMatchKey];
    return [];
}
