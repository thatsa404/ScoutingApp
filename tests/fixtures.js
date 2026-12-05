// Shared test data: real event archives already published in public/scouting/.
// Tests read them rather than hand-written fixtures so they exercise TBA's actual shapes.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const cache = {};

export function loadArchive(name) {
    if (!cache[name]) {
        cache[name] = JSON.parse(readFileSync(`${ROOT}public/scouting/${name}`, 'utf8'));
    }
    return cache[name];
}

// Every match record (anything with a TBA key and both alliance breakdowns), wherever
// it sits in the archive. Archives nest them differently across versions.
export function archiveMatches(name) {
    const out = [];
    (function walk(o) {
        if (!o || typeof o !== 'object') return;
        if (typeof o.key === 'string' && o.redBreakdown && o.blueBreakdown) { out.push(o); return; }
        for (const v of Object.values(o)) walk(v);
    })(loadArchive(name));
    return out;
}

export const isQual = m => /_qm\d+$/.test(m.key);
