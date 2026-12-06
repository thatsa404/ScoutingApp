// Tools > Tracks tab: the robot tracker's work queue, with Relay and Curation sub-tabs
// (relay control, the match table, gallery review). Registers window.toggleTracksBySpeed
// and window.inspectMatchAt; initTracksTab() is called once from src/main.js.
//
// One place to see what the tracker has done and what still needs a human, so nobody
// has to type a relay URL or a match key. Every action here is a deep link that carries
// the relay address and the match id, because the person doing the work is usually on a
// phone in a venue and typing a workers.dev URL on a phone is its own small punishment.
//
// State comes from two independent places and they mean different things:
//   public/tracks/index.json  what has been EXPORTED (finished, routes viewable)
//   the relay's /index        what is IN FLIGHT (bundle waiting, answer returned)
// A match can be in either, both, or neither.

import { navLayerClosed } from '../../core/nav.js';
import { relayUrl, RELAY_BAKED, _relayIndex, RELAY_KEY } from '../../api/relay.js';
import { refreshAgentDetected, renderRelayControl, startRelayPanelRefresh, galleryScopeEvent, _agentStatusDoc, agentDetectedSet } from './relay-control.js';
import { hydrateGalleryAnswersV2, galleryReviewItemsV2, galleryAllianceReviewStats, renderGalleryReviewQueueV2 } from './gallery-review.js';
import { galleryEsc } from '../../core/format.js';
import { INSPECT_FAST } from '../../analytics/tracks/inspect.js';
import { db } from '../../core/db.js';
import { loadMatchTracks, loadTracksManifest } from './tracks-data.js';
import { paintOfflineRoutes } from './offline-routes.js';
import { openRouteInspector } from './inspector.js';

let _tracksBySpeed = false;

window.toggleTracksBySpeed = () => { _tracksBySpeed = !_tracksBySpeed; renderTracksTab(); };

// Open the route inspector for a match straight from the Tracks table, at a given
// moment (the Max speed cell passes its time) or from the start.
window.inspectMatchAt = async (matchKey, t) => {
    const doc = await loadMatchTracks(matchKey);
    if (!doc) return;
    openRouteInspector(doc, matchKey, { tNow: t });
};

// Match-table filters live at module scope: Refresh, Save and the speed ranking all
// re-render the whole tab, and a filter that reset each time would be a filter nobody uses.
let _trkFilter = { state: 'all', team: '' };

// v2: the first version saved the tab on EVERY render, so every device already holds
// 'relay' and would never see the new Curation default.
export const TRK_SUBTAB_KEY = 'rtrackSubtabV2';

export const TRK_STATES = [
    ['attention', 'Needs attention'],
    ['needs', 'Needs curation'],
    ['bundle', 'Bundle waiting · re-curate'],
    ['rerun', 'Curated · awaiting rerun'],
    ['curated', 'Published · curated'],
    ['auto', 'Published · auto'],
    ['live', 'Published · live, uncommitted'],
    ['detected', 'Detected · awaiting bundle'],
    ['none', 'No tracks'],
];

// "Needs attention" is the union a curator is usually asking for: work a person has to do.
export const trkStateMatches = (sk, want) => want === 'all' || want === sk
    || (want === 'attention' && (sk === 'needs' || sk === 'bundle' || sk === 'rerun'));

export async function renderTracksTab() {
    const host = document.getElementById('tools-tab-tracks');
    if (!host) return;
    navLayerClosed('galleryReview');     // re-rendering the tab dismisses an open review panel
    const relay = relayUrl();
    const eventKey = (document.getElementById('eventKeyInput')?.value || '').trim().toLowerCase();

    // TWO SUB-TABS. Relay holds everything that drives the home machine (the relay URL, the
    // control panel, cameras); Curation holds the work a person does (match bundles, the
    // gallery review queue). The status line and Refresh stay above both.
    host.innerHTML = `
      <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:12px;">
        <div class="trk-subtabs" id="trkSubtabs">
          <button class="trk-subtab-btn" data-sub="curation">Curation</button>
          <button class="trk-subtab-btn" data-sub="relay">Relay</button>
        </div>
        <span id="trkRelayNote" style="font-size:0.8em;flex:1;min-width:160px;"></span>
        <button id="trkRefresh" style="padding:8px 12px;border-radius:6px;border:1px solid #2563eb;
                background:#2563eb;color:#fff;cursor:pointer;font-weight:600;">Refresh</button>
      </div>
      <div id="trkOffline" style="font-size:0.76em;color:#64748b;margin:-6px 0 10px;"></div>
      <div id="trkPaneRelay">
        ${RELAY_BAKED ? '' : `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:12px;">
          <input id="trkRelay" value="${relay}" placeholder="https://rtrack-relay.<you>.workers.dev"
                 style="flex:1;min-width:240px;background:#0f172a;color:#e2e8f0;border:1px solid #334155;
                        border-radius:6px;padding:8px 10px;font-size:0.85em;">
          <button id="trkSave" style="padding:8px 12px;border-radius:6px;border:1px solid #334155;
                  background:transparent;color:#94a3b8;cursor:pointer;">Save</button>
        </div>`}
        <div id="trkControl"></div>
        <div id="trkCameras"></div>
        <p id="trkRelayHelp" style="font-size:0.76em;color:#64748b;margin-top:12px;"></p>
      </div>
      <div id="trkPaneCuration">
        <div id="trkBody" style="color:#94a3b8;">Loading…</div>
      </div>`;

    paintOfflineRoutes();
    const setSub = (name) => {
        document.getElementById('trkPaneRelay').style.display = name === 'relay' ? 'block' : 'none';
        document.getElementById('trkPaneCuration').style.display = name === 'curation' ? 'block' : 'none';
        host.querySelectorAll('#trkSubtabs button').forEach(b =>
            b.classList.toggle('active', b.dataset.sub === name));
    };
    // Remembered only when chosen, so the default (Curation -- what most people open this
    // tab for) is what anyone sees until they pick Relay themselves.
    host.querySelectorAll('#trkSubtabs button').forEach(b => b.onclick = () => {
        try { localStorage.setItem(TRK_SUBTAB_KEY, b.dataset.sub); } catch { /* private window */ }
        setSub(b.dataset.sub);
    });
    let remembered = null;
    try { remembered = localStorage.getItem(TRK_SUBTAB_KEY); } catch { /* ignore */ }
    setSub(remembered === 'relay' ? 'relay' : 'curation');

    if (!RELAY_BAKED) document.getElementById('trkSave').onclick = () => {
        localStorage.setItem(RELAY_KEY, document.getElementById('trkRelay').value.trim());
        renderTracksTab();
    };
    document.getElementById('trkRefresh').onclick = () => renderTracksTab();

    const body = document.getElementById('trkBody');
    const [man, items, matches] = await Promise.all([
        loadTracksManifest(true),
        _relayIndex(relay),
        (async () => {
            try {
                return eventKey
                    ? await db.matches.where('eventKey').equals(eventKey).toArray()
                    : await db.matches.toArray();
            } catch { return []; }
        })(),
    ]);

    const pub = new Map((man.matches || []).map(m => [m.key, m]));
    // RELAY TRACKS COUNT AS PUBLISHED. rtrack.export posts routes to the relay as it
    // writes public/tracks/, so a match finishes and is viewable long before anyone
    // commits the manifest -- and this tab read ONLY the committed manifest. The result
    // was a match that had been curated, solved, exported and pushed still showing
    // "curated · awaiting rerun" with no Routes link, which is the opposite of the
    // truth and exactly the feedback the watcher exists to provide.
    const relayTracks = new Map(
        (items || []).filter(it => it.kind === 'tracks' && it.id).map(it => [it.id, it]));
    const onRelay = new Map();
    for (const it of items || []) onRelay.set(`${it.kind}:${it.id}`, it);
    // Before the gallery queue and the match table: whether the home machine is even
    // alive decides how to read everything below it.
    await refreshAgentDetected(relay, items);
    renderRelayControl('trkControl', relay, items);
    startRelayPanelRefresh(relay);

    const gal = (man.gallery || {})[eventKey] || {};
    const galleryReviews = relay
        ? await hydrateGalleryAnswersV2(relay,
            galleryReviewItemsV2(items || [], galleryScopeEvent(eventKey))) : [];
    const allianceReviewStats = galleryAllianceReviewStats(galleryReviews, matches);

    // Union of THREE sources, and the third is the one that matters most here:
    //   db.matches   the schedule — quals only, syncTBAMatches drops playoffs
    //   manifest     what has been exported and published
    //   the relay    what is IN FLIGHT right now
    //
    // A match waiting to be curated is typically in NONE of the first two: it has not
    // been published (that is what curation unblocks) and, if it is a playoff, the
    // schedule never had it. Leaving the relay out of this set made exactly the rows
    // this tab exists to surface invisible -- 2026mawor_qm1 sat on the relay with a
    // bundle and never appeared.
    const relayKeys = (items || [])
        .filter(it => it.kind === 'bundle' || it.kind === 'answer' || it.kind === 'calib')
        .map(it => it.id);
    const keys = new Set([...matches.map(m => m.key), ...pub.keys(), ...relayKeys,
                          ...relayTracks.keys()]);
    const rows = [...keys]
        .filter(k => !eventKey || k.startsWith(eventKey + '_'))
        .map(k => {
            const dbm = matches.find(m => m.key === k);
            const p = pub.get(k);
            const rt = relayTracks.get(k);
            const teams = (p?.teams) || [...(dbm?.red || []), ...(dbm?.blue || [])].map(String);
            const known = teams.filter(t => gal[t]).length;
            const sameAllianceReviewed = teams.filter(teamValue => {
                const team = String(teamValue);
                const color = (dbm?.red || []).map(String).includes(team) ? 'red'
                    : (dbm?.blue || []).map(String).includes(team) ? 'blue' : null;
                return color && (allianceReviewStats.get(team)?.[color]?.size || 0) > 0;
            }).length;
            return {
                key: k, teams,
                published: !!p || !!rt,
                curated: !!p?.curated,
                // Live = on the relay but not in the committed manifest. Worth saying
                // out loud rather than smoothing over: it is the difference between
                // "viewable now" and "will survive a cache clear on someone else's
                // device", and it is the cue that public/tracks/ wants committing.
                live: !!rt && !p,
                // git stamps an ISO string, the relay a ms epoch. Both end up ms here;
                // prefer whichever is NEWER so a fresh relay push wins over a stale
                // commit rather than being masked by it.
                exportedAt: Math.max(p?.exportedAt ? Date.parse(p.exportedAt) : 0,
                                     rt?.at || 0) || null,
                custody: p?.meanCustody ?? rt?.meanCustody ?? null,
                // Fastest 1 s speed any route implies ({mps, team, t, acrossGap}), from
                // the manifest or, for a live route, the relay index.
                maxSpeed: p?.maxSpeed ?? rt?.maxSpeed ?? null,
                // curator labels that contradict each other: {n, t of the first}
                labelConflicts: rt?.labelConflicts ?? p?.labelConflicts ?? null,
                bundle: onRelay.get(`bundle:${k}`) || null,
                answer: onRelay.get(`answer:${k}`) || null,
                calib: onRelay.get(`calib:${k}`) || null,
                known, sameAllianceReviewed, total: teams.length,
                n: dbm?.matchNumber ?? p?.matchNumber ?? 0,
            };
        })
        .sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true }));
    // Rank by fastest implied speed on request: the matches most likely to hold a swap
    // between robots far apart come first. Clicking the column header toggles it.
    if (_tracksBySpeed) rows.sort((a, b) => (b.maxSpeed?.mps ?? -1) - (a.maxSpeed?.mps ?? -1));

    const noRows = !rows.length;

    const relayNote = relay
        ? (items ? `<span style="color:#22c55e;">relay reachable · ${items.length} item(s)</span>`
                 : `<span style="color:#f59e0b;">relay not reachable — in-flight work will not show</span>`)
        : `<span style="color:#f59e0b;">no relay configured — showing published tracks only</span>`;
    document.getElementById('trkRelayNote').innerHTML = relayNote;

    const multiEvent = new Set(rows.map(r => r.key.split('_')[0])).size > 1;

    const pill = (txt, col) =>
        `<span style="display:inline-block;padding:2px 7px;border-radius:999px;font-size:0.72em;
         font-weight:700;border:1px solid ${col};color:${col};white-space:nowrap;">${txt}</span>`;

    const act = (txt, href, primary) =>
        // ONE TAB PER TOOL, reused: the curator (or calibrator) for the next match opens in
        // the same tab rather than stacking a new one per click. No `noopener` -- these are
        // this app's own pages, and the curator's Back needs window.opener to return here.
        `<a href="${href}" target="rtrack-${String(href).split('?')[0].split('/').pop().replace('.html', '')}" style="display:inline-block;
          padding:5px 10px;border-radius:6px;font-size:0.78em;text-decoration:none;
          border:1px solid ${primary ? '#2563eb' : '#334155'};
          background:${primary ? '#2563eb' : 'transparent'};
          color:${primary ? '#fff' : '#94a3b8'};font-weight:${primary ? 600 : 400};">${txt}</a>`;

    const base = import.meta.env.BASE_URL;
    const q = (page, idParam, id) =>
        `${base}rtrack/${page}.html?relay=${encodeURIComponent(relay)}&${idParam}=${encodeURIComponent(id)}`;

    // Camera-level work, listed on its own and deliberately NOT event-filtered: a
    // camera id is whatever the calibration was named after, often a bare video id, and
    // filtering these by event prefix is what hid 2026mawor's only camera. Anything the
    // relay holds a calib frame for can be calibrated or have occluders drawn on it.
    const cams = (items || []).filter(it => it.kind === 'calib').map(it => it.id).sort();
    // Where each camera's review round trip stands. The relay says whether points are
    // waiting (posted after the bundle); the agent says what applying them did -- and
    // above all whether the FLOOR moved, because that is the one outcome that changes
    // where already-published routes should be.
    const calibAt = new Map((items || []).filter(it => it.kind === 'calib').map(it => [it.id, it.at || 0]));
    const pointsAt = new Map((items || []).filter(it => it.kind === 'points').map(it => [it.id, it.at || 0]));
    const calState = (_agentStatusDoc && _agentStatusDoc.calibration) || {};
    const calibCell = id => {
        const st = calState[id] || {};
        const p = pointsAt.get(id) || 0, c = calibAt.get(id) || 0;
        if (p && p > c) return pill('points sent · applying', '#f59e0b');
        if (st.state === 'failed')
            return `<span style="color:#f87171;" title="${galleryEsc(st.error || '')}">fit failed: ${galleryEsc((st.error || '').slice(0, 60))}</span>`;
        if (st.state === 'applied') {
            const fs = st.floorShift;
            const floor = fs ? `floor moved ${(fs.maxM * 100).toFixed(1)} cm max` : 'floor not compared';
            const err = st.reprojErrorM?.mean != null ? ` · ${(st.reprojErrorM.mean * 100).toFixed(1)} cm fit` : '';
            return `<span style="color:${st.floorMoved ? '#fbbf24' : '#22c55e'};"
                title="${st.floorMoved ? 'The floor fit changed: routes already published for this camera used the previous calibration.' : 'Floor unchanged, so published routes are unaffected.'}">
                ${st.aprilTags || 0} tag${st.aprilTags === 1 ? '' : 's'} · ${floor}${err}</span>`
                + (st.floorMoved ? ` <span style="color:#fbbf24;">· re-project to use it</span>` : '');
        }
        return st.state === 'awaiting points' ? '<span style="color:#93c5fd;">ready to review</span>'
                                              : '<span style="color:#64748b;">—</span>';
    };
    const occlOn = new Set((items || []).filter(it => it.kind === 'occl').map(it => it.id));
    document.getElementById('trkCameras').innerHTML = cams.length ? `
      <details data-rtrack-section="cameras" class="trk-box">
      <summary style="cursor:pointer;font-size:0.9em;font-weight:700;color:#e2e8f0;">Cameras</summary>
      <p style="margin:8px 0;font-size:0.76em;color:#64748b;">
        Done once per camera, then reused by every match shot on it.</p>
      <div class="trk-scroll"><table style="width:100%;border-collapse:collapse;font-size:0.86em;">
        <tr style="color:#64748b;text-align:left;">
          <th style="padding:6px 4px;">Camera</th>
          <th style="padding:6px 4px;">Calibration</th>
          <th style="padding:6px 4px;">Occluders</th>
          <th style="padding:6px 4px;text-align:right;">Actions</th>
        </tr>
        ${cams.map(id => `<tr style="border-top:1px solid #1e293b;">
          <td style="padding:7px 4px;font-weight:600;">${id}</td>
          <td style="padding:7px 4px;font-size:0.9em;">${calibCell(id)}</td>
          <td style="padding:7px 4px;">${occlOn.has(id)
              ? pill('sent · pull with wait-occl', '#22c55e')
              : '<span style="color:#64748b;">not drawn</span>'}</td>
          <td style="padding:7px 4px;text-align:right;white-space:nowrap;">
            ${act('Calibrate', q('calibrate', 'video', id), false)}
            ${act('Occluders', q('occluders', 'video', id), false)}
          </td>
        </tr>`).join('')}
      </table></div></details>` : '';
    document.getElementById('trkRelayHelp').innerHTML = `
        <b>Cameras</b> lists every camera the relay holds a frame for, pushed with
        <code>rtrack.relay push-calib &lt;camera&gt;</code>. Both tools describe the
        CAMERA, not the match, so they are done once and reused across every match shot
        on it: a calibration maps pixels to field metres, occluders mark what robots
        disappear behind. Drawn occluders come back with
        <code>rtrack.relay wait-occl &lt;camera&gt;</code>, which writes
        <code>calib/&lt;camera&gt;_occluders.json</code> -- the name the solver looks for
        on its own. Keep the camera id in the tool EXACTLY as listed here, or the file
        lands under a name nothing reads.`;

    // Sections remember open/closed across renders, in whichever sub-tab they sit.
    const restoreSections = () => host.querySelectorAll('details[data-rtrack-section]').forEach(section => {
        const key = `rtrackSection:${section.dataset.rtrackSection}`;
        section.open = localStorage.getItem(key) !== 'closed';
        section.ontoggle = () => localStorage.setItem(key, section.open ? 'open' : 'closed');
    });

    if (noRows) {
        body.innerHTML = `<p>No matches for ${eventKey || 'any event'} yet.
          Set an event key on the Home tab, or publish tracks to <code>public/tracks/</code>.</p>`;
        restoreSections();
        return;
    }

    // Every row's state, worked out ONCE: the table draws from this list, and the state
    // filter needs the same answer the pill shows.
    const detectedSet = agentDetectedSet(eventKey);
    const decorated = rows.map(r => {
        // PUBLISHED IS TERMINAL unless an answer arrived after it was built.
        // Answers are not deleted from the relay when consumed, so testing
        // "an answer exists" first left finished matches reading "awaiting rerun"
        // permanently. Compare timestamps instead: only a newer answer means work
        // is outstanding. Missing timestamps fall back to trusting the publish,
        // because a stale "pending" is more misleading than a stale "done" here.
        const answerNewer = r.answer?.at && r.exportedAt
            ? r.answer.at > r.exportedAt
            : (!!r.answer && !r.published);
        // A bundle only means WORK WAITING if it is newer than the last publish
        // AND has not already been answered. Bundles outlive their own usefulness:
        // they sit on the relay for the full 24 h TTL, so after a curator answers
        // one and the watcher republishes, the bundle is still there -- and a
        // naive "bundle exists" test then shows every finished match as needing
        // re-curation, which it did for all eleven 2026mawor matches at once.
        //
        // Two clocks settle it. A bundle pushed AFTER the last publish is a
        // genuine new pass (that is exactly how these were rebuilt). An answer
        // arriving after that bundle means the pass is done, whatever the bundle's
        // continued presence suggests.
        const bundleIsNew = r.bundle?.at && r.exportedAt
            ? r.bundle.at > r.exportedAt
            : !!r.bundle && !r.published;
        const answeredIt = r.answer?.at && r.bundle?.at
            ? r.answer.at > r.bundle.at
            : !!r.answer;
        const outstanding = bundleIsNew && !answeredIt;
        const [sk, stateHtml] = answerNewer ? ['rerun', pill('curated · awaiting rerun', '#a78bfa')]
            : outstanding ? (r.published ? ['bundle', pill('bundle waiting · re-curate', '#f59e0b')]
                                         : ['needs', pill('NEEDS CURATION', '#f59e0b')])
            : r.live ? ['live', pill('published · live, uncommitted', '#2dd4bf')]
            : r.published ? (r.curated ? ['curated', pill('published · curated', '#22c55e')]
                                       : ['auto', pill('published · auto', '#60a5fa')])
            // Below published, above nothing: detection is real progress but it
            // is not a route, and conflating the two would overstate it.
            : detectedSet.has(String(r.key).split('_').slice(1).join('_'))
                ? ['detected', pill('detected · awaiting bundle', '#818cf8')]
            : ['none', pill('no tracks', '#475569')];
        return { r, outstanding, sk, stateHtml };
    });
    const counts = {};
    decorated.forEach(d => { counts[d.sk] = (counts[d.sk] || 0) + 1; });
    counts.attention = (counts.needs || 0) + (counts.bundle || 0) + (counts.rerun || 0);

    const rowHtml = ({ r, outstanding, stateHtml }) => {
        // WHAT THE ROUTE'S IDENTITY RESTS ON. A published route solved against a
        // full gallery and one solved from the curator's anchors alone are different
        // claims, and until now they rendered identically. Appearance is an
        // enhancement rather than a gate, so anchors-only is a normal state -- it just
        // must not be mistaken for the stronger one.
        const ev = r.identityEvidence;
        const evidence = !r.published || !ev ? ''
            : ev === 'curated+reviewed-gallery'
                ? `<span title="Solved with prototypes from curated matches plus reviewed gallery crops" style="color:#22c55e;font-size:0.82em;">gallery + review</span>`
            : ev === 'curated-gallery'
                ? `<span title="Solved with prototypes from this event's curated matches (no reviewed crops for these teams yet)" style="color:#22c55e;font-size:0.82em;">curated gallery</span>`
            : ev === 'reviewed-gallery'
                ? `<span title="Solved with reviewed gallery prototypes" style="color:#22c55e;font-size:0.82em;">gallery</span>`
            : ev === 'legacy-gallery'
                ? `<span title="Solved with the per-event centroid gallery" style="color:#60a5fa;font-size:0.82em;">event gallery</span>`
                : `<span title="No appearance evidence was available; identity came from curator anchors only. The route is usable but weaker than a gallery-backed solve." style="color:#fbbf24;font-size:0.82em;">anchors only</span>`;
        const ms = r.maxSpeed;
        const speed = ms && ms.mps != null
            ? `<a href="#" onclick="inspectMatchAt('${r.key}', ${Number(ms.t) || 0});return false;"
                  title="${galleryEsc(ms.team)} at ${ms.t} s${ms.acrossGap ? ', across a gap the tracker could not see' : ''} -- open the inspector there"
                  style="text-decoration:none;color:${ms.mps >= INSPECT_FAST ? '#f87171' : ms.mps >= 3.5 ? '#fbbf24' : '#94a3b8'};font-weight:${ms.mps >= INSPECT_FAST ? 700 : 400};">
                  ${ms.mps.toFixed(1)} m/s</a>
               <div style="font-size:0.78em;color:#64748b;">${galleryEsc(ms.team)} @ ${Number(ms.t).toFixed(0)}s${ms.acrossGap ? ' · gap' : ''}</div>`
            : '<span style="color:#475569;">—</span>';
        const lc = r.labelConflicts;
        const conflictsCell = lc && lc.n
            ? `<div><a href="#" onclick="inspectMatchAt('${r.key}', ${Number(lc.t) || 0});return false;"
                  title="Curator labels in this match that cannot all be right -- open the inspector at the first"
                  style="text-decoration:none;color:#f87171;font-size:0.82em;font-weight:700;">⚠ ${lc.n} label conflict${lc.n === 1 ? '' : 's'}</a></div>`
            : '';
        // Camera tools (Calibrate, Occluders) live in the Cameras section only: every
        // id with a calib frame is listed there, and repeating them per match made
        // every row twice as wide for a once-per-camera job.
        const link = (txt, js) => `<a href="#" onclick="${js};return false;"
             style="display:inline-block;padding:4px 9px;border-radius:6px;font-size:0.78em;
             text-decoration:none;border:1px solid #334155;color:#94a3b8;">${txt}</a>`;
        const acts = [
            r.bundle ? act('Curate', q('curate', 'match', r.key), outstanding) : '',
            r.published ? link('Routes', `viewMatchDetail('${r.key}')`) : '',
            r.published ? link('Inspect', `inspectMatchAt('${r.key}', null)`) : '',
            // Only where there is curation to undo: an answer was given, or the route says so.
            (r.curated || r.answer) ? `<a href="#" onclick="resetCuration('${r.key}');return false;"
                 title="Put the original bundle back on the relay and retire every answer given since"
                 style="display:inline-block;padding:4px 9px;border-radius:6px;font-size:0.78em;
                 text-decoration:none;border:1px solid #7f1d1d;color:#f87171;">Reset</a>` : '',
        ].filter(Boolean).join(' ');
        // Show the event prefix whenever more than one event is on screen. Two
        // different matches can share a suffix -- 2026necmp_f1m2 and
        // 2026mawor_f1m2 both render as "f1m2" -- and two identical-looking rows
        // with different numbers reads as a bug in the data rather than a bug in
        // the label.
        const label = multiEvent ? r.key : r.key.replace(/^[^_]+_/, '');
        return `<tr style="border-top:1px solid #1e293b;">
          <td style="padding:7px 4px;font-weight:600;" title="${galleryEsc(r.teams.join(', '))}">${label}</td>
          <td style="padding:7px 4px;">${stateHtml}${evidence ? '<div style="margin-top:2px;">' + evidence + '</div>' : ''}</td>
          <td style="padding:7px 4px;">${r.custody != null ? Math.round(100 * r.custody) + '%' : '—'}</td>
          <td style="padding:7px 4px;">${speed}${conflictsCell}</td>
          <td style="padding:7px 4px;text-align:right;"><div style="display:flex;gap:4px;flex-wrap:wrap;justify-content:flex-end;">${acts || '<span style="color:#475569;">—</span>'}</div></td>
        </tr>`;
    };

    body.innerHTML = `
      <details data-rtrack-section="matches" class="trk-box">
      <summary style="cursor:pointer;font-size:0.9em;font-weight:700;color:#e2e8f0;">Matches</summary>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:10px 0 8px;">
        <select id="trkFState" class="trk-filter" title="Filter by match state. Needs attention = needs curation, bundle waiting, or awaiting rerun.">
          <option value="all">All states (${decorated.length})</option>
          ${TRK_STATES.filter(([k]) => counts[k] || _trkFilter.state === k).map(([k, label]) =>
              `<option value="${k}">${label} (${counts[k] || 0})</option>`).join('')}
        </select>
        <input id="trkFTeam" class="trk-filter" inputmode="numeric" autocomplete="off"
               placeholder="team # (e.g. 1768)" value="${galleryEsc(_trkFilter.team)}"
               title="Only matches this team plays in. Several numbers separated by spaces or commas show matches with any of them; a partial number matches teams starting with it."
               style="width:150px;">
        <button id="trkFClear" class="trk-filter" style="cursor:pointer;">Clear</button>
        <span id="trkFCount" style="font-size:0.78em;color:#64748b;"></span>
      </div>
      <div id="trkMsg" style="font-size:0.8em;color:#94a3b8;margin:0 0 8px;"></div>
      <div class="trk-scroll"><table style="width:100%;border-collapse:collapse;font-size:0.86em;">
        <thead><tr style="color:#64748b;text-align:left;">
          <th style="padding:6px 4px;">Match</th>
          <th style="padding:6px 4px;">State</th>
          <th style="padding:6px 4px;" title="Share of the match each robot was tracked, averaged">Custody</th>
          <th style="padding:6px 4px;cursor:pointer;white-space:nowrap;" onclick="toggleTracksBySpeed()"
              title="Fastest 1 s average speed any route implies. Above ${INSPECT_FAST} m/s no FRC robot sustains -- usually an identity swap between robots far apart. Click to rank matches by it.">
            Max speed ${_tracksBySpeed ? '▼' : '⇅'}</th>
          <th style="padding:6px 4px;text-align:right;">Actions</th>
        </tr></thead>
        <tbody id="trkMatchRows"></tbody>
      </table></div></details>
      <p style="font-size:0.76em;color:#64748b;margin-top:12px;">
        <b>published · live, uncommitted</b> means the watcher finished the match and
        pushed its routes to the relay, where they are viewable now and for seven days.
        They become permanent when <code>public/tracks/</code> is committed &mdash; until
        then a device that never fetched them will not find them after the relay entry
        expires.
        <br><br>
        <b>Max speed</b> is the fastest 1 s average speed any robot's route implies, with
        gaps filled in straight lines. Above ${INSPECT_FAST} m/s is faster than FRC robots
        move -- usually two robots' identities swapped while far apart. Click it to open the
        route inspector at that moment; click the column header to rank matches by it. A
        swap between robots side by side leaves no spike, so a low number is not a clean bill.
      </p>`;

    // FILTERS redraw only the rows, never the tab: this tab's render re-fetches the relay,
    // and doing that per keystroke would drop focus from the box being typed in.
    const stateSel = body.querySelector('#trkFState'), teamIn = body.querySelector('#trkFTeam');
    const rowsEl = body.querySelector('#trkMatchRows'), countEl = body.querySelector('#trkFCount');
    stateSel.value = _trkFilter.state;
    if (stateSel.value !== _trkFilter.state) { _trkFilter.state = 'all'; stateSel.value = 'all'; }
    const drawRows = () => {
        const terms = _trkFilter.team.split(/[\s,]+/).filter(Boolean);
        const shown = decorated.filter(d => trkStateMatches(d.sk, _trkFilter.state)
            && (!terms.length || d.r.teams.some(t => terms.some(x => String(t).startsWith(x)))));
        rowsEl.innerHTML = shown.length ? shown.map(rowHtml).join('')
            : `<tr><td colspan="5" style="padding:14px 4px;color:#64748b;">No matches fit these filters.</td></tr>`;
        countEl.textContent = `${shown.length} of ${decorated.length} matches`;
    };
    stateSel.onchange = () => { _trkFilter.state = stateSel.value; drawRows(); };
    teamIn.oninput = () => { _trkFilter.team = teamIn.value.trim(); drawRows(); };
    body.querySelector('#trkFClear').onclick = () => {
        _trkFilter = { state: 'all', team: '' };
        stateSel.value = 'all'; teamIn.value = ''; drawRows();
    };
    drawRows();

    restoreSections();
    await renderGalleryReviewQueueV2(body, relay, items || [], matches, galleryReviews,
                                     galleryScopeEvent(eventKey));
}

// Called once at startup (src/main.js), where main.js used to run this inline.
// The curator's Back closes its tab and tells this one; the Tracks list may now be stale.
export function initTracksTab() {
    window.addEventListener('message', e => {
        if (e.origin !== location.origin || e.data?.type !== 'rtrack-curator-back') return;
        if (document.getElementById('tools-tab-tracks')) renderTracksTab();
    });
}
