// FRC Nexus live-status client: the relay URL, whether Nexus is enabled, the live
// status fetch, and which event key to ask for. Polling and applying the status to the
// screens stay in main.js until those screens move (phase 4).

import { NEXUS_KEY } from '../core/env.js';

// Fixed per build (repository secret RELAY_URL_NEXUS, else this team's relay); there is
// no field for it any more. A URL saved on a device or carried in an imported archive is
// ignored, so an old entry cannot point a phone somewhere stale.
export const NEXUS_DEFAULT_URL = (import.meta.env.VITE_NEXUS_RELAY || 'https://nexus-relay.thatsa404.workers.dev').trim();

export function getNexusUrl()     { return NEXUS_DEFAULT_URL; }

export function isNexusEnabled()  { return localStorage.getItem('nexusEnabled') === 'true'; }

// Direct pull (not webhook) — fetches full event status including all matches.
export async function fetchNexusLiveStatus(eventKey) {
    if (!NEXUS_KEY || !eventKey) return null;
    try {
        const resp = await fetch(`https://frc.nexus/api/v1/event/${eventKey}`, {
            headers: { 'Nexus-Api-Key': NEXUS_KEY },
        });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const data = await resp.json();
        localStorage.setItem(`nexusEventData_${eventKey}`, JSON.stringify({ data, ts: Date.now() }));
        return data;
    } catch (e) {
        console.warn('[Nexus] fetchLiveStatus failed:', e.message);
        return null;
    }
}

export function getNexusEventKey() {
    return localStorage.getItem('nexusEventKeyOverride')?.trim().toLowerCase()
        || document.getElementById('eventKeyInput')?.value.trim().toLowerCase()
        || '';
}
