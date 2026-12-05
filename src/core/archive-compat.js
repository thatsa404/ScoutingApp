// Reading event archives written by older versions of the app.

// Team records: the Statbotics event summary was stored as `eventEPA` until May 2026
// (78b8999) and as `epa` since. Archives exported from a browser whose team rows predate
// the rename (the published 2026necmp1 archive among them) still carry `eventEPA` only,
// and everything that reads `team.epa` -- the watch list's score spread and its fuel
// predictions for threshold RPs -- then silently falls back to defaults. Same shape;
// `epa` wins when both are present.
export function normaliseArchiveTeam(team) {
    if (team && team.epa == null && team.eventEPA) return { ...team, epa: team.eventEPA };
    return team;
}
