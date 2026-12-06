// Team detail Routes tab: the team's auto routines, zone presence and a small-multiples grid
// of its tracked route in every match (from public/tracks/ and the relay). Writes
// state.routesRenderedFor as its render memo; the exported lets are the tab's two toggles.
// Registers window.toggleRoutesAllEvents, toggleRoutesAuto.

import { state } from '../../core/state.js';
import { autoRoutines, AR_MIN_OBS_S, AR_DT, autoSpanOf } from '../../analytics/tracks/auto-routines.js';
import { galleryEsc } from '../../core/format.js';
import { _trackSizeCanvas, renderFieldRoutes } from '../rtrack/field-render.js';
import { _trackNorm, applyFieldOrientation, isLogRoute } from '../../analytics/tracks/geometry.js';
import { ZN_COLOURS, ZN_NAMES, ZN_LONG_GAP, zonePresence, _znShares, ZN_BIN_M, ZN_HUB_LO, ZN_HUB_HI } from '../../analytics/tracks/zones.js';
import { loadTracksManifest, loadMatchTracks } from '../rtrack/tracks-data.js';
import { relayTracksIndex } from '../../api/relay.js';
import { db } from '../../core/db.js';
import { openRoutesFull } from '../rtrack/fullscreen.js';

// Off by default: routes belong to the event the user selected, same as every other
// surface in the app. The toggle exists because the opposite failure is real too -- a
// team whose only tracked match is at another event would otherwise show "no tracked
// matches" and look like the pipeline lost it. Scoped by default, never hidden silently:
// the count of what is being withheld is always on screen.
let routesShowAllEvents = false;

window.toggleRoutesAllEvents = function () {
    routesShowAllEvents = !routesShowAllEvents;
    state.routesRenderedFor = null;          // memo covers the toggle, so force a re-render
    if (state.activeTeamData) renderTeamRoutesTab(state.activeTeamData.teamNumber);
};

// Auto only. The match-detail view has had this since the scrubber was built, but the
// small-multiples grid on this tab is the surface where it actually earns its keep:
// comparing one team's opening 20 s across every match at the event is the question
// auto routes are FOR, and a full-match trace buries it under 140 s of teleop.
//
// Per-tab state rather than shared with the match view, because the two are looked at
// for different reasons and a toggle that follows you between them is a surprise.
let routesAutoOnly = false;

window.toggleRoutesAuto = function () {
    routesAutoOnly = !routesAutoOnly;
    state.routesRenderedFor = null;
    if (state.activeTeamData) renderTeamRoutesTab(state.activeTeamData.teamNumber);
};

// The routine cards at the top of a team's Routes tab.
export function renderAutoRoutines(host, docs, team, paints = [], explain = true) {
    const res = autoRoutines(docs, team);
    const total = res.routines.reduce((s, r) => s + r.members.length, 0);
    const colours = ['#60a5fa', '#f59e0b', '#34d399', '#f472b6', '#a78bfa', '#f87171', '#22d3ee', '#facc15'];
    const short = (k) => galleryEsc(String(k).replace(/^[^_]+_/, ''));
    const chip = (it) => `<span title="${it.alliance} alliance" style="display:inline-block;padding:1px 6px;border-radius:9px;font-size:11px;margin:2px 3px 0 0;
        border:1px solid ${it.alliance === 'blue' ? '#3b82f6' : '#ef4444'};color:#cbd5e1;">${short(it.key)}</span>`;
    const extra = [
        res.still.length ? `<b>${res.still.length}</b> did not move ${res.still.map(chip).join('')}` : '',
        res.notComparable.length ? `<b>${res.notComparable.length}</b> not comparable — tracked at different moments from every other auto ${res.notComparable.map(chip).join('')}` : '',
        res.tooLittle.length ? `<b>${res.tooLittle.length}</b> tracked for under ${AR_MIN_OBS_S} s ${res.tooLittle.map(chip).join('')}` : '',
        res.skipped.length ? `<b>${res.skipped.length}</b> match${res.skipped.length === 1 ? '' : 'es'} skipped: ${res.skipped.map(s => `${short(s.key)} (${galleryEsc(s.why)})`).join(', ')}` : '',
    ].filter(Boolean);
    host.innerHTML = `
      <div class="trk-box" style="margin-top:16px;">
        <div style="display:flex;gap:10px;align-items:baseline;flex-wrap:wrap;">
          <b style="font-size:14px;">Auto routines</b>
          <span style="font-size:12px;color:#94a3b8;">${res.routines.length
              ? `${res.routines.length} distinct routine${res.routines.length === 1 ? '' : 's'} seen across ${total} auto${total === 1 ? '' : 's'}`
              : 'No moving autos tracked well enough to group yet'}</span>
        </div>
        <div style="font-size:11px;color:#64748b;margin:4px 0 8px;line-height:1.5;${explain ? '' : 'display:none;'}">
          Each auto is the 20 s from the first robot motion, checked against the pause that follows.
          Blue matches are rotated 180° so every auto reads as the drive team saw it from behind its own
          driver station; the cards are drawn with that driver station on the <b>left</b> (the match maps
          below follow the camera instead). Chips are matches, outlined in the team's alliance colour.
          The bold line is the median of the runs at each moment, after lining them up in time (each shifted by up to
          2.4 s to match the others): solid where two or more runs back it, dashed where only one did. Faint lines
          are the individual runs; a dot marks a tracked start. Clicking a card opens the single run most like the rest.
          A routine seen once may be a real routine or a tracking mix-up.
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px;">
          ${res.routines.map((rt, i) => `
            <div>
              <div style="font-size:12px;margin-bottom:3px;">
                <b style="color:${colours[i % colours.length]};">Routine ${String.fromCharCode(65 + i)}</b>
                <span style="color:#94a3b8;"> · seen ${rt.members.length}×</span>
                <span style="color:#64748b;"> · ${rt.template.covered.toFixed(0)} s of the auto${rt.members.length > 1 ? `, ${rt.template.supported.toFixed(0)} s by 2+ runs` : ''}</span></div>
              <div class="arBox" data-i="${i}" title="Open the most typical run full screen"
                   style="position:relative;width:100%;border-radius:6px;overflow:hidden;cursor:zoom-in;">
                <img class="arImg" data-i="${i}" src="${import.meta.env.BASE_URL}${rt.medoid.doc.field.imageRef}" alt="field"
                     style="display:block;width:100%;height:auto;">
                <canvas class="arCv" data-i="${i}" style="position:absolute;inset:0;width:100%;height:100%;"></canvas>
              </div>
              <div>${rt.members.map(chip).join('')}</div>
            </div>`).join('')}
        </div>
        ${extra.length ? `<div style="font-size:11px;color:#94a3b8;margin-top:10px;line-height:1.8;">${extra.join('<br>')}</div>` : ''}
      </div>`;
    host.querySelectorAll('.arCv').forEach(cv => {
        const i = Number(cv.dataset.i), rt = res.routines[i];
        const img = host.querySelector(`.arImg[data-i="${i}"]`);
        const colour = colours[i % colours.length];
        const paint = () => {
            if (!_trackSizeCanvas(img, cv)) return;
            const ctx = cv.getContext('2d'), W = cv.width, H = cv.height, N = _trackNorm(rt.medoid.doc);
            ctx.clearRect(0, 0, W, H);
            // the individual runs, faint: each its own tracked stretches
            ctx.strokeStyle = colour; ctx.globalAlpha = 0.3; ctx.lineWidth = 1.2; ctx.setLineDash([]);
            for (const m of rt.members) {
                ctx.beginPath(); let pen = false;
                for (const p of m.R) {
                    if (!p) { pen = false; continue; }
                    const [nx, ny] = N(p[0], p[1]);
                    if (pen) ctx.lineTo(nx * W, ny * H); else ctx.moveTo(nx * W, ny * H);
                    pen = true;
                }
                ctx.stroke();
            }
            // the template, bold: runs of consecutive moments drawn as one stroke so a dash
            // pattern reads as dashes; solid where 2+ runs back it, dashed where one does
            const T = rt.template;
            ctx.globalAlpha = 1; ctx.lineWidth = 2.6;
            let run = [], runSolid = null;
            const flush = () => {
                if (run.length > 1) {
                    ctx.setLineDash(runSolid ? [] : [5, 4]);
                    ctx.beginPath();
                    run.forEach((q, k) => { const [nx, ny] = N(q[0], q[1]); if (k) ctx.lineTo(nx * W, ny * H); else ctx.moveTo(nx * W, ny * H); });
                    ctx.stroke();
                }
                run = []; runSolid = null;
            };
            for (let i = 0; i < T.pts.length; i++) {
                if (!T.pts[i]) { flush(); continue; }
                const solid = T.n[i] >= 2;
                if (run.length && solid !== runSolid) { const last = run[run.length - 1]; flush(); run = [last]; }
                runSolid = solid; run.push(T.pts[i]);
            }
            flush(); ctx.setLineDash([]);
            const f0 = T.pts.findIndex(Boolean);
            if (f0 >= 0 && f0 * AR_DT <= 1) {
                const [nx, ny] = N(T.pts[f0][0], T.pts[f0][1]);
                ctx.fillStyle = colour; ctx.beginPath(); ctx.arc(nx * W, ny * H, 4, 0, 2 * Math.PI); ctx.fill();
            }
            ctx.globalAlpha = 1;
        };
        if (img.complete && img.naturalWidth) paint(); else img.addEventListener('load', paint, { once: true });
        paints.push(paint);
        host.querySelector(`.arBox[data-i="${i}"]`).onclick = () => openRoutesFull(rt.medoid.doc, {
            teams: new Set([String(team)]), tNow: null, dots: false, tMax: autoSpanOf(rt.medoid.doc).t1,
            navKeys: docs.map(d => d.match?.key || d.key) });
    });
    return res;
}

// A stacked bar: per zone, the seen part solid and the filled parts lighter / hatched.
export function _znBar(p, height = 22) {
    const known = [0, 1, 2].map(z => p.seen[z] + p.gap[z] + p.long[z]);
    const all = known.reduce((s, x) => s + x, 0) + p.unknown;
    if (!all) return '<span style="color:#64748b;">no data</span>';
    const pct = v => (100 * v / all);
    const seg = (w, col, style, title) => w > 0
        ? `<div title="${title}" style="width:${w}%;background:${col};${style}"></div>` : '';
    return `<div style="display:flex;height:${height}px;border-radius:5px;overflow:hidden;background:#0f172a;border:1px solid #1e293b;">
        ${[0, 1, 2].map(z => [
            seg(pct(p.seen[z]), ZN_COLOURS[z], '', `${ZN_NAMES[z]}: ${pct(p.seen[z]).toFixed(0)}% seen`),
            seg(pct(p.gap[z]), ZN_COLOURS[z], 'opacity:.55;', `${ZN_NAMES[z]}: ${pct(p.gap[z]).toFixed(0)}% filled across short tracking gaps`),
            seg(pct(p.long[z]), ZN_COLOURS[z], 'opacity:.35;background-image:repeating-linear-gradient(45deg,rgba(0,0,0,.45) 0 3px,transparent 3px 7px);', `${ZN_NAMES[z]}: ${pct(p.long[z]).toFixed(0)}% filled across gaps over ${ZN_LONG_GAP} s`),
        ].join('')).join('')}
        ${seg(pct(p.unknown), '#334155', 'background-image:repeating-linear-gradient(45deg,#1e293b 0 3px,transparent 3px 7px);', `${pct(p.unknown).toFixed(0)}% unknown: before the first or after the last sighting`)}
      </div>`;
}

export function renderZonePresence(host, docs, team, paints, explain = true) {
    const res = zonePresence(docs, team);
    if (!res.matches.length) { host.innerHTML = '<p style="color:#94a3b8;margin-top:16px;">No tracked matches for this event.</p>'; return res; }
    const w = res.whole, sh = _znShares(w);
    const knownS = [0, 1, 2].reduce((s, z) => s + w.seen[z] + w.gap[z] + w.long[z], 0);
    const seenS = w.seen.reduce((s, x) => s + x, 0);
    const allS = knownS + w.unknown;
    const row = (label, p) => {
        const s = _znShares(p);
        return `<div style="display:grid;grid-template-columns:70px 1fr 150px;gap:8px;align-items:center;margin-top:6px;">
            <span style="font-size:12px;color:#94a3b8;">${label}</span>${_znBar(p, 16)}
            <span style="font-size:11px;color:#cbd5e1;font-variant-numeric:tabular-nums;">${s.map((v, z) => `<span style="color:${ZN_COLOURS[z]};">${Math.round(100 * v)}%</span>`).join(' · ')}</span></div>`;
    };
    host.innerHTML = `
      <div class="trk-box" style="margin-top:16px;">
        <div style="display:flex;gap:10px;align-items:baseline;flex-wrap:wrap;">
          <b style="font-size:14px;">Zone presence</b>
          <span style="font-size:12px;color:#94a3b8;">${res.matches.length} match${res.matches.length === 1 ? '' : 'es'}</span>
        </div>
        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:10px 0 8px;">
          ${[0, 1, 2].map(z => `<div style="border:1px solid #1e293b;border-radius:8px;padding:8px 10px;">
              <div style="font-size:11px;color:#94a3b8;">${ZN_NAMES[z]}</div>
              <div style="font-size:24px;font-weight:800;color:${ZN_COLOURS[z]};font-variant-numeric:tabular-nums;">${Math.round(100 * sh[z])}%</div>
            </div>`).join('')}
        </div>
        ${_znBar(w)}
        ${row('Auto', res.auto)}
        ${row('Teleop', res.teleop)}
        <div style="font-size:11px;color:#64748b;margin-top:8px;line-height:1.5;">
          ${explain ? '' : `Solid = seen (${Math.round(100 * seenS / allS)}% of the match); lighter / hatched = filled across tracking gaps; grey = unknown (${Math.round(100 * w.unknown / allS)}%).`}
          <span style="${explain ? '' : 'display:none;'}">Percentages are of the time the robot's whereabouts are known.
          Solid = seen (${Math.round(100 * seenS / allS)}% of the match); lighter = filled in across a tracking gap from the
          sightings either side (a check on hidden stretches of real track put this in the right zone 96% of the time for
          gaps up to 12 s); hatched = filled across a gap over ${ZN_LONG_GAP} s, less certain (85% at 20 s); grey = unknown,
          before the first or after the last sighting (${Math.round(100 * w.unknown / allS)}%).
          Gaps are filled rather than dropped because they are not random: robots disappear behind the hubs and into the
          far corners, inside the alliance zones, so counting only what is seen under-counts those zones.
          An identity mix-up in tracking shows up here as time in the wrong place.</span>
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:14px;margin-top:14px;">
          <div>
            <div style="font-size:12px;color:#94a3b8;margin-bottom:4px;">Where it spends its time — own zone on the left, blue matches rotated</div>
            <div class="znHeatBox" style="position:relative;width:100%;border-radius:6px;overflow:hidden;">
              <img class="znHeatImg" src="${import.meta.env.BASE_URL}${docs[0].field.imageRef}" alt="field" style="display:block;width:100%;height:auto;">
              <canvas class="znHeatCv" style="position:absolute;inset:0;width:100%;height:100%;"></canvas>
            </div>
          </div>
          <div>
            <div style="font-size:12px;color:#94a3b8;margin-bottom:4px;">By match</div>
            ${res.matches.map(m => {
                const s = _znShares(m.whole);
                return `<div style="display:grid;grid-template-columns:62px 1fr 104px;gap:6px;align-items:center;margin-top:4px;">
                  <span style="font-size:11px;color:#cbd5e1;border-left:3px solid ${m.alliance === 'blue' ? '#3b82f6' : '#ef4444'};padding-left:5px;">${galleryEsc(String(m.key).replace(/^[^_]+_/, ''))}</span>
                  ${_znBar(m.whole, 11)}
                  <span style="font-size:10px;font-variant-numeric:tabular-nums;">${s.map((v, z) => `<span style="color:${ZN_COLOURS[z]};">${Math.round(100 * v)}</span>`).join(' · ')}</span></div>`;
            }).join('')}
          </div>
        </div>
      </div>`;
    const img = host.querySelector('.znHeatImg'), cv = host.querySelector('.znHeatCv');
    const doc0 = docs[0];
    const paint = () => {
        if (!_trackSizeCanvas(img, cv)) return;
        const ctx = cv.getContext('2d'), W = cv.width, H = cv.height, N = _trackNorm(doc0);
        const [FL, FW] = doc0.field.sizeM;
        const nx = Math.ceil(FL / ZN_BIN_M), ny = Math.ceil(FW / ZN_BIN_M), grid = new Float32Array(nx * ny);
        for (const m of res.matches) for (const [x, y, wt] of m.cells) {
            const i = Math.min(nx - 1, Math.max(0, Math.floor(x / ZN_BIN_M))), k = Math.min(ny - 1, Math.max(0, Math.floor(y / ZN_BIN_M)));
            grid[k * nx + i] += wt;
        }
        const mx = Math.max(...grid) || 1;
        ctx.clearRect(0, 0, W, H);
        ctx.fillStyle = 'rgba(2,6,23,0.55)'; ctx.fillRect(0, 0, W, H);
        for (let k = 0; k < ny; k++) for (let i = 0; i < nx; i++) {
            const v = grid[k * nx + i]; if (!v) continue;
            const a = Math.sqrt(v / mx);                      // sqrt: keep brief visits visible
            const [x0, y0] = N(i * ZN_BIN_M, (k + 1) * ZN_BIN_M), [x1, y1] = N((i + 1) * ZN_BIN_M, k * ZN_BIN_M);
            ctx.fillStyle = `rgba(${Math.round(255 * Math.min(1, 2 * a))},${Math.round(255 * Math.max(0, 1.6 * a - 0.6))},${Math.round(80 * (1 - a))},${0.25 + 0.65 * a})`;
            ctx.fillRect(Math.min(x0, x1) * W, Math.min(y0, y1) * H, Math.abs(x1 - x0) * W + 0.5, Math.abs(y1 - y0) * H + 0.5);
        }
        ctx.strokeStyle = 'rgba(255,255,255,0.8)'; ctx.setLineDash([6, 4]); ctx.lineWidth = 1.5;
        for (const xl of [ZN_HUB_LO, ZN_HUB_HI]) {
            const [ax, ay] = N(xl, 0), [bx, by] = N(xl, FW);
            ctx.beginPath(); ctx.moveTo(ax * W, ay * H); ctx.lineTo(bx * W, by * H); ctx.stroke();
        }
        ctx.setLineDash([]);
        ctx.font = `bold ${Math.max(11, Math.round(W / 34))}px sans-serif`; ctx.textAlign = 'center';
        [[ZN_HUB_LO / 2, 0], [(ZN_HUB_LO + ZN_HUB_HI) / 2, 1], [(ZN_HUB_HI + FL) / 2, 2]].forEach(([xm, z]) => {
            const [px, py] = N(xm, FW - 0.35);
            ctx.fillStyle = ZN_COLOURS[z]; ctx.fillText(`${Math.round(100 * sh[z])}%`, px * W, py * H + 12);
        });
    };
    if (img.complete && img.naturalWidth) paint(); else img.addEventListener('load', paint, { once: true });
    paints.push(paint);
    return res;
}

// Small-multiples: this team's route in every tracked match.
export async function renderTeamRoutesTab(teamNumber) {
    const host = document.getElementById('tab-routes');
    if (!host) return;
    const team = String(teamNumber);
    const evKey = (document.getElementById('eventKeyInput')?.value || '')
        .trim().toLowerCase();
    // The memo has to cover the event key and the toggle, not just the team: both change
    // what this tab should show while the team stays the same.
    const memo = `${team}|${evKey}|${routesShowAllEvents}|${routesAutoOnly}`;
    if (state.routesRenderedFor === memo) return;   // memo, mirroring wlMatchesRenderedFor
    // Set AFTER the loads below, not here: loadMatchTracks clears this memo whenever it
    // caches a new match, so claiming it up front would have it cleared by our own
    // fetches and the tab would re-render on every open.
    host.innerHTML = `<p style="color:#94a3b8; margin-top:18px;">Loading…</p>`;

    const man = await loadTracksManifest();
    // RELAY ROUTES COUNT HERE TOO, as they do in the Tracks tab. The committed manifest
    // only lists what has been pushed to git, so a match the watcher had just published
    // showed under Tracks and never here. The relay index carries no team list, so it
    // comes from the synced schedule (quals) or, failing that, a copy already cached in
    // Dexie; a relay match with neither is skipped rather than downloaded blind.
    const listed = new Map((man.matches || []).map(r => [r.key, r]));
    let relayOnly = [];
    try { relayOnly = [...(await relayTracksIndex()).keys()].filter(k => !listed.has(k)); } catch {}
    if (relayOnly.length) {
        const teamsOf = new Map();
        try {
            (await db.matches.where('key').anyOf(relayOnly).toArray())
                .forEach(m => teamsOf.set(m.key, [...(m.red || []), ...(m.blue || [])].map(String)));
        } catch {}
        try {
            (await db.matchTracks.where('key').anyOf(relayOnly.filter(k => !teamsOf.has(k))).toArray())
                .forEach(d => teamsOf.set(d.key, (d.robots || []).map(r => String(r.team))));
        } catch {}
        for (const k of relayOnly) {
            if (teamsOf.has(k)) listed.set(k, { key: k, eventKey: k.split('_')[0], teams: teamsOf.get(k) });
        }
    }
    // A no-show (rtrack lists the team under `absent`) counts as a match of the team's:
    // it is a finding about that team, shown as such below rather than dropped.
    const forTeam = [...listed.values()]
        .filter(r => (r.teams || []).map(String).includes(team)
                  || (r.absent || []).map(String).includes(team))
        .sort((a, b) => String(a.key).localeCompare(String(b.key)));
    // Event comes from the match key's prefix when the manifest does not carry one --
    // rtrack names every match <event>_<comp><n>, which is the same split export.py uses.
    const evOf = r => String(r.eventKey || String(r.key).split('_')[0] || '');
    const inEvent = evKey ? forTeam.filter(r => evOf(r) === evKey) : forTeam;
    const elsewhere = forTeam.length - inEvent.length;
    const want = (routesShowAllEvents || !evKey) ? forTeam : inEvent;

    // Shown whenever another event has tracks for this team, in BOTH toggle states, so
    // the tab never just looks empty and never silently mixes events either.
    const allEventsBox = elsewhere > 0 ? `
        <label style="display:inline-flex; align-items:center; gap:7px;
                      color:#94a3b8; font-size:12px; cursor:pointer;">
          <input type="checkbox" id="routesAllEvents" ${routesShowAllEvents ? 'checked' : ''}
                 onchange="toggleRoutesAllEvents()" style="cursor:pointer;">
          Show ${elsewhere} match${elsewhere === 1 ? '' : 'es'} from other events
        </label>` : '';
    // Always offered, even with nothing loaded yet, so the empty state still tells the
    // reader the view exists.
    const autoBox = `
        <label style="display:inline-flex; align-items:center; gap:7px;
                      color:#94a3b8; font-size:12px; cursor:pointer;">
          <input type="checkbox" id="routesAutoOnly" ${routesAutoOnly ? 'checked' : ''}
                 onchange="toggleRoutesAuto()" style="cursor:pointer;">
          Auto only
        </label>`;
    const toggle = `<div style="display:flex; flex-wrap:wrap; gap:8px 18px;
                                align-items:center; margin-top:14px;">
                      ${autoBox}${allEventsBox}</div>`;

    if (!want.length) {
        host.innerHTML = `
            <p style="color:#94a3b8; margin-top:18px;">
              No tracked matches for ${team}${evKey ? ` at ${evKey}` : ''}.<br>
              <span style="font-size:12px;">
                ${elsewhere
                  ? `${elsewhere} tracked match${elsewhere === 1 ? '' : 'es'} at other events.`
                  : (man.matches || []).length
                    ? `${man.matches.length} match(es) published, none with this team.`
                    : 'Nothing published to public/tracks/ yet.'}
              </span>
            </p>${toggle}`;
        state.routesRenderedFor = memo;
        return;
    }

    const loaded = (await Promise.all(want.map(r => loadMatchTracks(r.key))))
        .filter(Boolean);
    if (!loaded.length) {
        host.innerHTML = `<p style="color:#94a3b8; margin-top:18px;">
            Tracks listed for ${team} but none could be loaded.</p>`;
        return;
    }
    // NO-SHOWS: scheduled, but curation never saw the robot on the field. They have no
    // route, so they are named here and kept out of the Auto / Full / Zones views, where
    // an empty field would read as a route that failed to load.
    const isNoShow = d => (d.absent || []).map(String).includes(team)
        && !(d.robots || []).some(r => String(r.team) === team);
    const noShows = loaded.filter(isNoShow);
    const mine = loaded.filter(d => !isNoShow(d));
    const noShowNote = noShows.length ? `
        <p style="color:#94a3b8; font-size:12px; margin:14px 0 0;"
           title="Scheduled, but never seen on the field during curation">
          <span style="color:#f59e0b; font-weight:700;">No-show</span> in
          ${noShows.map(d => String(d.match?.key || d.key).split('_').pop()).join(', ')}
          — not seen on the field during curation, so no route.</p>` : '';
    if (!mine.length) {
        host.innerHTML = `${noShowNote}${toggle}`;
        state.routesRenderedFor = memo;
        return;
    }

    // THREE VIEWS of the same matches: Auto (routines), Full (each match's whole route)
    // and Zones (time per zone). Panes are rendered up front but PAINTED when shown --
    // a canvas cannot size itself while its pane is display:none.
    host.innerHTML = `${allEventsBox ? `<div style="margin-top:14px;">${allEventsBox}</div>` : ''}${noShowNote}
        <div class="trk-subtabs" id="trSubtabs" style="margin-top:14px;">
          <button class="trk-subtab-btn" data-sub="auto">Auto</button>
          <button class="trk-subtab-btn" data-sub="full">Full</button>
          <button class="trk-subtab-btn" data-sub="zones">Zones</button>
        </div>
        <div id="trPaneAuto" class="trPane"><div id="arHost"></div></div>
        <div id="trPaneZones" class="trPane"><div id="znHost"></div></div>
        <div id="trPaneFull" class="trPane">
        <div style="display:grid; grid-template-columns:repeat(auto-fit,minmax(320px,1fr));
                    gap:14px; margin-top:16px;">
          ${mine.map((d, i) => `
            <div>
              <div style="display:flex; gap:8px; align-items:baseline; margin-bottom:4px;">
                <b style="font-size:13px;">${d.match?.key || d.key}</b>
                <span style="font-size:11px; color:#94a3b8;">
                  ${(d.robots.find(r => String(r.team) === team)?.alliance) || ''}
                  · ${isLogRoute(d.robots.find(r => String(r.team) === team))
                      ? '<span style="color:#a78bfa;">robot log</span>'
                      : `custody ${Math.round(100 * (d.robots.find(r => String(r.team) === team)?.custody || 0))}%`}
                  ${routesAutoOnly ? `· <span style="color:#60a5fa;">auto ${autoSpanOf(d).t0.toFixed(1)}–${autoSpanOf(d).t1.toFixed(1)} s</span>` : ''}
                </span>
              </div>
              <div class="trBox" data-i="${i}" title="Open full screen"
                   style="position:relative; width:100%; border-radius:6px;
                          overflow:hidden; cursor:zoom-in;">
                <img class="trImg" data-i="${i}"
                     src="${import.meta.env.BASE_URL}${d.field.imageRef}" alt="field"
                     style="display:block; width:100%; height:auto;">
                <canvas class="trCv" data-i="${i}"
                        style="position:absolute; inset:0; width:100%; height:100%;"></canvas>
              </div>
            </div>`).join('')}
        </div><div style="margin-top:14px;">${autoBox}</div>
        </div>`;

    const paints = { auto: [], full: [], zones: [] };
    // Auto and Zones cover the SAME matches as Full (so the other-events toggle applies to
    // all three), but one section per event: a team's autos change between events, so
    // routines are never grouped across them, and zone time is kept per event to match.
    // The current event comes first, then the rest.
    const evOfDoc = d => String(d.match?.eventKey || String(d.match?.key || d.key).split('_')[0]);
    const events = [...new Set(mine.map(evOfDoc))]
        .sort((a, b) => (b === evKey) - (a === evKey) || b.localeCompare(a));
    const many = events.length > 1;
    const evHead = ev => many ? `<div style="font-size:13px;font-weight:700;color:#e2e8f0;margin-top:18px;">${galleryEsc(ev)}</div>` : '';
    host.querySelector('#arHost').innerHTML = events.map((ev, n) => `${evHead(ev)}<div class="arEv" data-n="${n}"></div>`).join('');
    host.querySelector('#znHost').innerHTML = events.map((ev, n) => `${evHead(ev)}<div class="znEv" data-n="${n}"></div>`).join('');
    events.forEach((ev, n) => {
        const evDocs = mine.filter(d => evOfDoc(d) === ev);
        const arEl = host.querySelector(`.arEv[data-n="${n}"]`), znEl = host.querySelector(`.znEv[data-n="${n}"]`);
        try {
            renderAutoRoutines(arEl, evDocs, team, paints.auto, n === 0);
        } catch (e) {
            arEl.innerHTML = `<p style="color:#f87171;font-size:12px;">Auto routines could not be computed: ${galleryEsc(String(e.message || e))}</p>`;
        }
        try {
            renderZonePresence(znEl, evDocs, team, paints.zones, n === 0);
        } catch (e) {
            znEl.innerHTML = `<p style="color:#f87171;font-size:12px;">Zone presence could not be computed: ${galleryEsc(String(e.message || e))}</p>`;
        }
    });

    const only = new Set([team]);
    host.querySelectorAll('.trCv').forEach(cv => {
        const i = Number(cv.dataset.i);
        const img = host.querySelector(`.trImg[data-i="${i}"]`);
        applyFieldOrientation(img.parentElement, mine[i]);
        // The whole tile opens full screen. A small multiple is for spotting which
        // match is worth a closer look; this is the closer look.
        const box = host.querySelector(`.trBox[data-i="${i}"]`);
        if (box) box.onclick = () => openRoutesFull(mine[i], {
            teams: only, tNow: null, dots: false, navKeys: mine.map(d => d.match?.key || d.key),
            tMin: routesAutoOnly ? autoSpanOf(mine[i]).t0 : null, tMax: routesAutoOnly ? autoSpanOf(mine[i]).t1 : null,
        });
        const paint = () => {
            if (_trackSizeCanvas(img, cv)) {
                // autoEndOf reads sampling.phases.autoEndT from the export and falls
                // back to the rulebook, so a doc written before that field existed
                // still clips at the right place rather than silently showing the
                // whole match under an "Auto only" heading.
                renderFieldRoutes(cv, mine[i], {
                    teams: only, tNow: null, dots: false,
                    tMin: routesAutoOnly ? autoSpanOf(mine[i]).t0 : null, tMax: routesAutoOnly ? autoSpanOf(mine[i]).t1 : null,
                });
            }
        };
        if (img.complete && img.naturalWidth) paint();
        else img.addEventListener('load', paint, { once: true });
        paints.full.push(paint);
    });
    const setSub = (name) => {
        try { localStorage.setItem('teamRoutesSub', name); } catch { /* private window */ }
        const ids = { auto: 'trPaneAuto', full: 'trPaneFull', zones: 'trPaneZones' };
        for (const [k, id] of Object.entries(ids)) host.querySelector('#' + id).style.display = k === name ? 'block' : 'none';
        host.querySelectorAll('#trSubtabs button').forEach(b => b.classList.toggle('active', b.dataset.sub === name));
        requestAnimationFrame(() => paints[name].forEach(f => f()));
    };
    host.querySelectorAll('#trSubtabs button').forEach(b => b.onclick = () => setSub(b.dataset.sub));
    let sub = 'auto';
    try { sub = localStorage.getItem('teamRoutesSub') || 'auto'; } catch { /* ignore */ }
    setSub(['auto', 'full', 'zones'].includes(sub) ? sub : 'auto');
    state.routesRenderedFor = memo;   // claim the memo only once the render actually stands
}
