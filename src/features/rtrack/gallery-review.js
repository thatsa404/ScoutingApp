// Gallery review panel and queue in Tools > Tracks (Curation sub-tab): lists the event's
// image bundles awaiting review, shows one team's images for a person to pick from, keeps
// a draft in localStorage and submits the answers to the relay. Registers no window
// handlers; _galleryReviewBundle and _galleryReviewQueue are module-private state.
//
// Gallery review is deliberately a delta workflow.  The Tracks tab shows relay
// metadata first and fetches the bounded image bundle only when a person opens it.

import { navLayerOpen } from '../../core/nav.js';
import { galleryEsc } from '../../core/format.js';
import { renderTracksTab } from './tracks-tab.js';

let _galleryReviewBundle = null;

let _galleryReviewQueue = [];

export function galleryNextTarget(reviewId, team) {
    const current = _galleryReviewQueue.findIndex(item =>
        item.reviewId === reviewId && String(item.team) === String(team));
    if (current >= 0) return _galleryReviewQueue[current + 1] || null;
    return _galleryReviewQueue[0] || null;
}

export function galleryDraftKey(bundle) {
    return `galleryReview:${bundle.reviewId}:${bundle.bundleHash}`;
}

export function saveGalleryDraft(bundle, draft) {
    localStorage.setItem(galleryDraftKey(bundle), JSON.stringify({
        bundleHash: bundle.bundleHash, decisions: draft.decisions || {},
        selections: draft.selections || {}, touched: draft.touched || {},
        teamStates: draft.teamStates || {}, updatedAt: new Date().toISOString(),
    }));
}

// Team-oriented gallery review.  This definition intentionally follows the original
// first-slice helpers above so old cached bundles can remain readable in source history;
// the team-oriented schema-2 implementation is the one used by renderTracksTab.
// SCOPED TO ONE EVENT when an event key is given, because the gallery manifest is
// SEASON-wide while the person looking at this tab is working one event. Listing every
// team the season has ever produced a bundle for buries the six teams whose routes are
// actually in flight, and there is no reading of the queue in which another event's
// backlog is the next thing to do.
//
// Filtering on the BUNDLE's match metadata, not the answer's: the worker derives `match`
// from the bundle payload's teams[].source.match, and an answer payload carries
// `selections` instead, so answers have no event of their own. Rows are keyed by reviewId,
// so the bundle in the same row supplies it. A row whose bundle has expired (7-day bundle
// TTL against a 30-day answer TTL) therefore has no event and is dropped -- correct, since
// without the bundle there are no images to review and the row cannot be opened anyway.
export function galleryReviewItemsV2(items, eventKey = null) {
    const out = new Map();
    for (const item of items || []) {
        if (!item?.id || !item.kind?.startsWith('gallery-')) continue;
        const row = out.get(item.id) || { id: item.id };
        row[item.kind] = item;
        out.set(item.id, row);
    }
    // TRUTHINESS WAS THE BUG. This used to be `if (eventKey)`, so an EMPTY event key
    // skipped the filter and listed every event the relay held -- which is precisely the
    // state a freshly opened device is in, since the event key lives in localStorage and a
    // new browser has none. The report was "teams from multiple events are listed", and it
    // came from the one case the guard let through.
    //
    // Now a string always filters, so '' matches nothing (no match key starts with '_')
    // and the queue is empty rather than cross-event. null is the explicit opt-out.
    let rows = [...out.values()];
    if (typeof eventKey === 'string') {
        rows = rows.filter(r => {
            const m = r['gallery-bundle']?.match;
            return typeof m === 'string' && m.startsWith(eventKey + '_');
        });
    }
    return rows.sort((a, b) => (b['gallery-bundle']?.at || 0)
        - (a['gallery-bundle']?.at || 0));
}

export function galleryAnswerHasTeam(answer, team) {
    if (!answer) return false;
    const wanted = String(team);
    return (Array.isArray(answer.selections)
        && answer.selections.some(item => String(item?.team) === wanted))
        || (Array.isArray(answer.teamStates)
        && answer.teamStates.some(item => String(item?.team) === wanted));
}

export async function hydrateGalleryAnswersV2(relay, reviews) {
    return Promise.all(reviews.map(async review => {
        const indexedAnswer = review['gallery-answer'];
        if ((indexedAnswer?.kind === 'galleryReviewAnswer'
             && Array.isArray(indexedAnswer.selections)) || !review.id) return review;
        try {
            const response = await fetch(`${relay}/gallery-answer/${encodeURIComponent(review.id)}`, {
                cache: 'no-store',
            });
            if (!response.ok) return review;
            const answer = await response.json();
            return answer?.kind === 'galleryReviewAnswer'
                ? { ...review, 'gallery-answer': answer } : review;
        } catch { return review; }
    }));
}

export async function loadGalleryReviewBundleV2(relay, reviewId) {
    if (!relay || !reviewId) return null;
    try {
        const response = await fetch(`${relay}/gallery-bundle/${encodeURIComponent(reviewId)}`,
                                     { cache: 'no-store' });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const bundle = await response.json();
        if (bundle.kind !== 'galleryReviewBundle' || bundle.schemaVersion !== 2
            || !Array.isArray(bundle.teams)) throw new Error('outdated or invalid team gallery bundle');
        return bundle;
    } catch (error) {
        alert(`Could not load gallery review: ${error.message}`);
        return null;
    }
}

export function readGalleryDraftV2(bundle) {
    try {
        const draft = JSON.parse(localStorage.getItem(galleryDraftKey(bundle)) || 'null');
        return draft?.bundleHash === bundle.bundleHash
            ? draft : { bundleHash: bundle.bundleHash, selections: {}, touched: {}, teamStates: {} };
    } catch { return { bundleHash: bundle.bundleHash, selections: {}, touched: {}, teamStates: {} }; }
}

export function galleryThumb(image) {
    return typeof image?.thumbnail === 'string'
        && image.thumbnail.startsWith('data:image/jpeg;base64,') ? image.thumbnail : null;
}

export function galleryDetectionOverlay(image) {
    const size = image?.source?.cropSize;
    const box = image?.source?.detectionBox;
    if (!Array.isArray(size) || size.length !== 2 || !Array.isArray(box) || box.length !== 4
        || !size[0] || !size[1]) return null;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', `0 0 ${size[0]} ${size[1]}`);
    svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    svg.setAttribute('aria-label', 'actual detector box');
    svg.style.cssText = 'position:absolute;inset:0;width:100%;height:150px;pointer-events:none;';
    const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    rect.setAttribute('x', box[0]); rect.setAttribute('y', box[1]);
    rect.setAttribute('width', Math.max(0, box[2] - box[0]));
    rect.setAttribute('height', Math.max(0, box[3] - box[1]));
    rect.setAttribute('fill', 'none'); rect.setAttribute('stroke', '#f59e0b');
    rect.setAttribute('stroke-width', Math.max(2, size[0] / 180));
    rect.setAttribute('vector-effect', 'non-scaling-stroke');
    svg.appendChild(rect);
    return svg;
}

export function galleryProvenanceLabel(image) {
    if (image?.role === 'current') return 'Reviewed gallery image';
    if (image?.role === 'curation-reference') return 'Curation fallback · human-labeled';
    if (image?.role === 'candidate') return 'Track candidate';
    return image?.role || 'Gallery image';
}

export function galleryImageCard(image, selected, onChange, readOnly = false) {
    const card = document.createElement('label');
    card.className = 'galleryImageCard';
    card.style.cssText = `display:inline-flex;vertical-align:top;flex-direction:column;gap:5px;min-width:150px;max-width:220px;padding:7px;border:1px solid ${selected ? '#2563eb' : '#334155'};border-radius:7px;background:${selected ? '#172554' : '#0f172a'};cursor:${readOnly ? 'default' : 'pointer'};box-sizing:border-box;`;
    const thumb = galleryThumb(image);
    if (thumb) {
        const media = document.createElement('div');
        media.style.cssText = 'position:relative;width:100%;height:150px;';
        const img = document.createElement('img');
        img.src = thumb; img.alt = readOnly ? 'current gallery image' : 'candidate robot image';
        img.style.cssText = 'width:100%;height:150px;object-fit:contain;background:#020617;border-radius:4px;';
        media.appendChild(img);
        const overlay = galleryDetectionOverlay(image);
        if (overlay) media.appendChild(overlay);
        card.appendChild(media);
    } else {
        const missing = document.createElement('div');
        missing.textContent = 'image unavailable';
        missing.style.cssText = 'height:150px;display:grid;place-items:center;color:#64748b;font-size:.78em;';
        card.appendChild(missing);
    }
    if (readOnly) {
        const provenance = document.createElement('div');
        provenance.textContent = galleryProvenanceLabel(image);
        provenance.style.cssText = `font-size:.68em;color:${image?.role === 'current' ? '#86efac' : '#fbbf24'};font-weight:600;`;
        card.appendChild(provenance);
    }
    let selectionRow = null;
    if (!readOnly) {
        selectionRow = document.createElement('div');
        selectionRow.style.cssText = 'display:flex;align-items:center;gap:6px;min-width:0;';
        const input = document.createElement('input');
        input.type = 'checkbox'; input.checked = !!selected;
        input.style.cssText = 'width:18px;height:18px;accent-color:#2563eb;flex:0 0 auto;margin:0;';
        let currentSelected = !!selected;
        const applySelected = checked => {
            currentSelected = !!checked;
            input.checked = currentSelected;
            card.style.borderColor = currentSelected ? '#2563eb' : '#334155';
            card.style.background = currentSelected ? '#172554' : '#0f172a';
            card.setAttribute('aria-checked', String(currentSelected));
        };
        const toggle = () => {
            applySelected(!currentSelected);
            onChange(currentSelected);
        };
        input.onchange = () => { applySelected(input.checked); onChange(currentSelected); };
        const imageElement = card.querySelector('img');
        if (imageElement) {
            imageElement.title = 'Click image to select or deselect';
            imageElement.style.cursor = 'pointer';
            imageElement.onclick = event => {
                // Prevent the label's default activation from toggling the checkbox a
                // second time. Selection is intentionally driven by the image itself.
                event.preventDefault();
                event.stopPropagation();
                toggle();
            };
        }
        selectionRow.appendChild(input);
        card.appendChild(selectionRow);
    }
    const source = image.source || {};
    const info = document.createElement('div');
    info.style.cssText = 'font-size:.7em;color:#94a3b8;line-height:1.2;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
    info.textContent = readOnly
        ? `${source.match || 'prior review'} · ${source.time ?? '—'}s`
        : `${String(source.match || '').replace(/^\d+[^_]*_/, '')} · T${source.sourceTrack ?? '—'} · ${source.time ?? '—'}s`;
    if (selectionRow) selectionRow.appendChild(info); else card.appendChild(info);
    return card;
}

export function renderGalleryReviewPanelV2(host, relay, bundle, selectedTeam) {
    // Back closes the panel like its Close button (renderTracksTab re-renders over it)
    navLayerOpen('galleryReview', () => { _galleryReviewBundle = null; renderTracksTab(); },
                 () => { const b = document.getElementById('galleryReviewClose'); return !!b && b.offsetParent !== null; });
    const draft = readGalleryDraftV2(bundle);
    const group = bundle.teams.find(item => String(item.team) === String(selectedTeam)) || bundle.teams[0];
    if (!group) return;
    const team = String(group.team);
    _galleryReviewBundle = bundle;
    host.innerHTML = '';
    const shell = document.createElement('div');
    shell.style.cssText = 'border:1px solid #2563eb;border-radius:8px;padding:14px;margin-bottom:14px;';
    shell.innerHTML = `<style>
      @media (max-width: 640px) {
        .galleryImageStrip { display:grid !important; grid-template-columns:repeat(2,minmax(0,1fr)); overflow:visible !important; gap:7px !important; }
        .galleryImageStrip .galleryImageCard { min-width:0 !important; max-width:none !important; width:100%; }
        .galleryImageStrip .galleryImageCard > div:first-child { height:125px !important; }
        .galleryImageStrip .galleryImageCard img,
        .galleryImageStrip .galleryImageCard svg { height:125px !important; }
      }
      @media (max-width: 340px) {
        .galleryImageStrip { grid-template-columns:1fr; }
      }
    </style><div style="display:flex;justify-content:space-between;gap:8px;align-items:center;flex-wrap:wrap;"><div><b>Gallery review · team ${galleryEsc(team)}</b><div style="font-size:.76em;color:#64748b;margin-top:3px;">Select only candidate images that are strong representations of this robot. Current examples are reference-only.</div></div><button id="galleryReviewClose" style="padding:6px 10px;background:transparent;color:#94a3b8;border:1px solid #334155;border-radius:6px;cursor:pointer;">Close</button></div>`;
    const currentTitle = document.createElement('h4');
    currentTitle.textContent = `Current gallery (${group.currentGallery.length})`;
    const provenanceCounts = group.currentGallery.reduce((counts, image) => {
        const key = image?.role === 'current' ? 'reviewed gallery' : 'curation fallback';
        counts[key] = (counts[key] || 0) + 1;
        return counts;
    }, {});
    const provenanceSummary = Object.entries(provenanceCounts)
        .map(([label, count]) => `${count} ${label}`).join(' · ');
    if (provenanceSummary) currentTitle.textContent += ` · ${provenanceSummary}`;
    currentTitle.style.cssText = 'margin:16px 0 7px;color:#cbd5e1;font-size:.86em;';
    const current = document.createElement('div');
    current.className = 'galleryImageStrip';
    current.style.cssText = 'display:flex;gap:8px;overflow-x:auto;padding-bottom:4px;';
    group.currentGallery.forEach(image => current.appendChild(galleryImageCard(image, false, null, true)));
    if (!group.currentGallery.length) { current.textContent = 'No reviewed gallery images yet.'; current.style.color = '#64748b'; }
    const candidateTitle = document.createElement('h4');
    candidateTitle.textContent = `Candidate images (${group.candidates.length})`;
    candidateTitle.style.cssText = 'margin:16px 0 7px;color:#cbd5e1;font-size:.86em;';
    shell.appendChild(candidateTitle);
    const candidates = document.createElement('div');
    candidates.className = 'galleryImageStrip';
    candidates.style.cssText = 'display:flex;gap:8px;overflow-x:auto;padding-bottom:4px;';
    const selected = new Set((draft.selections?.[team] || []).map(String));
    group.candidates.forEach(image => {
        candidates.appendChild(galleryImageCard(image, selected.has(String(image.cropHash)), checked => {
            const next = new Set((draft.selections?.[team] || []).map(String));
            if (checked) next.add(String(image.cropHash)); else next.delete(String(image.cropHash));
            draft.selections[team] = [...next]; draft.touched[team] = true;
            saveGalleryDraft(bundle, draft);
            const status = document.getElementById('gallerySubmitStatus');
            if (status) status.textContent = `${next.size} selected for this team`;
        }));
    });
    shell.appendChild(candidates);
    const teamStateRow = document.createElement('div');
    teamStateRow.style.cssText = 'display:flex;gap:8px;align-items:center;margin-top:12px;font-size:.8em;color:#94a3b8;';
    teamStateRow.innerHTML = `<span>Team state</span><select id="galleryTeamState" style="background:#0f172a;color:#cbd5e1;border:1px solid #334155;border-radius:4px;padding:4px;"><option value="">unchanged</option><option value="needs-more">needs more</option><option value="sufficient">sufficient</option><option value="robot-changed">robot changed</option></select>`;
    shell.appendChild(teamStateRow);
    const stateSelect = teamStateRow.querySelector('select');
    stateSelect.value = draft.teamStates?.[team] || '';
    stateSelect.onchange = () => { if (stateSelect.value) draft.teamStates[team] = stateSelect.value; else delete draft.teamStates[team]; draft.touched[team] = true; saveGalleryDraft(bundle, draft); };
    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:14px;padding-top:10px;border-top:1px solid #1e293b;';
    actions.innerHTML = `<button id="gallerySubmit" style="padding:8px 14px;background:#2563eb;color:#fff;border:0;border-radius:6px;cursor:pointer;font-weight:600;">Submit selected teams</button><button id="galleryNext" style="display:none;padding:8px 14px;background:#16a34a;color:#fff;border:0;border-radius:6px;cursor:pointer;font-weight:600;">Next gallery</button><button id="galleryClearDraft" style="padding:8px 12px;background:transparent;color:#f87171;border:1px solid #7f1d1d;border-radius:6px;cursor:pointer;">Clear draft</button><span id="gallerySubmitStatus" style="font-size:.78em;color:#64748b;">${selected.size} selected for this team</span>`;
    shell.appendChild(actions);
    currentTitle.style.marginTop = '18px';
    shell.appendChild(currentTitle);
    shell.appendChild(current);
    host.appendChild(shell);
    document.getElementById('galleryReviewClose').onclick = () => { _galleryReviewBundle = null; renderTracksTab(); };
    document.getElementById('galleryClearDraft').onclick = () => { localStorage.removeItem(galleryDraftKey(bundle)); renderGalleryReviewPanelV2(host, relay, bundle, team); };
    document.getElementById('gallerySubmit').onclick = async () => {
        const groups = new Map(bundle.teams.map(group => [String(group.team), group]));
        const selections = Object.entries(draft.selections || {}).filter(([t]) => draft.touched?.[t]).map(([t, include]) => ({
            team: t,
            include,
            // A submitted team review acknowledges the complete candidate set
            // shown for that team, including intentionally empty selections.
            reviewed: (groups.get(String(t))?.candidates || []).map(candidate => candidate.candidateId).filter(Boolean),
        }));
        if (!selections.length) return alert('Select at least one team gallery, even if its candidate set is intentionally empty.');
        const payload = { kind: 'galleryReviewAnswer', schemaVersion: 2, reviewId: bundle.reviewId,
            bundleHash: bundle.bundleHash, baseGalleryVersion: bundle.galleryVersion,
            submittedAt: new Date().toISOString(), selections,
            teamStates: Object.entries(draft.teamStates || {}).filter(([t]) => draft.touched?.[t]).map(([t, teamState]) => ({ team: t, state: teamState })) };
        const token = localStorage.getItem('rtrackToken') || '';
        try {
            const response = await fetch(`${relay}/gallery-answer/${encodeURIComponent(bundle.reviewId)}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Rtrack-Token': token }, body: JSON.stringify(payload) });
            const result = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
            localStorage.removeItem(galleryDraftKey(bundle));
            const submit = document.getElementById('gallerySubmit');
            const nextButton = document.getElementById('galleryNext');
            const status = document.getElementById('gallerySubmitStatus');
            if (submit) { submit.disabled = true; submit.textContent = 'Submitted'; submit.style.opacity = '.65'; }
            if (status) { status.textContent = 'Gallery selections submitted.'; status.style.color = '#86efac'; }
            const next = galleryNextTarget(bundle.reviewId, team);
            if (next && nextButton) {
                nextButton.style.display = 'inline-block';
                nextButton.textContent = `Next gallery · team ${next.team}`;
                nextButton.onclick = async () => {
                    nextButton.disabled = true;
                    const loaded = await loadGalleryReviewBundleV2(relay, next.reviewId);
                    if (loaded) renderGalleryReviewPanelV2(host, relay, loaded, next.team);
                    else nextButton.disabled = false;
                };
            } else if (status) {
                status.textContent += ' No more galleries are waiting.';
            }
        } catch (error) { alert(`Gallery review failed: ${error.message}`); }
    };
}

export function galleryAllianceReviewStats(reviews, matches) {
    const matchByKey = new Map((matches || []).map(match => [match.key, match]));
    const byTeam = new Map();
    for (const review of reviews || []) {
        const bundle = review['gallery-bundle'];
        const matchKey = bundle?.match;
        const match = matchByKey.get(matchKey);
        if (!match) continue;
        for (const teamValue of bundle.teamIds || []) {
            const team = String(teamValue);
            if (!galleryAnswerHasTeam(review['gallery-answer'], team)) continue;
            const color = (match.red || []).map(String).includes(team) ? 'red'
                : (match.blue || []).map(String).includes(team) ? 'blue' : null;
            if (!color) continue;
            if (!byTeam.has(team)) byTeam.set(team, { red: new Set(), blue: new Set() });
            byTeam.get(team)[color].add(matchKey);
        }
    }
    return byTeam;
}

export async function renderGalleryReviewQueueV2(host, relay, items, matches, hydratedReviews = null,
                                           eventKey = null) {
    const reviews = hydratedReviews
        || await hydrateGalleryAnswersV2(relay, galleryReviewItemsV2(items, eventKey));
    const allianceStats = galleryAllianceReviewStats(reviews, matches);
    const replayItems = (items || []).filter(item => item?.kind === 'gallery-status');
    const block = document.createElement('details');
    block.open = localStorage.getItem('rtrackSection:gallery') !== 'closed';
    block.ontoggle = () => localStorage.setItem('rtrackSection:gallery', block.open ? 'open' : 'closed');
    block.className = 'trk-box';
    block.innerHTML = `<summary style="cursor:pointer;color:#e2e8f0;font-size:.9em;font-weight:700;">Gallery review by team</summary><p style="margin:8px 0;font-size:.76em;color:#64748b;">Compare reviewed examples with larger, context-padded track detections. Reviewed-match counts are split by the alliance color providing the appearance evidence.</p>`;
    if (replayItems.length) {
        const counts = {}; for (const item of replayItems) counts[item.state || 'unknown'] = (counts[item.state || 'unknown'] || 0) + 1;
        block.innerHTML += `<p style="margin:5px 0 8px;color:#94a3b8;font-size:.78em;">Replay: ${Object.entries(counts).map(([label, count]) => `${galleryEsc(label)} ${count}`).join(' · ')}</p>`;
    }
    if (!relay) { block.innerHTML += '<p style="margin:0;color:#f59e0b;font-size:.82em;">Configure the relay above to review gallery candidates.</p>'; host.append(block); return; }
    const rowsByTeam = new Map();
    const outdatedRows = [];
    for (const review of reviews) {
        const bundle = review['gallery-bundle'];
        const teams = Array.isArray(bundle?.teamIds) ? bundle.teamIds : [];
        if (!teams.length) {
            outdatedRows.push({ review, team: 'outdated bundle', current: '—', candidates: '—', disabled: true, batchCount: 1 });
            continue;
        }
        teams.forEach(teamValue => {
            const team = String(teamValue);
            const contribution = {
                review, team,
                current: bundle.currentImagesByTeam?.[team] ?? '—',
                candidates: bundle.candidatesByTeam?.[team] ?? '—',
                submitted: galleryAnswerHasTeam(review['gallery-answer'], team),
                at: bundle?.at || 0,
            };
            const group = rowsByTeam.get(team) || [];
            group.push(contribution);
            rowsByTeam.set(team, group);
        });
    }
    const rows = [...rowsByTeam.entries()].map(([team, contributions]) => {
        contributions.sort((a, b) => a.at - b.at);
        const pending = contributions.filter(item => !item.submitted);
        // A team is one season gallery. Match bundles are merely successive batches
        // of candidate evidence, so expose one row and advance it oldest-first.
        const active = pending[0] || contributions[contributions.length - 1];
        return {
            ...active,
            team,
            submitted: pending.length === 0,
            batchCount: contributions.length,
            pendingCount: pending.length,
            pendingContributions: pending,
        };
    }).sort((a, b) => Number(a.team) - Number(b.team));
    rows.push(...outdatedRows);
    _galleryReviewQueue = rows.flatMap(row => (row.pendingContributions || []).map(item => ({
        reviewId: item.review.id,
        team: row.team,
    })));
    if (!rows.length) { block.innerHTML += '<p style="margin:0;color:#64748b;font-size:.82em;">No team gallery bundles waiting.</p>'; host.append(block); return; }
    const table = document.createElement('table'); table.style.cssText = 'width:100%;border-collapse:collapse;font-size:.84em;';
    table.innerHTML = '<tr style="color:#64748b;text-align:left;"><th style="padding:6px 4px;">Team</th><th style="padding:6px 4px;">Reviewed matches</th><th style="padding:6px 4px;">Current</th><th style="padding:6px 4px;">Candidates</th><th style="padding:6px 4px;">State</th><th style="padding:6px 4px;text-align:right;">Action</th></tr>';
    rows.forEach(row => {
        const tr = document.createElement('tr'); tr.style.borderTop = '1px solid #1e293b';
        const submitted = !!row.submitted;
        const batchNote = row.batchCount > 1
            ? ` · ${row.pendingCount || 0}/${row.batchCount} batches pending` : '';
        const rowStatus = row.disabled ? 'outdated' : submitted ? 'submitted' : `ready${batchNote}`;
        const reviewed = allianceStats.get(String(row.team)) || { red: new Set(), blue: new Set() };
        const count = (color, set) => `<span style="color:${set.size ? (color === 'red' ? '#f87171' : '#60a5fa') : '#fbbf24'};font-weight:${set.size ? 600 : 800};${set.size ? '' : 'background:#78350f;padding:2px 5px;border-radius:4px;'}">${color[0].toUpperCase()} ${set.size}</span>`;
        tr.innerHTML = `<td style="padding:7px 4px;font-weight:600;">${galleryEsc(row.team)}</td><td style="padding:7px 4px;white-space:nowrap;">${count('red', reviewed.red)} · ${count('blue', reviewed.blue)}</td><td style="padding:7px 4px;">${galleryEsc(row.current)}</td><td style="padding:7px 4px;">${galleryEsc(row.candidates)}</td><td style="padding:7px 4px;color:${submitted ? '#22c55e' : '#f59e0b'};">${galleryEsc(rowStatus)}</td><td style="padding:7px 4px;text-align:right;"><button class="galleryOpen" ${row.disabled ? 'disabled' : ''} style="padding:5px 10px;background:#2563eb;color:#fff;border:0;border-radius:5px;cursor:pointer;">Review</button></td>`;
        tr.querySelector('.galleryOpen').onclick = async () => { const loaded = await loadGalleryReviewBundleV2(relay, row.review.id); if (loaded) renderGalleryReviewPanelV2(host, relay, loaded, row.team); };
        table.appendChild(tr);
    });
    const scroll = document.createElement('div'); scroll.className = 'trk-scroll';
    scroll.appendChild(table); block.appendChild(scroll); host.append(block);
}
