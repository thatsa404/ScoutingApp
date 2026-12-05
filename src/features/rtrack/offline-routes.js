// Offline route cache: saves the loaded event's routes into Dexie (matchTracks) and paints
// the offline status line in the Tracks tab (#trkOffline). Clears state.routesRenderedFor
// after saving new routes so the team Routes tab re-renders. Registers
// window.syncRoutesForOffline; initOfflineRoutes() is called once from src/main.js.
//
// The app works offline from what it has cached, and routes were cached only when opened:
// a scout in a venue with no signal could see the matches they happened to have looked at
// and nothing else. So the LOADED EVENT's routes are downloaded into Dexie as soon as the
// event is loaded, and again whenever there is a connection -- when it comes back, and
// every ten minutes -- through loadMatchTracks, so each is revalidated exactly as a viewed
// route is. A route that is already current costs one Dexie read.
//
// One event, not all of them: routes used to come with event archives, and now come with
// the event instead (archives no longer carry them). Other events' routes still load on
// demand when opened. Curation bundles are not cached: curating needs the relay anyway.

import { loadTracksManifest, loadMatchTracks } from './tracks-data.js';
import { state } from '../../core/state.js';
import { relayTracksIndex } from '../../api/relay.js';
import { db } from '../../core/db.js';

export const ROUTE_SYNC_EVERY_MS = 10 * 60 * 1000;

export const ROUTE_SYNC_STATUS = 'rtrackRouteSync';

export let _routeSyncBusy = false, _routeSyncAgain = false;

export function _loadedEventKey() {
    return (document.getElementById('eventKeyInput')?.value || localStorage.getItem('lastEventKey') || '')
        .trim().toLowerCase();
}

export async function syncRoutesForOffline(eventKey) {
    if (navigator.onLine === false) return;
    // A sync already running for the previous event must not swallow the request for the
    // new one: note it and run again when that finishes.
    if (_routeSyncBusy) { _routeSyncAgain = eventKey || true; return; }
    const ev = (typeof eventKey === 'string' && eventKey) || _loadedEventKey();
    if (!ev) return;
    _routeSyncBusy = true;
    try {
        const man = await loadTracksManifest(true);
        let relay = new Map();
        try { relay = await relayTracksIndex(); } catch {}
        const keys = [...new Set([...(man.matches || []).map(m => m.key), ...relay.keys()])]
            .filter(k => k.startsWith(ev + '_'));
        let saved = 0, i = 0;
        const images = new Set();
        const worker = async () => {
            while (i < keys.length) {
                const k = keys[i++];
                try {
                    const d = await loadMatchTracks(k);
                    if (d) { saved++; if (d.field?.imageRef) images.add(d.field.imageRef); }
                } catch {}
            }
        };
        await Promise.all([worker(), worker(), worker(), worker()]);
        // The field image is fetched once so the service worker holds it too: a saved route
        // is no use offline if the field it is drawn on is not.
        for (const ref of images) { try { await fetch(`${import.meta.env.BASE_URL}${ref}`); } catch {} }
        try {
            localStorage.setItem(ROUTE_SYNC_STATUS, JSON.stringify(
                { at: Date.now(), saved, listed: keys.length, event: ev }));
        } catch {}
        // The Routes tab memoises by team; newly cached routes must reach it.
        if (saved) state.routesRenderedFor = null;
        paintOfflineRoutes();
    } finally {
        _routeSyncBusy = false;
        if (_routeSyncAgain) {
            const next = _routeSyncAgain; _routeSyncAgain = false;
            syncRoutesForOffline(typeof next === 'string' ? next : undefined);
        }
    }
}

window.syncRoutesForOffline = syncRoutesForOffline;

export async function paintOfflineRoutes() {
    const el = document.getElementById('trkOffline');
    if (!el) return;
    let st = null;
    try { st = JSON.parse(localStorage.getItem(ROUTE_SYNC_STATUS) || 'null'); } catch {}
    const ev = _loadedEventKey();
    let have = 0;
    try { have = ev ? await db.matchTracks.where('eventKey').equals(ev).count() : await db.matchTracks.count(); } catch {}
    const when = st?.at ? new Date(st.at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : null;
    const cur = st && (!st.event || st.event === ev);
    el.innerHTML = !ev ? 'Load an event to save its routes for offline use'
        : navigator.onLine === false
        ? `<span style="color:#f59e0b;">Offline</span> · ${have} saved ${ev} route${have === 1 ? '' : 's'} available${when && cur ? ` (last updated ${when})` : ''}`
        : cur ? `${ev} routes saved for offline: ${st.saved} of ${st.listed}${when ? ` · updated ${when}` : ''}`
              : `Saving ${ev} routes for offline use…`;
}

// Called once at startup (src/main.js), where main.js used to run this inline.
// Keep the loaded event's routes cached for offline use, and repaint the offline badge.
export function initOfflineRoutes() {
    window.addEventListener('online', () => { paintOfflineRoutes(); syncRoutesForOffline(); });
    window.addEventListener('offline', () => paintOfflineRoutes());
    setInterval(() => { if (document.visibilityState === 'visible') syncRoutesForOffline(); },
                ROUTE_SYNC_EVERY_MS);
}
