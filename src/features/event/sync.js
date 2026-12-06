// Home tab data sync: Statbotics (team histories, live EPA) and TBA (schedule, OPR/COPRs,
// match results, webcasts), sync timestamps and status line, and the jittered auto-sync loop
// (timers on state._autoSync* / _statboticsJitter*). Sets state.watchListDirty on new scores.
// Registers window.syncProjections, syncStatboticsLive, syncSchedule, syncTBAOPR,
// syncTBAMatches, toggleAutoSync.

import { db } from '../../core/db.js';
import { fetchStatbotics, getMatchHistory, statboticsSourceNote } from '../../api/statbotics.js';
import { fetchTBA } from '../../api/tba.js';
import { renderAtAGlance, displayTBATeams, displayTeams } from '../home/dashboard.js';
import { YT_KEY, TBA_KEY } from '../../core/env.js';
import { maybeAutoActivateNexus, startNexusDirectPolling } from '../schedule/nexus-live.js';
import { state } from '../../core/state.js';
import { _fmtAgo } from '../../core/format.js';
import { getGameConfig } from '../../../games/registry.js';
import { check1768QueueNotifications, _firedNotifIds, fireNotif } from '../../core/notify.js';
import { isLocalEpaEnabled, computeLocalEPA } from './local-epa.js';
import { _setSnapshotStale } from '../watchlist/panel.js';
import { renderLiveEventHome } from '../home/banner.js';
import { displaySchedule } from '../schedule/schedule.js';

// teamEventData: the full record from team_events?event= (passed in from syncProjections).
// Keeps component EPAs event-specific without an extra per-team network call.
export async function processTeamPerformance(teamNumber, eventKey, force = false, teamEventData = null) {
    const year = eventKey.slice(0, 4);

    // 1. Check local DB
    const cachedTeam = await db.teams.get(teamNumber);

    const nameResp = await fetchStatbotics(`/v3/team/${teamNumber}`);
    const nameData = await nameResp.json();
    const teamName = nameData.name || "Unknown Team";

    // 2. Handshake (team_year) — used for match count and as fallback for EPA values
    const summaryResp = await fetchStatbotics(`/v3/team_year/${teamNumber}/${year}`);
    const summary = await summaryResp.json();
    // v3 reports the match count at record.count; top-level `count` is a v2 leftover that
    // v3 does not return, so this read 0 for every team. That silently broke the freshness
    // test below (`cachedTeam.matchCount !== apiMatchCount` compared against 0), and only
    // surfaced once working mirrors made the response readable again.
    const apiMatchCount = summary.record?.count ?? summary.count ?? summary.data?.count ?? 0;

    console.log(`Team ${teamNumber}: Local Count ${cachedTeam?.matchCount || 0}, API Count ${apiMatchCount}`);

    // Event-specific EPA from the bulk team_events record; falls back to season-level team_year.
    const evEPA       = teamEventData?.epa ?? null;
    const bd          = evEPA?.breakdown ?? null;
    const autoEPA     = bd?.auto_points    ?? summary.epa?.breakdown?.auto_points    ?? 0;
    const teleopEPA   = bd?.teleop_points  ?? summary.epa?.breakdown?.teleop_points  ?? 0;
    const endgameEPA  = bd?.endgame_points ?? summary.epa?.breakdown?.endgame_points ?? 0;
    // v3's current EPA is epa.total_points.mean; `end` is a v2 field and was always
    // undefined here, so this fell back to the last match's post-EPA every time.
    const eventEpaEnd = evEPA?.total_points?.mean ?? evEPA?.end ?? null;

    // 3. Only skip deep dive if cache is fresh
    const needsUpdate = force || !cachedTeam || cachedTeam.matchCount !== apiMatchCount;

    if (!needsUpdate) {
        await db.teams.update(teamNumber, {
            ...(eventEpaEnd != null ? { currentEPA: eventEpaEnd } : {}),
            autoEPA,
            teleopEPA,
            endgameEPA,
            epa: evEPA ?? summary.epa ?? null,
        });
        console.log(`-> Skipping deep dive for ${teamNumber}, but updated summary stats.`);
        return null;
    }

    // 4. Deep dive — full match history for EPA timeline and ceiling analysis
    console.log(`-> Fetching full matches for ${teamNumber}...`);
    const fullMatchData = await getMatchHistory(teamNumber, year);

    // Empty history is normal when the event predates the team, and the record is still
    // written: the roster came from TBA, so bailing here would drop the team from the
    // team list entirely rather than showing it with no EPA.
    if (!fullMatchData.length) console.warn(`-> No match data found for ${teamNumber}`);

    const playedMatches = fullMatchData.filter(m => m.status === 'Completed' && m.epa?.post);
    const currentEPA = eventEpaEnd
        ?? (playedMatches.length > 0 ? playedMatches[playedMatches.length - 1].epa.post : 0);

    await db.teams.put({
        teamNumber,
        teamName,
        eventKey,
        matchCount: apiMatchCount,
        currentEPA,
        autoEPA,
        teleopEPA,
        endgameEPA,
        epa: evEPA ?? summary.epa ?? null,
        rawStatboticsData: fullMatchData,
        analysis:    cachedTeam?.analysis    ?? null,
        lastUpdated: Date.now(),
        // Preserve local EPA fields — put() is a full replace, these would otherwise be wiped,
        // causing computeLocalEPA to re-seed from currentEPA instead of the original baseline.
        preEventEPA:        cachedTeam?.preEventEPA        ?? null,
        preEventAutoEPA:    cachedTeam?.preEventAutoEPA    ?? null,
        preEventTeleopEPA:  cachedTeam?.preEventTeleopEPA  ?? null,
        preEventEndgameEPA: cachedTeam?.preEventEndgameEPA ?? null,
        localEPATimeline:   cachedTeam?.localEPATimeline   ?? [],
    });

    return null;
}

export function setSyncTimestamp(key) {
    const str = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    localStorage.setItem(`lastSync_${key}`, str);
    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    if (eventKey && key === 'tbaMatches') localStorage.setItem(`lastSync_tbaMatches_${eventKey}`, str);
    const el = document.getElementById(`ts-${key}`);
    if (el) el.textContent = `Last sync: ${str}`;
}

window.syncProjections = async function () {
    const input = document.getElementById('eventKeyInput');
    const eventKey = input ? input.value.trim().toLowerCase() : "";
    if (!eventKey) { alert("Please enter a valid Event Key first!"); return; }

    localStorage.setItem('lastEventKey', eventKey);

    const statusDiv = document.getElementById('status');
    const progressContainer = document.getElementById('progressContainer');
    const progressBar = document.getElementById('progressBar');

    // 1. Get team list from TBA (primary source — always available)
    statusDiv.innerText = `Fetching team list for ${eventKey} from TBA…`;
    let tbaTeams = [];
    try {
        const resp = await fetchTBA(`/event/${eventKey}/teams`);
        tbaTeams = Array.isArray(resp) ? resp : [];
    } catch (e) {
        statusDiv.innerText = `❌ Failed to reach TBA. Check your event key and network connection.`;
        return;
    }
    if (!tbaTeams.length) {
        statusDiv.innerText = `❌ No teams found for ${eventKey} on TBA. Check the event key.`;
        return;
    }

    // Build a name map from TBA data
    const tbaNameMap = {};
    for (const t of tbaTeams) tbaNameMap[t.team_number] = t.nickname || `Team ${t.team_number}`;

    // 2. Try Statbotics event bulk endpoint to get event-specific EPA breakdowns (optional)
    //    This only returns data if the event is hosted on Statbotics; if not, we still
    //    fetch per-team history via processTeamPerformance using year-level data.
    statusDiv.innerText = `Fetching Statbotics event data for ${eventKey}…`;
    const sbMap = {};
    try {
        const sbResp = await fetchStatbotics(`/v3/team_events?event=${eventKey}&limit=100`);
        if (sbResp.ok) {
            const sbJson = await sbResp.json();
            const sbList = sbJson.data || sbJson.results || sbJson;
            if (Array.isArray(sbList)) {
                for (const te of sbList) sbMap[te.team] = te;
            }
        }
    } catch (e) {
        console.warn('Statbotics event endpoint unreachable — will use year-level data per team');
    }

    // 3. Progress bar setup
    progressContainer.style.display = 'block';
    progressBar.style.width = '0%';
    const totalTeams = tbaTeams.length;
    let sbFailed = 0;

    // 4. Sync loop — always try processTeamPerformance (works without event-specific data);
    //    only fall back to a TBA stub if Statbotics is completely unreachable for that team.
    for (let i = 0; i < totalTeams; i++) {
        const tn = tbaTeams[i].team_number;
        statusDiv.innerText = `Syncing Team ${tn} (${i + 1}/${totalTeams})…`;

        try {
            // Pass event-specific data if available; processTeamPerformance handles null gracefully
            await processTeamPerformance(tn, eventKey, false, sbMap[tn] ?? null);
        } catch (e) {
            // Statbotics unreachable for this team — write a minimal TBA-only record
            console.warn(`Statbotics unavailable for team ${tn}: ${e.message}`);
            sbFailed++;
            const existing = await db.teams.get(tn);
            if (!existing) {
                await db.teams.put({
                    teamNumber:  tn,
                    teamName:    tbaNameMap[tn],
                    eventKey,
                    currentEPA:  null,
                    autoEPA:     null,
                    teleopEPA:   null,
                    endgameEPA:  null,
                    epa:         null,
                    rawStatboticsData: [],
                    lastUpdated: Date.now(),
                });
            } else if (tbaNameMap[tn] && tbaNameMap[tn] !== `Team ${tn}`) {
                await db.teams.update(tn, { teamName: tbaNameMap[tn] });
            }
        }

        progressBar.style.width = `${((i + 1) / totalTeams) * 100}%`;
        displayTeams();
    }

    // 5. Wrap up
    const sbNote = sbFailed > 0 ? ` (${sbFailed} team${sbFailed > 1 ? 's' : ''} missing Statbotics data)` : '';
    statusDiv.innerText = `✅ Sync complete! Loaded ${totalTeams} teams${sbNote}${statboticsSourceNote()}.`;
    setSyncTimestamp('statboticsProjections');
    progressBar.style.background = '#10b981';
    setTimeout(() => {
        progressContainer.style.display = 'none';
        progressBar.style.background = '#3b82f6';
    }, 2000);

    displayTeams();
}

window.syncStatboticsLive = async function () {
    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    if (!eventKey) { alert('Enter an Event Key first.'); return; }

    const statusDiv = document.getElementById('status');
    statusDiv.textContent = 'Fetching live Statbotics match data…';

    // Two parallel calls: match-by-match EPA for timeline, and event-level for component EPAs
    const [matchResp, teamEvResp] = await Promise.all([
        fetchStatbotics(`/v3/team_matches?event=${eventKey}&limit=1000`),
        fetchStatbotics(`/v3/team_events?event=${eventKey}&limit=100`),
    ]);
    const json = await matchResp.json();
    const eventMatches = json.data || json.results || json;

    if (!Array.isArray(eventMatches) || !eventMatches.length) {
        statusDiv.textContent = 'No Statbotics match data returned for this event.';
        return;
    }

    // Build team_event map for component EPA lookup
    const teamEvMap = {};
    if (teamEvResp.ok) {
        const teJson = await teamEvResp.json();
        const teList = teJson.data || teJson.results || teJson;
        if (Array.isArray(teList)) {
            for (const te of teList) teamEvMap[te.team] = te;
        }
    }

    // Group match records by team
    const byTeam = {};
    for (const m of eventMatches) {
        const tn = m.team;
        if (!byTeam[tn]) byTeam[tn] = [];
        byTeam[tn].push(m);
    }
    for (const tn of Object.keys(byTeam)) {
        byTeam[tn].sort((a, b) => (a.time || 0) - (b.time || 0));
    }

    const allTeams = await db.teams.toArray();
    let updated = 0;

    // Create records for teams not yet in db — allows live-only sync without history sync
    const existingNums = new Set(allTeams.map(t => t.teamNumber));
    const toCreate = [];
    for (const [tnStr, matches] of Object.entries(byTeam)) {
        const tn = parseInt(tnStr);
        if (existingNums.has(tn)) continue;
        const teData = teamEvMap[tn];
        const evEPA  = teData?.epa ?? null;
        const teBd   = evEPA?.breakdown ?? null;
        const played = matches.filter(m => m.status === 'Completed' && m.epa?.post != null);
        const latestEPA = played.length ? played[played.length - 1].epa.post
                        : (evEPA?.total_points?.mean ?? null);
        toCreate.push({
            teamNumber:  tn,
            teamName:    `Team ${tn}`,
            eventKey,
            currentEPA:  latestEPA,
            autoEPA:     teBd?.auto_points    ?? null,
            teleopEPA:   teBd?.teleop_points  ?? null,
            endgameEPA:  teBd?.endgame_points ?? null,
            epa:         evEPA,
            rawStatboticsData: matches,
            lastUpdated: Date.now(),
        });
        updated++;
    }
    if (toCreate.length) await db.teams.bulkPut(toCreate);

    for (const team of allTeams) {
        const tn = team.teamNumber;
        const newMatches = byTeam[tn];
        if (!newMatches) continue;

        const played = newMatches.filter(m => m.status === 'Completed' && m.epa?.post != null);
        if (!played.length) continue;

        const latestEPA = played[played.length - 1].epa.post;

        // Merge event matches into existing history (replace same match keys, keep the rest)
        const eventKeys = new Set(newMatches.map(m => m.match));
        const baseHistory = (team.rawStatboticsData || []).filter(m => !eventKeys.has(m.match));
        const merged = [...baseHistory, ...newMatches].sort((a, b) => (a.time || 0) - (b.time || 0));

        const teData = teamEvMap[tn];
        const evEPA  = teData?.epa ?? null;
        const teBd   = evEPA?.breakdown ?? null;

        await db.teams.update(tn, {
            currentEPA: latestEPA,
            rawStatboticsData: merged,
            ...(evEPA ? {
                autoEPA:    teBd?.auto_points    ?? team.autoEPA,
                teleopEPA:  teBd?.teleop_points  ?? team.teleopEPA,
                endgameEPA: teBd?.endgame_points ?? team.endgameEPA,
                epa:        evEPA,
            } : {}),
        });
        updated++;
    }

    displayTeams();
    await renderAtAGlance();
    setSyncTimestamp('statboticsLive');
    statusDiv.textContent = `✅ Live Statbotics sync complete — ${updated} team${updated !== 1 ? 's' : ''} updated${statboticsSourceNote()}.`;
};

export async function _fetchAndStoreWebcasts(eventKey) {
    const evData = await fetchTBA(`/event/${eventKey}`);
    const webcasts = (evData.webcasts || []).filter(w => w.type === 'youtube');
    if (YT_KEY && webcasts.length > 0) {
        const ids = webcasts.map(w => w.channel).join(',');
        const ytData = await fetch(
            `https://www.googleapis.com/youtube/v3/videos?id=${ids}&part=liveStreamingDetails&key=${YT_KEY}`
        ).then(r => r.json());
        for (const item of (ytData.items || [])) {
            const wc = webcasts.find(w => w.channel === item.id);
            const startStr = item.liveStreamingDetails?.actualStartTime;
            if (wc && startStr) wc.startTimestamp = Math.floor(new Date(startStr).getTime() / 1000);
        }
    }
    localStorage.setItem(`webcasts_${eventKey}`, JSON.stringify(webcasts));
}

window.syncSchedule = async function () {
    const eventKey = document.getElementById('eventKeyInput').value.trim().toLowerCase();
    if (!eventKey) return alert("Please enter an Event Key.");

    const statusDiv = document.getElementById('status');
    statusDiv.innerText = "Fetching Schedule from TBA...";

    try {
        // TBA_API_KEY should be defined at the top of your file
        const response = await fetch(`https://www.thebluealliance.com/api/v3/event/${eventKey}/matches/simple`, {
            headers: { 'X-TBA-Auth-Key': TBA_KEY }
        });

        if (!response.ok) throw new Error("TBA Key invalid or Event not found.");

        const matches = await response.json();
        const qualMatches = matches
            .filter(m => m.comp_level === 'qm')
            .sort((a, b) => a.match_number - b.match_number);

        await db.matches.bulkPut(qualMatches.map(m => ({
            key: m.key,
            eventKey: eventKey,
            matchNumber: m.match_number,
            red: m.alliances.red.team_keys.map(t => t.replace('frc', '')),
            blue: m.alliances.blue.team_keys.map(t => t.replace('frc', '')),
            redScore: m.alliances.red.score,
            blueScore: m.alliances.blue.score,
            predictedTime: m.predicted_time || null,
            actualTime: m.actual_time || null,
            videos: (m.videos || []).filter(v => v.type === 'youtube').map(v => v.key),
        })));

        // Fetch webcasts from event metadata, then enrich with YouTube stream start times
        try { await _fetchAndStoreWebcasts(eventKey); } catch (e) { console.warn('Could not fetch webcasts:', e); }

        localStorage.setItem(`lastSync_schedule_${eventKey}`, new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));

        statusDiv.innerText = "✅ Schedule Sync Complete!";
        displaySchedule();
        if (document.getElementById('home-tab-live')?.style.display !== 'none') renderLiveEventHome();
        maybeAutoActivateNexus();
        startNexusDirectPolling();
    } catch (err) {
        console.error(err);
        statusDiv.innerText = "❌ TBA Schedule Sync Failed.";
    }

    localStorage.setItem('lastEventKey', eventKey);
};

export function _scheduleJitteredStatbotics() {
    if (state._statboticsJitterTimer) return; // already pending
    const delayMs = 180_000 + Math.random() * 120_000; // 3–5 min
    state._statboticsJitterFireAt = Date.now() + delayMs;
    _updateSyncDataStatus();
    state._statboticsJitterTimer = setTimeout(async () => {
        state._statboticsJitterTimer  = null;
        state._statboticsJitterFireAt = null;
        await window.syncStatboticsLive();
        state._statboticsLastMs = Date.now();
        _updateSyncDataStatus();
    }, delayMs);
}

export function _updateSyncDataStatus() {
    const el = document.getElementById('sync-data-status');
    if (!el) return;
    const now = Date.now();
    const parts = [];

    if (state._tbaLastFreshMs) {
        parts.push(`TBA update: ${_fmtAgo(now - state._tbaLastFreshMs)}`);
    }

    if (isLocalEpaEnabled()) {
        if (state._localEpaLastMs) parts.push(`Local EPA: ${_fmtAgo(now - state._localEpaLastMs)}`);
    } else {
        if (state._statboticsJitterFireAt) {
            const inMin = Math.ceil(Math.max(0, state._statboticsJitterFireAt - now) / 60_000);
            parts.push(`Statbotics: updating in ~${inMin}m`);
        } else if (state._statboticsLastMs) {
            parts.push(`Statbotics: ${_fmtAgo(now - state._statboticsLastMs)}`);
        }
    }

    el.textContent = parts.join('  ·  ');
}

export async function _runTBASyncs() {
    state._tbaGotFreshData = false;
    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    const hasSchedule = eventKey
        ? (await db.matches.where('eventKey').equals(eventKey).count()) > 0
        : false;

    if (!hasSchedule) {
        // No schedule yet — try to fetch it first
        await window.syncTBAMatches();
        const nowHasSchedule = eventKey
            ? (await db.matches.where('eventKey').equals(eventKey).count()) > 0
            : false;
        if (!nowHasSchedule) return;
        // Schedule just loaded with fresh data — run OPR and EPA immediately
        // (don't re-call syncTBAMatches; it would 304 and suppress the EPA run)
        await window.syncTBAOPR();
        if (isLocalEpaEnabled()) await computeLocalEPA();
        else _scheduleJitteredStatbotics();
        return;
    }

    await window.syncTBAOPR();
    await window.syncTBAMatches();
    if (state._tbaGotFreshData) {
        if (isLocalEpaEnabled()) await computeLocalEPA();
        else _scheduleJitteredStatbotics();
    }
}

export function _updateAutoSyncStatus() {
    const el = document.getElementById('autoSyncStatus');
    if (!el) return;
    const m = Math.floor(state._autoSyncCountdown / 60);
    const s = String(state._autoSyncCountdown % 60).padStart(2, '0');
    el.textContent = `Next sync in ${m}:${s}`;
}

window.toggleAutoSync = function () {
    if (state._autoSyncTimer) {
        clearInterval(state._autoSyncTimer);
        clearInterval(state._autoSyncTick);
        clearTimeout(state._statboticsJitterTimer);
        state._autoSyncTimer         = null;
        state._autoSyncTick          = null;
        state._statboticsJitterTimer  = null;
        state._statboticsJitterFireAt = null;
        const btn = document.getElementById('autoSyncBtn');
        const sel = document.getElementById('autoSyncInterval');
        if (btn) { btn.textContent = 'Start Auto-Sync'; btn.style.background = '#059669'; }
        if (sel) sel.disabled = false;
        const status = document.getElementById('autoSyncStatus');
        if (status) status.textContent = '';
        _updateSyncDataStatus();
    } else {
        const minutes = parseInt(document.getElementById('autoSyncInterval')?.value || '5', 10);
        const totalSeconds = minutes * 60;
        state._autoSyncCountdown = totalSeconds;

        // TBA immediately; if fresh data comes back, triggers local EPA or jittered Statbotics
        _runTBASyncs();
        // Statbotics baseline — skipped when local EPA mode is active
        if (!isLocalEpaEnabled()) {
            window.syncStatboticsLive().then(() => {
                state._statboticsLastMs = Date.now();
                _updateSyncDataStatus();
            });
        }

        state._autoSyncTimer = setInterval(() => {
            state._autoSyncCountdown = totalSeconds;
            _runTBASyncs();
        }, totalSeconds * 1000);

        state._autoSyncTick = setInterval(() => {
            state._autoSyncCountdown = Math.max(0, state._autoSyncCountdown - 1);
            _updateAutoSyncStatus();
            _updateSyncDataStatus();
        }, 1000);

        const btn = document.getElementById('autoSyncBtn');
        const sel = document.getElementById('autoSyncInterval');
        if (btn) { btn.textContent = 'Stop Auto-Sync'; btn.style.background = '#ef4444'; }
        if (sel) sel.disabled = true;
        _updateAutoSyncStatus();
    }
};

window.syncTBAOPR = async function () {
    const eventKey = document.getElementById('eventKeyInput').value.trim().toLowerCase();
    if (!eventKey) return alert("Please enter an Event Key.");
    const statusDiv = document.getElementById('status');
    statusDiv.innerText = "Fetching TBA OPR & COPR data...";
    try {
        const [oprData, coprData] = await Promise.all([
            fetchTBA(`/event/${eventKey}/oprs`),
            fetchTBA(`/event/${eventKey}/coprs`)
        ]);
        if (!oprData?.oprs) throw new Error("No OPR data found. Event may not have played yet.");

        // Detect component fields from COPRs response
        let autoMap = null, teleopMap = null, endgameMap = null;
        if (coprData && typeof coprData === 'object' && !coprData.Errors) {
            const keys = Object.keys(coprData);
            console.log('[TBA COPRs] Available components:', keys.join(', '));
            // Which COPR components make up each period is game knowledge: see
            // coprComponents in games/<year>.js. Without one, guess the common names.
            const comps = getGameConfig(eventKey)?.coprComponents ?? {
                auto:    [['totalAutoPoints', 'autoPoints'].find(k => keys.includes(k))],
                teleop:  [['totalTeleopPoints', 'teleopPoints'].find(k => keys.includes(k))],
                endgame: [],
            };
            // Sum the listed components per team; null when none of them is present.
            const sumCopr = fields => {
                const maps = (fields || []).map(f => f && coprData[f]).filter(Boolean);
                if (!maps.length) return null;
                const teamKeys = new Set(maps.flatMap(mp => Object.keys(mp)));
                return Object.fromEntries([...teamKeys].map(k => [k, maps.reduce((s, mp) => s + (mp[k] || 0), 0)]));
            };
            autoMap = sumCopr(comps.auto);
            teleopMap = sumCopr(comps.teleop);
            endgameMap = sumCopr(comps.endgame);
        }

        const teamKeys = Object.keys(oprData.oprs).sort();
        const records = teamKeys.map(key => ({
            teamNumber: parseInt(key.replace('frc', '')),
            teamKey: key,
            eventKey,
            opr: +(oprData.oprs[key] || 0).toFixed(2),
            dpr: +(oprData.dprs[key] || 0).toFixed(2),
            ccwm: +(oprData.ccwms[key] || 0).toFixed(2),
            autoOPR: autoMap ? +(autoMap[key] || 0).toFixed(2) : null,
            teleopOPR: teleopMap ? +(teleopMap[key] || 0).toFixed(2) : null,
            endgameOPR: endgameMap ? +(endgameMap[key] || 0).toFixed(2) : null,
            lastUpdated: Date.now()
        }));
        await db.tbaTeams.bulkPut(records);
        setSyncTimestamp('tbaOPR');
        statusDiv.innerText = `✅ TBA OPR synced for ${records.length} teams.`;
        await displayTBATeams();
        _setSnapshotStale(true);
    } catch (err) {
        console.error(err);
        statusDiv.innerText = `❌ TBA OPR Sync Failed: ${err.message}`;
    }
};

window.syncTBAMatches = async function () {
    const eventKey = document.getElementById('eventKeyInput').value.trim().toLowerCase();
    if (!eventKey) return alert("Please enter an Event Key.");
    const statusDiv = document.getElementById('status');
    statusDiv.innerText = "Fetching full match data from TBA...";
    try {
        const matches = await fetchTBA(`/event/${eventKey}/matches`);
        if (!Array.isArray(matches)) throw new Error("Invalid match data from TBA.");

        // Snapshot already-scored matches before overwriting, for new-score notifications
        const scoredBefore = new Set(
            (await db.matches.where('eventKey').equals(eventKey).toArray())
                .filter(m => m.redScore > -1).map(m => m.key)
        );

        const records = matches.map(m => ({
            key: m.key,
            eventKey,
            compLevel: m.comp_level,
            matchNumber: m.match_number,
            setNumber: m.set_number ?? null,
            red: (m.alliances?.red?.team_keys || []).map(k => k.replace('frc', '')),
            blue: (m.alliances?.blue?.team_keys || []).map(k => k.replace('frc', '')),
            redScore: m.alliances?.red?.score ?? -1,
            blueScore: m.alliances?.blue?.score ?? -1,
            redBreakdown: m.score_breakdown?.red || null,
            blueBreakdown: m.score_breakdown?.blue || null,
            predictedTime: m.predicted_time || null,
            actualTime: m.actual_time || null,
            videos: (m.videos || []).filter(v => v.type === 'youtube').map(v => v.key),
        }));
        await db.matches.bulkPut(records);

        // Notify for each newly posted score that involves the focused team
        const focused = window.currentFocusedTeam;
        if (focused) {
            for (const r of records) {
                if (r.redScore > -1 && !scoredBefore.has(r.key)) {
                    const allTeams = [...(r.red || []), ...(r.blue || [])];
                    if (allTeams.includes(focused)) {
                        const notifId = `score-${r.key}`;
                        if (!_firedNotifIds.has(notifId)) {
                            _firedNotifIds.add(notifId);
                            const redWon = r.redScore > r.blueScore;
                            const result = redWon ? 'Red wins' : r.blueScore > r.redScore ? 'Blue wins' : 'Tie';
                            fireNotif(
                                `QM ${r.matchNumber} scored — ${result}`,
                                `${r.redScore}–${r.blueScore} · Red: ${(r.red||[]).join(', ')} · Blue: ${(r.blue||[]).join(', ')}`,
                                notifId
                            );
                        }
                    }
                }
            }
        }

        setSyncTimestamp('tbaMatches');
        state.watchListDirty = true;
        const qualCount = records.filter(r => r.compLevel === 'qm').length;
        const playoffCount = records.length - qualCount;
        statusDiv.innerText = `✅ TBA Matches synced (${qualCount} qual${playoffCount ? `, ${playoffCount} playoff` : ''}).`;
        displaySchedule();
        maybeAutoActivateNexus();
        startNexusDirectPolling();
        check1768QueueNotifications();

        // Auto-fetch webcasts if they haven't been stored yet for this event
        if (!JSON.parse(localStorage.getItem(`webcasts_${eventKey}`) || '[]').length) {
            _fetchAndStoreWebcasts(eventKey).catch(e => console.warn('Could not fetch webcasts:', e));
        }
    } catch (err) {
        console.error(err);
        statusDiv.innerText = `❌ TBA Matches Sync Failed: ${err.message}`;
    }
};
