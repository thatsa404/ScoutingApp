// The Blue Alliance API v3 client. Always call TBA through fetchTBA: it adds the auth
// header and uses ETag caching, recording in state whether the last call returned
// fresh data (auto-sync uses that to decide when to refresh Statbotics).

import { TBA_BASE, TBA_KEY } from '../core/env.js';
import { state } from '../core/state.js';

export const _tbaCache = new Map(); // endpoint → { etag, data }

export async function fetchTBA(endpoint) {
    const cached = _tbaCache.get(endpoint);
    const headers = { 'X-TBA-Auth-Key': TBA_KEY };
    if (cached?.etag) headers['If-None-Match'] = cached.etag;

    const response = await fetch(`${TBA_BASE}${endpoint}`, { headers });

    if (response.status === 304 && cached) return cached.data;
    if (!response.ok) throw new Error(`TBA ${response.status}: ${endpoint}`);

    const etag = response.headers.get('ETag');
    const data = await response.json();
    if (etag) _tbaCache.set(endpoint, { etag, data });
    state._tbaGotFreshData = true;
    state._tbaLastFreshMs  = Date.now();
    return data;
}
