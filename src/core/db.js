// IndexedDB (Dexie) database for everything synced: teams, matches, TBA data, tracks.
// Exposed as window.db too, for the console and the smoke test.
//
// SCHEMA CHANGES: add a new db.version(n + 1) block that repeats EVERY existing table.
// Dexie drops any table a newer version leaves out.

import Dexie from 'dexie';

// We use Dexie to handle larger storage (images/multiple events)
export const db = new Dexie('ScoutingAppDB');
db.version(1).stores({
    teams: 'teamNumber, eventKey',
    matches: 'key, eventKey, matchNumber'
});
db.version(2).stores({
    teams: 'teamNumber, eventKey',
    matches: 'key, eventKey, matchNumber',
    tbaTeams: 'teamNumber, eventKey'
});
// v3 adds robot position tracks, produced offline by robot-tracker/ and published as
// public/tracks/<matchKey>.json. Keyed by TBA match key so it joins `matches` for free.
// Every existing table must be repeated here or Dexie drops it (see CLAUDE.md).
db.version(3).stores({
    teams: 'teamNumber, eventKey',
    matches: 'key, eventKey, matchNumber',
    tbaTeams: 'teamNumber, eventKey',
    matchTracks: 'key, eventKey'
});
window.db = db;
