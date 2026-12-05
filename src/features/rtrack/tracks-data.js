// Route data access: loads one match's routes (Dexie first, revalidated against the relay
// and the published git copy) and the published tracks manifest. Writes
// state._tracksManifest, and clears state.routesRenderedFor when a newer route is cached.
// Registers window.trackColourFor, window.loadMatchTracks and window.loadTracksManifest.
//
// Produced offline by robot-tracker/ and published as public/tracks/<matchKey>.json.
// Most matches will never have one, so every path here treats "absent" as normal and
// silent — not an error state.
//
// The renderer (field-render.js) deliberately mirrors the Field Drawing tab (tools/field-drawing.js): same canvas-over-image
// composition, same normalized 0-1 coordinate space keyed to the image's LIVE bounding
// rect (see _fPt), same sizing dance around the img load/complete race (see
// _fSizeCanvas). That tab already solved the fullscreen and resize edge cases; this
// reuses the shape rather than rediscovering them.

import { relayUrl, relayTracksIndex, OFFLINE_MANIFEST } from '../../api/relay.js';
import { db } from '../../core/db.js';
import { state } from '../../core/state.js';
import { cmpMatch } from '../../core/nav.js';

// Three shades per alliance so three robots of one colour stay distinguishable,
// matching the R1-R3 / B1-B3 intent of _FC in tools/field-drawing.js.
export const _TRACK_SHADES = {
    red:  ['#ef4444', '#f87171', '#b91c1c'],
    blue: ['#3b82f6', '#60a5fa', '#1d4ed8'],
};

window.trackColourFor = function (robot, i) {
    const set = _TRACK_SHADES[robot.alliance] || ['#9aa0a6'];
    return set[((robot.station ? robot.station - 1 : i) % set.length + set.length) % set.length];
};

// Dexie first, network second. A miss is quiet and returns null.
// Pull one match's routes from the relay and cache them. Same validation as the git
// path -- a doc that fails it is not cached and not returned, so a malformed relay entry
// degrades to the git copy instead of poisoning IndexedDB.
export async function _fetchRelayTracks(matchKey, relayAt) {
    const url = relayUrl();
    if (!url) return null;
    try {
        const r = await fetch(`${url}/tracks/${encodeURIComponent(matchKey)}`,
                              { cache: 'no-store' });
        if (!r.ok) return null;
        const doc = await r.json();
        if (doc?.schemaVersion !== 1 || !Array.isArray(doc.robots)) return null;
        doc.key = matchKey;
        doc.eventKey = doc.match?.eventKey || matchKey.split('_')[0];
        doc._relayAt = relayAt;
        try {
            await db.matchTracks.put(doc);
            state.routesRenderedFor = null;
        } catch {}
        return doc;
    } catch { return null; }
}

export async function loadMatchTracks(matchKey) {
    if (!matchKey) return null;

    // REVALIDATE, DO NOT JUST CACHE. This used to return any cached doc outright, which
    // was correct while a match was exported once and never again. It is wrong now: the
    // relay watcher republishes a match every time its curation improves, and a browser
    // that had cached the first version would show those stale routes forever -- across
    // reloads, because Dexie persists. The symptom is silent and looks like the
    // pipeline failing to publish.
    //
    // The manifest carries `exportedAt` per match and the doc carries the identical
    // stamp at generator.createdAt, so "is my copy current" is one string compare with
    // no extra request. A cached doc with no stamp predates this and is refetched once.
    // THE RELAY IS THE LIVE PATH AND WINS WHEN IT HAS THE MATCH. rtrack.export posts
    // routes there as it publishes, so a match reaches the app the moment the watcher
    // finishes it -- no commit, no deploy. git stays the DURABLE path: the relay holds
    // a week, past events and their archives live in public/tracks/ forever.
    //
    // Revalidated on the relay's own push timestamp rather than generator.createdAt,
    // because those answer different questions: createdAt is when the export was built,
    // `at` is when this copy was posted. Re-pushing an unchanged export still means the
    // app should take it.
    let relayAt = 0;
    try { relayAt = (await relayTracksIndex()).get(matchKey) || 0; } catch {}
    if (relayAt) {
        try {
            const hit = await db.matchTracks.get(matchKey);
            if (hit && hit._relayAt === relayAt) return hit;
        } catch {}
        const doc = await _fetchRelayTracks(matchKey, relayAt);
        if (doc) return doc;
        // Fetch failed despite the index listing it: fall through to git rather than
        // showing nothing. An expired entry between index and GET does exactly this.
    }

    let want = null;
    try {
        const man = await loadTracksManifest();
        want = (man.matches || []).find(m => m.key === matchKey)?.exportedAt || null;
    } catch { /* no manifest: fall back to trusting the cache */ }
    try {
        const hit = await db.matchTracks.get(matchKey);
        if (hit && (!want || hit.generator?.createdAt === want)) return hit;
    } catch { /* table may not exist on a stale schema; fall through to network */ }

    const url = `${import.meta.env.BASE_URL}tracks/${matchKey}.json`;
    try {
        // HEAD-probe first, mirroring findArchiveUrl: a 404 page served as HTML would
        // otherwise parse-fail noisily on every match that has no tracks.
        const head = await fetch(url, { method: 'HEAD' });
        const ct = head.headers.get('content-type') || '';
        if (!head.ok || !ct.includes('json')) return null;
        const resp = await fetch(url);
        if (!resp.ok) return null;
        const doc = await resp.json();
        if (doc?.schemaVersion !== 1 || !Array.isArray(doc.robots)) return null;
        doc.key = matchKey;
        doc.eventKey = doc.match?.eventKey || matchKey.split('_')[0];
        try {
            await db.matchTracks.put(doc);
            // A newly cached match changes what the team Routes tab should show, and
            // that tab memoises by team number alone. Without this, opening a match and
            // then the Routes tab shows the pre-cache result.
            state.routesRenderedFor = null;
        } catch {}
        return doc;
    } catch { return null; }
}

window.loadMatchTracks = loadMatchTracks;

export let _tracksManifestAt = 0;

// The manifest is the freshness signal for every cached track doc (see
// loadMatchTracks), so caching it for the whole session would defeat the revalidation
// it enables: with the app left open during an event, the stamp it compares against
// would never move. A short TTL instead. 60s matches rtrack.watch's poll interval --
// nothing can appear faster than the watcher publishes it -- and the file is a few KB.
export const TRACKS_MANIFEST_TTL_MS = 60_000;

/**
 * What tracks exist, from public/tracks/index.json.
 *
 * This exists because the app has no other way to find them. `db.matches` holds
 * QUALIFICATION MATCHES ONLY (main.js ~4173 skips comp_level !== 'qm'), so every
 * playoff match is invisible to the schedule and to viewMatchDetail. The two matches
 * published so far are finals, so without the manifest there is no route into them at
 * all. The manifest also carries each match's team list, so this can filter by team
 * before downloading anything.
 */
export async function loadTracksManifest(force = false) {
    const fresh = Date.now() - _tracksManifestAt < TRACKS_MANIFEST_TTL_MS;
    if (state._tracksManifest && fresh && !force) return state._tracksManifest;
    try {
        const url = `${import.meta.env.BASE_URL}tracks/index.json`;
        const head = await fetch(url, { method: 'HEAD' });
        const ct = head.headers.get('content-type') || '';
        if (!head.ok || !ct.includes('json')) { _tracksManifestAt = Date.now(); return (state._tracksManifest = { matches: [] }); }
        const resp = await fetch(url);
        if (!resp.ok) { _tracksManifestAt = Date.now(); return (state._tracksManifest = { matches: [] }); }
        const doc = await resp.json();
        state._tracksManifest = (doc && Array.isArray(doc.matches)) ? doc : { matches: [] };
        try { localStorage.setItem(OFFLINE_MANIFEST, JSON.stringify(state._tracksManifest)); } catch {}
    } catch {
        // OFFLINE (the HEAD probe throws, and the service worker does not answer HEAD):
        // the last manifest that loaded, so routes saved in Dexie are still listed. It
        // used to come back empty, hiding every saved route from the Routes tab.
        try { state._tracksManifest = JSON.parse(localStorage.getItem(OFFLINE_MANIFEST) || 'null'); } catch {}
        if (!state._tracksManifest || !Array.isArray(state._tracksManifest.matches)) state._tracksManifest = { matches: [] };
    }
    _tracksManifestAt = Date.now();
    return state._tracksManifest;
}

window.loadTracksManifest = loadTracksManifest;

// Tracked matches (manifest + relay) for an event, in match order.
export async function routeMatchKeys(eventKey) {
    const keys = new Set();
    const man = await loadTracksManifest();
    for (const m of man.matches || []) if (String(m.key).startsWith(eventKey + '_')) keys.add(m.key);
    try { for (const k of (await relayTracksIndex()).keys()) if (String(k).startsWith(eventKey + '_')) keys.add(k); } catch { /* relay down */ }
    return [...keys].sort(cmpMatch);
}

// navKeys restricts the walk (a team's own matches); otherwise every tracked match of the event.
export async function routeNeighbors(key, navKeys = null) {
    const keys = navKeys ? [...new Set(navKeys)].sort(cmpMatch) : await routeMatchKeys(String(key).split('_')[0]);
    const i = keys.indexOf(key);
    return { prev: i > 0 ? keys[i - 1] : null, next: (i >= 0 && i < keys.length - 1) ? keys[i + 1] : null };
}
