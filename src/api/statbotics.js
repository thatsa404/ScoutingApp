// Statbotics v3 client with mirror fallback: tries each base URL in turn, with a
// timeout and a cooldown after failure. Also fetches a team's match history.

//
// api.statbotics.io went down in a summer rebuild -- every v3 data route returned 500
// while the service root still answered -- and the Chief Delphi thread "Statbotics API"
// (chiefdelphi.com/t/statbotics-api/523282) lists community mirrors of the same codebase.
// Each was probed against the exact routes this file calls before being trusted:
//
//     route                      official   railway   iterativerefinement
//     /v3/team/X                  500        200       200
//     /v3/team_year/X/Y           500        200       200
//     /v3/team_events?event=      500        200       200
//     /v3/team_matches?...        404        200       404
//
// team_matches is the one that matters most and the one only railway still serves -- it
// feeds getMatchHistory, so without it there is no EPA timeline and no ceiling analysis.
// Both mirrors send Access-Control-Allow-Origin: *, and these are simple GETs, so no
// preflight is involved. Both carry full 2026 coverage (necmp1 and mawor rosters match TBA).
//
// Order is official first, because it is the source of truth when it is up. Mirrors are
// forks and can legitimately DIFFER -- iterativerefinement restored offseason events that
// upstream removed -- so the source that served a sync is reported rather than hidden.
// Override the list without a rebuild via localStorage 'statboticsBases' (a JSON array),
// which is the escape hatch for the day a mirror disappears.
export const STATBOTICS_DEFAULT_BASES = [
    'https://api.statbotics.io',
    'https://statbotics-production.up.railway.app',
    'https://api-statbotics.iterativerefinement.com',
];

export function statboticsBases() {
    try {
        const v = JSON.parse(localStorage.getItem('statboticsBases') || 'null');
        if (Array.isArray(v) && v.length && v.every(x => typeof x === 'string')) {
            return v.map(x => x.trim().replace(/\/+$/, '')).filter(Boolean);
        }
    } catch { /* malformed override: fall back to the defaults */ }
    return STATBOTICS_DEFAULT_BASES;
}

// PER-ATTEMPT TIMEOUT. The official API did not fail fast while broken: it took 3-8 s to
// return each 500. A sync makes ~150 calls, so letting a sick primary set the pace would
// turn a one-minute sync into a twenty-minute one.
export const STATBOTICS_TIMEOUT_MS = 6000;

// CIRCUIT BREAKER. A base that errors or times out is skipped for this long, so a dead
// primary costs one slow attempt per window instead of one per call. 404 never trips it:
// a 404 is an answer about a resource or a route, not a sign the server is unwell.
export const STATBOTICS_COOLDOWN_MS = 10 * 60 * 1000;

export const _sbDownUntil = new Map();

// Which base served the most recent successful request, for the sync status line.
export let lastStatboticsSource = null;

export function statboticsSourceLabel(base) {
    if (!base) return null;
    try { return new URL(base).hostname; } catch { return base; }
}

// Drop-in for fetch(`https://api.statbotics.io${path}`): returns a Response, so every
// caller's existing .ok / .status / .json() handling works unchanged.
//
//   2xx      -> return it immediately.
//   404      -> try the next base. A route one mirror lacks (team_matches on
//               iterativerefinement) is rescued by one that has it. If EVERY base says 404,
//               that is returned -- which is also the right answer for a team that did not
//               exist that season, the case getMatchHistory already handles as "no data".
//   5xx      -> trip the breaker for that base, try the next.
//   network  -> same as 5xx. Throws only if no base produced an HTTP response at all,
//               matching fetch's own contract so callers' try/catch still means "offline".
export async function fetchStatbotics(path) {
    const bases = statboticsBases();
    const now = Date.now();
    let live = bases.filter(b => (_sbDownUntil.get(b) || 0) <= now);
    // Every base is cooling down: try them all anyway rather than fail without asking.
    // A breaker exists to save time, never to make a reachable server unreachable.
    if (!live.length) live = bases;

    let notFound = null, lastBad = null, lastErr = null;
    for (const base of live) {
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), STATBOTICS_TIMEOUT_MS);
        try {
            const r = await fetch(base + path, { signal: ctl.signal });
            clearTimeout(timer);
            if (r.ok) {
                _sbDownUntil.delete(base);
                lastStatboticsSource = base;
                return r;
            }
            if (r.status === 404) { notFound = r; continue; }
            if (r.status >= 500) _sbDownUntil.set(base, Date.now() + STATBOTICS_COOLDOWN_MS);
            lastBad = r;
        } catch (e) {
            clearTimeout(timer);
            _sbDownUntil.set(base, Date.now() + STATBOTICS_COOLDOWN_MS);
            lastErr = e;
        }
    }
    // A 404 is a meaningful answer; a 500 is not. Prefer the one a caller can act on.
    if (notFound) return notFound;
    if (lastBad) return lastBad;
    throw lastErr || new Error('Statbotics unreachable on every configured base');
}

// For the status line: nothing when the official API served, the mirror host when one did.
export function statboticsSourceNote() {
    const src = lastStatboticsSource;
    if (!src || src === STATBOTICS_DEFAULT_BASES[0]) return '';
    return ` · Statbotics via mirror ${statboticsSourceLabel(src)}`;
}

export async function getMatchHistory(teamNumber, year) {
    const response = await fetchStatbotics(`/v3/team_matches?team=${teamNumber}&year=${year}`);
    // A team that did not exist in `year` is a 404 with a JSON error body, which is the
    // normal case when loading an old event: the roster comes from TBA (present-day) and
    // is queried against a past season. Not an error worth propagating -- no matches is
    // the right answer.
    if (!response.ok) return [];
    const json = await response.json();
    const matchArray = json.data || json.results || json;

    // Array.isArray, not a length check: an error body is an object whose `length` is
    // undefined, which passes `!== 0` and then fails on .sort().
    if (!Array.isArray(matchArray) || matchArray.length === 0) return [];

    // We still sort it so the order is preserved in the database
    matchArray.sort((a, b) => a.time - b.time);

    return matchArray; // Return the full objects, not just EPA
}
