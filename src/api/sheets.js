// Google Sheets scouting sources: the sheet / pit sheet URL configured for an event
// (localStorage or the game config's eventSources), column overrides, and turning a
// pasted Sheets link into a CSV export URL.

import { EVENT_SOURCES as SCOUTING_SOURCES } from '../../games/registry.js';

// Returns the source URL for an event: checks SCOUTING_SOURCES first, then a
// per-device localStorage override (saved when the user pastes a URL manually).
export function getScoutingSource(eventKey) {
    if (!eventKey) return null;
    const entry = SCOUTING_SOURCES[eventKey];
    if (entry?.url) return entry.url;
    if (typeof entry === 'string') return entry; // legacy string form
    return localStorage.getItem(`scoutingSheetUrl_${eventKey}`) || null;
}

export function getPitSource(eventKey) {
    if (!eventKey) return null;
    return SCOUTING_SOURCES[eventKey]?.pitUrl || localStorage.getItem(`pitSheetUrl_${eventKey}`) || null;
}

// Returns any per-event column name overrides defined in SCOUTING_SOURCES.
export function getScoutingColumnOverrides(eventKey) {
    return SCOUTING_SOURCES[eventKey]?.columnOverrides || {};
}

export function sheetsInputToCsvUrl(input) {
    // Accept: bare sheet ID, any Google Sheets URL (edit/view/pub), or existing CSV export URL
    const idMatch = input.match(/\/spreadsheets\/d\/([A-Za-z0-9_-]+)/);
    const id = idMatch ? idMatch[1] : input.replace(/\s/g, '');
    if (!id) return null;
    // Preserve gid if present in the pasted URL (query param or fragment), otherwise default to first sheet (gid=0)
    const gidMatch = input.match(/[?&#]gid=(\d+)/);
    const gid = gidMatch ? gidMatch[1] : '0';
    return `https://docs.google.com/spreadsheets/d/${id}/export?format=csv&gid=${gid}`;
}
