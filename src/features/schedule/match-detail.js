// Match detail modal (#matchDetailView): score breakdown, video, the match's route plot,
// and the follow-up flags the route inspector also mounts. Writes state._activeMatchKey
// (read by core/nav.js). Registers window.viewMatchDetail, window.closeMatchDetail,
// window.openLightbox and window.closeLightbox.

import { db } from '../../core/db.js';
import { state } from '../../core/state.js';
import { pushCurrentRightPanel, pushNavState, setMatchNav, popRightPanel } from '../../core/nav.js';
import { getGameConfig, resultRP } from '../../../games/registry.js';
import { findStreamForMatch, ytSpeedBar } from './video.js';
import { loadMatchTracks } from '../rtrack/tracks-data.js';
import { routeVideo, openRouteWatch } from '../rtrack/watch.js';
import { applyFieldOrientation, isLogRoute, trackColourFor } from '../../analytics/tracks/geometry.js';
import { autoSpanOf } from '../../analytics/tracks/auto-routines.js';
import { renderFieldRoutes, _trackSizeCanvas } from '../rtrack/field-render.js';
import { galleryEsc } from '../../core/format.js';
import { INSPECT_FRAME_S } from '../../analytics/tracks/inspect.js';
import { relayUrl, relayAgents, _relayIndex, controlToken, postJob } from '../../api/relay.js';
import { openRouteInspector } from '../rtrack/inspector.js';
import { openRoutesFull } from '../rtrack/fullscreen.js';

export async function viewMatchDetail(matchKey) {
    const match = await db.matches.get(matchKey);
    if (!match) return;

    const redWon = match.redScore > match.blueScore;
    const blueWon = match.blueScore > match.redScore;

    document.getElementById('matchDetailLabel').innerText = `Match Details: Qual ${match.matchNumber}`;
    state._activeMatchKey = matchKey;

    const redScoreEl = document.getElementById('redTotalScore');
    const blueScoreEl = document.getElementById('blueTotalScore');
    redScoreEl.innerText = match.redScore;
    blueScoreEl.innerText = match.blueScore;
    redScoreEl.style.color = redWon ? '#4ade80' : '#f8fafc';
    blueScoreEl.style.color = blueWon ? '#4ade80' : '#f8fafc';

    document.getElementById('redMatchTeams').innerHTML = match.red.map(t => `<div>${t}</div>`).join('');
    document.getElementById('blueMatchTeams').innerHTML = match.blue.map(t => `<div>${t}</div>`).join('');

    const breakdownEl = document.getElementById('scoreBreakdown');
    const rbd = match.redBreakdown;
    const bbd = match.blueBreakdown;

    if (rbd && bbd) {
        const eventKeyFromMatch = matchKey.split('_')[0];
        const cfg = getGameConfig(eventKeyFromMatch);
        const mb = cfg?.matchBreakdown;

        const redResultRP  = resultRP(cfg, match.redScore, match.blueScore);
        const blueResultRP = resultRP(cfg, match.blueScore, match.redScore);

        const bonusRPFields = mb?.bonusRPFields ?? [];
        const check = val => val ? `<span style="color:#4ade80;">✓</span>` : `<span style="color:#475569;">✗</span>`;

        const totalRedRP  = rbd.rp ?? (redResultRP  + bonusRPFields.reduce((s, { field }) => s + (rbd[field] ? 1 : 0), 0));
        const totalBlueRP = bbd.rp ?? (blueResultRP + bonusRPFields.reduce((s, { field }) => s + (bbd[field] ? 1 : 0), 0));

        const scoreRows = mb?.scoreRows(rbd, bbd) ?? [
            ['Auto',         rbd.totalAutoPoints,   bbd.totalAutoPoints],
            ['Teleop',       rbd.totalTeleopPoints,  bbd.totalTeleopPoints],
            ['Fouls Earned', rbd.foulPoints,         bbd.foulPoints],
        ];
        const rpRows = [
            ['Match Result', redResultRP, blueResultRP],
            ...bonusRPFields.map(({ label, field }) => [label, rbd[field], bbd[field]]),
        ];

        breakdownEl.innerHTML = `
            <table class="breakdown-table">
                <thead><tr>
                    <th></th>
                    <th style="color:#ef4444;">Red</th>
                    <th style="color:#3b82f6;">Blue</th>
                </tr></thead>
                <tbody>
                    ${scoreRows.map(([label, r, b]) => `<tr>
                        <td>${label}</td>
                        <td>${r ?? '—'}</td>
                        <td>${b ?? '—'}</td>
                    </tr>`).join('')}
                    <tr class="breakdown-total">
                        <td>Total</td>
                        <td style="color:${redWon ? '#4ade80' : 'inherit'}">${rbd.totalPoints ?? match.redScore}</td>
                        <td style="color:${blueWon ? '#4ade80' : 'inherit'}">${bbd.totalPoints ?? match.blueScore}</td>
                    </tr>
                    <tr><td colspan="3" style="padding:8px 0 4px; color:#64748b; font-size:0.8em; font-weight:600; text-transform:uppercase; letter-spacing:0.05em;">Ranking Points</td></tr>
                    ${rpRows.map(([label, r, b]) => `<tr>
                        <td style="color:#94a3b8;">${label}</td>
                        <td>${typeof r === 'number' ? r : check(r)}</td>
                        <td>${typeof b === 'number' ? b : check(b)}</td>
                    </tr>`).join('')}
                    <tr class="breakdown-total">
                        <td>Total RP</td>
                        <td style="color:#fbbf24;">${totalRedRP}</td>
                        <td style="color:#fbbf24;">${totalBlueRP}</td>
                    </tr>
                </tbody>
            </table>`;
    } else {
        breakdownEl.innerHTML = `<p style="color:#64748b; font-style:italic; font-size:0.9em; margin-top:12px;">Run "Sync TBA Matches" for a detailed breakdown.</p>`;
    }

    const videoSection = document.getElementById('matchVideoSection');
    const ytKeys = match.videos || [];
    if (ytKeys.length === 0) {
        let webcasts = [];
        try {
            const ek = document.getElementById('eventKeyInput')?.value.trim().toLowerCase() || match.eventKey;
            webcasts = JSON.parse(localStorage.getItem(`webcasts_${ek}`) || '[]');
        } catch {}
        const stream = findStreamForMatch(match, webcasts);
        if (stream) {
            const matchTs = match.actualTime ?? match.predictedTime;
            const offset = Math.max(0, matchTs - stream.startTimestamp - 2);
            const thumbId = 'stream-seek-thumb';
            videoSection.innerHTML = ytSpeedBar() + `
                <div style="color:#64748b;font-size:0.78em;font-style:italic;margin-bottom:6px;">No match video yet — live stream seeked to approx. match time</div>
                <div id="${thumbId}" onclick="loadYTEmbedAtTime('${stream.channel}','${thumbId}',${offset})"
                    style="position:relative;cursor:pointer;border-radius:8px;overflow:hidden;background:#000;">
                    <img src="https://img.youtube.com/vi/${stream.channel}/hqdefault.jpg"
                        style="width:100%;display:block;opacity:0.75;"
                        onerror="this.style.display='none'" loading="lazy">
                    <div style="position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;pointer-events:none;gap:6px;">
                        <div style="width:56px;height:40px;background:rgba(15,23,42,0.82);border-radius:10px;display:flex;align-items:center;justify-content:center;font-size:1.3em;">⏩</div>
                        <div style="background:rgba(15,23,42,0.7);color:#94a3b8;font-size:0.72em;padding:2px 8px;border-radius:4px;">Live Stream</div>
                    </div>
                </div>`;
        } else {
            videoSection.innerHTML = `<p style="color:#64748b; font-style:italic; font-size:0.85em; margin:0;">No match video available.</p>`;
        }
    } else {
        videoSection.innerHTML = ytSpeedBar() + ytKeys.map((key, i) => {
            const thumbId = `yt-thumb-${i}`;
            return `<div id="${thumbId}" onclick="loadYTEmbed('${key}','${thumbId}')"
                style="position:relative; cursor:pointer; border-radius:8px; overflow:hidden; background:#000; ${i > 0 ? 'margin-top:12px;' : ''}">
                <img src="https://img.youtube.com/vi/${key}/hqdefault.jpg"
                    style="width:100%; display:block; opacity:0.85;"
                    onerror="this.style.display='none'" loading="lazy">
                <div style="position:absolute; inset:0; display:flex; align-items:center; justify-content:center; pointer-events:none;">
                    <div style="width:64px; height:44px; background:rgba(255,0,0,0.85); border-radius:10px; display:flex; align-items:center; justify-content:center;">
                        <div style="border-style:solid; border-width:10px 0 10px 20px; border-color:transparent transparent transparent #fff; margin-left:4px;"></div>
                    </div>
                </div>
            </div>`;
        }).join('');
    }

    const isSplitDetail = document.body.classList.contains('split-ui');
    // already open: stepping to another match, not a second panel to stack
    if (isSplitDetail && document.getElementById('matchDetailView').style.display === 'none') pushCurrentRightPanel();
    document.getElementById('matchDetailView').style.display = isSplitDetail ? 'block' : 'flex';
    pushNavState('matchDetail');

    // Robot routes, if this match has been tracked. Deliberately AFTER the modal is
    // shown: the canvas cannot measure itself while its container is display:none, the
    // same constraint that makes performanceChart render lazily. Fire-and-forget so a
    // slow/absent tracks file never delays the modal.
    renderMatchTracks(matchKey);
    setMatchNav(match).catch(() => {});
}
window.viewMatchDetail = viewMatchDetail;

// Populates #matchTracksSection. Silent no-op when the match has no tracks, which is
// the normal case for almost every match.
export async function renderMatchTracks(matchKey) {
    const host = document.getElementById('matchTracksSection');
    if (!host) return;
    host.innerHTML = '';
    // Re-rendered when the match modal steps to another match: unhook the last render's
    // resize listener, and drop this render if a newer one started while it was loading.
    if (host._trackResize) { window.removeEventListener('resize', host._trackResize); host._trackResize = null; }
    const tok = (host._rtTok = (host._rtTok || 0) + 1);
    const doc = await loadMatchTracks(matchKey);
    if (!doc || host._rtTok !== tok) return;

    const q = doc.quality || {};
    const vid = routeVideo(doc);
    // Robot-log routes (rtrack.logtracks): a team's own pose log replaces what the video
    // saw. A file with no video at all has no custody or curation to report.
    const logTeams = doc.robots.filter(isLogRoute).map(r => r.team);
    const logOnly = doc.source?.provider === 'wpilog';
    host.innerHTML = `
        <h3 style="margin:18px 0 8px; font-size:15px;">Robot Routes</h3>
        <div style="display:flex; gap:10px; flex-wrap:wrap; align-items:baseline;
                    color:#94a3b8; font-size:12px; margin-bottom:8px;">
            <span>${q.samplesOut ?? 0} samples @ ${doc.sampling?.outputHz ?? '?'} Hz</span>
            ${logOnly ? `<span style="color:#a78bfa;">${logTeams.join(', ')} robot log only</span>` : `
            <span>custody ${Math.round(100 * (q.meanCustody || 0))}%</span>
            ${q.curated ? '<span style="color:#22c55e;">curated</span>'
                        : '<span style="color:#f59e0b;">auto-labelled</span>'}
            ${logTeams.length ? `<span style="color:#a78bfa;" title="This robot's route is its own pose log (odometry + vision), and the match clock is aligned to it">${logTeams.join(', ')} from robot log</span>` : ''}`}
        </div>
        <div id="mtWrap" style="position:relative; width:100%; border-radius:8px; overflow:hidden;">
            <img id="mtImg" src="${import.meta.env.BASE_URL}${doc.field.imageRef}"
                 alt="field" style="display:block; width:100%; height:auto;">
            <canvas id="mtCanvas" style="position:absolute; inset:0; width:100%; height:100%;"></canvas>
        </div>
        <div style="display:flex; gap:10px; align-items:center; margin-top:8px; flex-wrap:wrap;">
            <button id="mtPlay" style="padding:3px 10px;font-size:0.78em;border-radius:4px;cursor:pointer;border:1px solid #334155;background:transparent;color:#94a3b8;">▶</button>
            <input type="range" id="mtScrub" min="0" max="1000" value="1000" style="flex:1; min-width:160px;">
            <span id="mtClock" style="font-variant-numeric:tabular-nums; font-size:12px;
                  color:#94a3b8; min-width:64px;">full</span>
            ${vid ? `<button id="mtSeek" title="The match video with its routes beside it, from the moment the slider is showing"
                 style="padding:3px 10px;font-size:0.78em;border-radius:4px;cursor:pointer;border:1px solid #334155;background:transparent;color:#94a3b8;">▶ Watch with routes</button>` : ''}
        </div>
        <div id="mtTeams" style="display:flex; gap:6px; flex-wrap:wrap; margin-top:8px;"></div>
        <div id="mtLegend" style="display:flex; gap:14px; flex-wrap:wrap; margin-top:7px;
             font-size:11px; color:#64748b;"></div>
        <div style="margin-top:8px;">
          <button id="mtFull" title="Open this route view full screen"
                  style="padding:4px 11px; font-size:12px; border-radius:6px;
                         border:1px solid #334155; background:transparent; color:#94a3b8;
                         cursor:pointer;">⛶ Full screen</button>
          <button id="mtInspect" title="Movement over time, coverage and implausible stretches -- where to look before flagging"
                  style="padding:4px 11px; font-size:12px; border-radius:6px;
                         border:1px solid #334155; background:transparent; color:#94a3b8;
                         cursor:pointer;">🔍 Inspect</button>
          <button id="mtAuto" style="padding:4px 11px; font-size:12px; border-radius:6px;
                  cursor:pointer; border:1px solid #334155; background:transparent;
                  color:#94a3b8; font-weight:600;">Auto only</button>
          <span id="mtAutoNote" style="color:#64748b; font-size:11px; margin-left:8px;"></span>
        </div>`;

    applyFieldOrientation(document.getElementById('mtWrap'), doc);
    const img = document.getElementById('mtImg');
    const cv  = document.getElementById('mtCanvas');
    const shown = new Set(doc.robots.map(r => String(r.team)));
    let tMin = Infinity, tMax = -Infinity;
    for (const r of doc.robots) for (const s of r.samples) {
        if (s.t < tMin) tMin = s.t;
        if (s.t > tMax) tMax = s.t;
    }
    let tNow = tMax, playing = false, raf = 0;
    // Autonomous is the slice scouts care about most and it is ~20 s of ~170, so at full
    // scale it is a knot in the corner of the plot. Sample times are relative to auto
    // start, so isolating it is just an upper bound on t -- no second dataset, no
    // re-fetch, and the scrubber keeps working inside the clipped range.
    const span = autoSpanOf(doc), autoEnd = span.t1;
    let autoOnly = false;

    const paint = () => renderFieldRoutes(cv, doc, {
        teams: shown, tNow, trailOnly: tNow < tMax, dots: tNow < tMax,
        tMin: autoOnly ? span.t0 : null, tMax: autoOnly ? autoEnd : null,
    });
    const resize = () => { if (_trackSizeCanvas(img, cv)) paint(); };

    document.getElementById('mtTeams').innerHTML = doc.robots.map((r, i) => `
        <button class="mt-team" data-team="${r.team}" style="padding:4px 9px; font-size:12px;
                border:1px solid ${isLogRoute(r) ? '#a78bfa' : '#334155'}; border-radius:6px; cursor:pointer;
                background:transparent; color:${trackColourFor(r, i)};
                font-weight:700;"${isLogRoute(r) ? ' title="From the robot\'s own log"' : ''}>${r.team}${isLogRoute(r) ? ' <span style="font-weight:400;color:#a78bfa;">log</span>' : ''}</button>`).join('')
        // Scheduled teams the curator never saw on the field (rtrack corrections.absent_teams):
        // named, struck through, so a five-robot plot reads as a no-show, not a lost route.
        + (doc.absent || []).map(t => `
        <span class="mt-absent" title="Scheduled, but never seen on the field during curation -- treated as a no-show"
              style="padding:4px 9px; font-size:12px; border:1px dashed #475569; border-radius:6px;
                     color:#64748b; text-decoration:line-through;">${t}</span>
        <span style="font-size:11px; color:#64748b;">no-show</span>`).join('');
    // Only name a shading that is actually on screen. A legend entry for an overlay the
    // reader cannot see teaches them to look for something that is not there -- and on a
    // camera that sees the whole field, "outside camera coverage" is genuinely absent.
    const _lgChip = (border, fill) =>
        `<span style="display:inline-block;width:22px;height:11px;border-radius:2px;
         border:1px dashed ${border};background:${fill};vertical-align:-1px;
         margin-right:5px;"></span>`;
    const _lg = [];
    if (Array.isArray(doc.field?.occluderPolysM) && doc.field.occluderPolysM.length) {
        _lg.push(_lgChip('rgba(240,168,51,0.85)', 'rgba(240,168,51,0.18)')
                 + 'hidden behind a structure');
    }
    if (Array.isArray(doc.field?.visiblePolyM) && (doc.field.visibleFrac ?? 1) < 0.98) {
        _lg.push(_lgChip('rgba(226,232,240,0.75)', 'rgba(170,180,190,0.22)')
                 + 'outside camera coverage');
    }
    document.getElementById('mtLegend').innerHTML =
        _lg.map(t => `<span>${t}</span>`).join('');

    document.getElementById('mtTeams').querySelectorAll('.mt-team').forEach(b => {
        b.onclick = () => {
            const t = b.dataset.team;
            if (shown.has(t)) { shown.delete(t); b.style.opacity = '0.35'; }
            else { shown.add(t); b.style.opacity = '1'; }
            paint();
        };
    });

    const fullBtn = document.getElementById('mtFull');
    if (fullBtn) fullBtn.onclick = () => openRoutesFull(doc, {
        // Hand over the CURRENT view, not a default one: whatever teams are shown and
        // whether auto-only is on should survive the jump to full screen.
        teams: shown, tNow, trailOnly: tNow < tMax, dots: tNow < tMax,
        tMin: autoOnly ? span.t0 : null, tMax: autoOnly ? autoEnd : null,
    });
    const inspectBtn = document.getElementById('mtInspect');
    if (inspectBtn) inspectBtn.onclick = () => openRouteInspector(doc, matchKey, {
        teams: shown, tNow: tNow >= tMax ? null : tNow,
    });
    const autoBtn = document.getElementById('mtAuto');
    const autoNote = document.getElementById('mtAutoNote');
    const syncAuto = () => {
        autoBtn.style.background = autoOnly ? '#1e3a5f' : 'transparent';
        autoBtn.style.borderColor = autoOnly ? '#3b82f6' : '#334155';
        autoBtn.style.color = autoOnly ? '#60a5fa' : '#94a3b8';
        autoNote.textContent = autoOnly ? `auto: ${span.t0.toFixed(1)}–${autoEnd.toFixed(1)} s${span.motion ? '' : ' (export clock)'}` : '';
    };
    autoBtn.onclick = () => {
        autoOnly = !autoOnly;
        // Snap the scrubber to the end of whichever range is now showing, so the plot is
        // never blank because tNow sits past the clip.
        if (autoOnly && tNow > autoEnd) setT(autoEnd); else paint();
        syncAuto();
    };
    syncAuto();

    const setT = (t) => {
        tNow = Math.max(tMin, Math.min(tMax, t));
        document.getElementById('mtScrub').value =
            String(Math.round((tNow - tMin) / (tMax - tMin) * 1000));
        document.getElementById('mtClock').textContent =
            tNow >= tMax ? 'full' : `${tNow.toFixed(1)}s`;
        paint();
    };
    document.getElementById('mtScrub').oninput = (e) => {
        if (playing) { playing = false; cancelAnimationFrame(raf);
                       document.getElementById('mtPlay').textContent = '▶'; }
        setT(tMin + (e.target.value / 1000) * (tMax - tMin));
    };
    const step = (prev) => {
        if (!playing) return;
        const now = performance.now();
        setT(tNow + (now - prev) / 1000);
        if (tNow >= tMax) { playing = false;
                            document.getElementById('mtPlay').textContent = '▶'; return; }
        raf = requestAnimationFrame(() => step(now));
    };
    document.getElementById('mtPlay').onclick = () => {
        playing = !playing;
        document.getElementById('mtPlay').textContent = playing ? '❚❚' : '▶';
        if (playing) { if (tNow >= tMax) setT(tMin);
                       raf = requestAnimationFrame(() => step(performance.now())); }
        else cancelAnimationFrame(raf);
    };
    const seek = document.getElementById('mtSeek');
    // THE ROUTE'S OWN VIDEO, not whatever the match section shows. That is TBA's
    // per-match upload, while a route cut from the livestream is timed against the
    // stream -- seeking one with the other's clock lands minutes away.
    if (seek) seek.onclick = () => openRouteWatch(doc, {
        t: tNow >= tMax ? null : tNow, teams: shown,
    });

    // The img may already be cached (complete) or still loading — handle both, exactly
    // as initFieldTab does for the drawing canvas.
    if (img.complete && img.naturalWidth) resize();
    else img.addEventListener('load', resize, { once: true });
    window.addEventListener('resize', resize);
    host._trackResize = resize;   // so closeMatchDetail can unhook it
}

export const FLAG_KEY = (matchKey) => `rtrackFlags:${matchKey}`;

// A flag is {t, teams}: the moment, and the robot(s) whose route it questions -- the
// follow-up job then picks frames where THAT robot's route claims a detection, since a
// frame without it can neither confirm nor falsify the route. Bare numbers (flags saved
// before teams were recorded) read as unfocused flags.
export function readFlags(matchKey) {
    try {
        return JSON.parse(localStorage.getItem(FLAG_KEY(matchKey)) || '[]')
            .map(f => (typeof f === 'number' ? { t: f, teams: [] } : f))
            .filter(f => f && Number.isFinite(f.t));
    } catch { return []; }
}

export function writeFlags(matchKey, flags) {
    try { localStorage.setItem(FLAG_KEY(matchKey), JSON.stringify(flags)); } catch { /* private window */ }
}

export function mountFollowupFlags(host, matchKey, currentT, seekTo, focusTeams = () => []) {
    const btn = 'padding:4px 11px;font-size:12px;border-radius:6px;cursor:pointer;border:1px solid #334155;background:transparent;color:#94a3b8;';
    host.insertAdjacentHTML('beforeend', `
        <div id="mtFollow" style="margin-top:12px;padding:10px;border:1px solid #1e293b;border-radius:8px;">
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
            <button id="mtExact" style="${btn}color:#fbbf24;" title="Review exactly this frame -- step with the frame buttons or Shift+arrows, or click a white label marker to land on a frame you labelled before. Your new answers replace your older labels on the same boxes of that frame.">◎ Review this exact frame</button>
            <button id="mtFlag" style="${btn}" title="Not sure exactly where? Each flag asks about 3 frames spread across +-5 s of it, plus the frame at the biggest jump of the selected robot's route nearby.">⚑ Flag around here (±5 s)</button>
            <label style="font-size:12px;color:#94a3b8;display:inline-flex;gap:5px;align-items:center;"
                   title="Also ask about the middle of the longest stretches of each route since that team was last labelled">
              <input type="checkbox" id="mtGaps"> + longest unlabelled stretches
              <input type="number" id="mtGapN" min="1" max="8" value="3" style="width:42px;background:#0f172a;color:#cbd5e1;border:1px solid #334155;border-radius:4px;">
            </label>
            <button id="mtRequest" style="${btn}color:#93c5fd;">Request follow-up curation</button>
          </div>
          <div id="mtFlags" style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;"></div>
          <div id="mtFollowMsg" style="font-size:12px;color:#94a3b8;margin-top:6px;"></div>
        </div>`);
    const list = host.querySelector('#mtFlags'), msg = host.querySelector('#mtFollowMsg');
    const draw = () => {
        const flags = readFlags(matchKey);
        list.innerHTML = flags.length
            ? flags.map((fl, i) => `<span style="display:inline-flex;gap:4px;align-items:center;padding:2px 8px;border-radius:12px;background:#1e293b;color:#fbbf24;font-size:12px;">
                 <a href="#" data-i="${i}" class="mtGo" style="color:inherit;text-decoration:none;"
                    title="${fl.exact ? 'Exactly this frame' : fl.teams.length ? 'Frames will be chosen where the route of this robot claims a detection' : 'No robot singled out: the busiest frames nearby are used'}">${fl.exact ? '◎ ' + fl.t.toFixed(2) : '⚑ ' + fl.t.toFixed(1)}s${fl.f != null ? ' · f' + fl.f : ''}${fl.teams.length ? ' · ' + galleryEsc(fl.teams.join('/')) : ''}</a>
                 <a href="#" data-i="${i}" class="mtDel" title="Remove" style="color:#64748b;text-decoration:none;">×</a></span>`).join('')
            : '<span style="font-size:12px;color:#64748b;">No moments flagged.</span>';
        list.querySelectorAll('.mtGo').forEach(a => a.onclick = (e) => { e.preventDefault(); seekTo(flags[+a.dataset.i].t); });
        list.querySelectorAll('.mtDel').forEach(a => a.onclick = (e) => {
            e.preventDefault(); flags.splice(+a.dataset.i, 1); writeFlags(matchKey, flags); draw();
        });
    };
    host.querySelector('#mtFlag').onclick = () => {
        const t = currentT();
        if (t == null) { msg.textContent = 'Scrub or play to the moment first -- the slider is showing the whole match.'; return; }
        const flags = readFlags(matchKey);
        const teams = (focusTeams() || []).map(String);
        const same = flags.find(x => !x.exact && Math.abs(x.t - t) < 1);
        if (same) same.teams = [...new Set([...same.teams, ...teams])];
        else flags.push({ t: Math.round(t * 10) / 10, teams });
        flags.sort((a, b) => a.t - b.t); writeFlags(matchKey, flags); msg.textContent = ''; draw();
    };
    host.querySelector('#mtExact').onclick = () => {
        const t = currentT();
        if (t == null) { msg.textContent = 'Move to the frame first.'; return; }
        const flags = readFlags(matchKey);
        if (flags.some(x => x.exact && Math.abs(x.t - t) < INSPECT_FRAME_S / 2)) return;
        const teams = (focusTeams() || []).map(String);
        flags.push({ t: Math.round(t * 1000) / 1000, teams, exact: true });
        flags.sort((a, b) => a.t - b.t); writeFlags(matchKey, flags); msg.textContent = ''; draw();
    };
    // Exact frames by NUMBER (labelled frames picked from the inspector): the agent takes
    // `f` as given instead of snapping a time to the nearest frame.
    const addFrames = (list) => {
        const flags = readFlags(matchKey);
        let n = 0;
        for (const it of list) {
            if (flags.some(x => x.exact && x.f === it.f)) continue;
            flags.push({ t: it.t, f: it.f, teams: it.teams || [], exact: true }); n++;
        }
        flags.sort((a, b) => a.t - b.t); writeFlags(matchKey, flags); draw();
        msg.textContent = n ? `${n} frame(s) added -- press "Request follow-up curation" to send.` : 'Already added.';
    };
    host.querySelector('#mtRequest').onclick = async () => {
        const flags = readFlags(matchKey);
        const gaps = host.querySelector('#mtGaps').checked
            ? Math.max(1, Math.min(8, parseInt(host.querySelector('#mtGapN').value, 10) || 3)) : 0;
        if (!flags.length && !gaps) { msg.textContent = 'Flag at least one moment, or tick the unlabelled-stretches option.'; return; }
        const relay = relayUrl();
        const agents = relayAgents(await _relayIndex(relay) || []);
        if (!agents.length) { msg.innerHTML = '<span style="color:#f87171;">No home machine has reported to the relay.</span>'; return; }
        if (!controlToken()) {
            msg.innerHTML = '<span style="color:#f87171;">Enter the control token in Relay Control (Tracks tab) first.</span>'; return;
        }
        const ok = await postJob(relay, agents[0].id, {
            type: 'followup', event: matchKey.split('_')[0], match: matchKey, gaps,
            flags, times: flags.map(f => f.t),       // `times` for agents older than flags-with-teams
        }, msg);
        if (ok === true) {
            writeFlags(matchKey, []); draw();
            msg.innerHTML = `<span style="color:#22c55e;">Requested. When the bundle is ready, ${galleryEsc(matchKey)} shows as awaiting curation in the Tracks tab. Your answers replace every older label on the frames you review, and the routes re-solve.</span>`;
        }
    };
    draw();
    return { addFrames };
}

export function openLightbox(url) {
    const lb = document.getElementById('photoLightbox');
    document.getElementById('lightboxImg').src = url;
    lb.style.display = 'flex';
    pushNavState('lightbox');
}
window.openLightbox = openLightbox;

window.closeLightbox = function () {
    document.getElementById('photoLightbox').style.display = 'none';
    document.getElementById('lightboxImg').src = '';
};

window.closeMatchDetail = function () {
    document.getElementById('matchDetailView').style.display = 'none';
    document.getElementById('matchVideoSection').innerHTML = '';
    // Same teardown for the routes section, plus its window-level resize listener --
    // clearing innerHTML alone would leak one listener per modal open.
    const mt = document.getElementById('matchTracksSection');
    if (mt) {
        if (mt._trackResize) { window.removeEventListener('resize', mt._trackResize);
                               mt._trackResize = null; }
        mt.innerHTML = '';
    }
    if (document.body.classList.contains('split-ui') && !popRightPanel()) {
        document.getElementById('splitRightPanel').style.display = 'flex';
    }
};
