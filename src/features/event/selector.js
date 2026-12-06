// Event selection: the event picker overlay (preset events by year with archive badges, or a
// custom key) and updateAppEventKey, which labels the app for the event and pulls its routes.
// Picking a new event silently clears the old one and resets state.nexusMatchCache.
// Registers window.openEventSelector, closeEventSelector, selectPresetEvent, selectCustomEvent.

import { syncRoutesForOffline } from '../rtrack/offline-routes.js';
import { EVENT_SOURCES as SCOUTING_SOURCES, getGameConfig } from '../../../games/registry.js';
import { findArchiveUrl, updateOBEStatus, loadEventArchive } from '../scouting/archive.js';
import { renderScoutingSection } from '../scouting/data-tab.js';
import { state } from '../../core/state.js';
import { _silentClearEvent } from './clear.js';
import { renderTeamFinder } from '../home/team-finder.js';
import { renderLiveEventHome } from '../home/banner.js';

export function updateAppEventKey(eventKey) {
    const subtitle = document.getElementById('headerSubtitle');
    const selectBtn = document.getElementById('selectEventBtn');
    if (eventKey) {
        if (subtitle) subtitle.textContent = eventKey;
        document.title = `Nashoba Robotics — ${eventKey}`;
        if (selectBtn) selectBtn.textContent = 'Switch Event';
        // The event's routes come with the event. Deferred so callers that set the key
        // and then the input field have both done by the time it reads them.
        setTimeout(() => { try { syncRoutesForOffline(String(eventKey).trim().toLowerCase()); } catch {} }, 0);
    } else {
        if (subtitle) subtitle.textContent = 'Event Hub';
        document.title = 'Nashoba Robotics — Event Hub';
        if (selectBtn) selectBtn.textContent = 'Select Event';
    }
    if (document.getElementById('home-tab-live')?.style.display !== 'none') renderLiveEventHome();
    if (document.getElementById('teamFinderView')?.style.display !== 'none') renderTeamFinder(document.getElementById('teamFinderSearch')?.value || '');
}

export const PUBLIC_ARCHIVE_TYPES = 'publicArchiveTypes';   // { eventKey: 'full'|'config'|'plain' }

export function showEventSelector() {
    const overlay = document.getElementById('event-selector-overlay');
    if (!overlay) return;

    const localReg = JSON.parse(localStorage.getItem('localArchiveRegistry') || '{}');

    const archiveBadge = type => type === 'config'
        ? `<span style="color:#f59e0b;font-size:0.72em;font-weight:700;margin-top:2px;">Config archive</span>`
        : type === 'full'
        ? `<span style="color:#60a5fa;font-size:0.72em;font-weight:700;margin-top:2px;">Full archive</span>`
        : `<span style="color:#94a3b8;font-size:0.72em;margin-top:2px;">Archive</span>`;

    // An archive published under public/scouting/ counts as much as one saved on this
    // device -- without this the badge only appeared after loading the event once. The
    // last probe result is remembered so the badges also show offline.
    const pubReg = JSON.parse(localStorage.getItem(PUBLIC_ARCHIVE_TYPES) || '{}');
    const typeOf = key => localReg[key]?.archiveType || pubReg[key] || null;

    const makeCard = (key, sublabel, archiveType) => `
        <button class="event-preset-card" data-event-key="${key}" onclick="window.selectPresetEvent('${key}')">
            <span class="preset-key">${key}</span>
            ${sublabel ? `<span class="preset-sublabel">${sublabel}</span>` : ''}
            <span class="preset-archive">${archiveType ? archiveBadge(archiveType) : ''}</span>
        </button>`;

    // Build preset cards grouped by year, newest first
    const byYear = {};
    for (const [key, src] of Object.entries(SCOUTING_SOURCES)) {
        const year = key.slice(0, 4);
        if (!byYear[year]) byYear[year] = [];
        byYear[year].push({ key, src });
    }
    const years = Object.keys(byYear).sort((a, b) => b - a);

    // Registry-only events: saved/loaded archives not in SCOUTING_SOURCES
    const registryOnlyKeys = Object.keys(localReg).filter(k => !SCOUTING_SOURCES[k]);

    const makeSection = (label, cards, isOpen) =>
        `<details class="event-year-section"${isOpen ? ' open' : ''}>
            <summary class="event-selector-year-label"><span>${label}</span><span class="year-arrow">▾</span></summary>
            <div class="year-cards">${cards}</div>
        </details>`;

    const presetsEl = document.getElementById('event-selector-presets');
    if (presetsEl) {
        const sourceSections = years.map((year, i) => {
            const cards = byYear[year].map(({ key, src }) => {
                const gameConfig = getGameConfig(key);
                const sublabel = [src.label, gameConfig ? `${gameConfig.name} ${year}` : null]
                    .filter(Boolean).join(' · ');
                return makeCard(key, sublabel, typeOf(key));
            }).join('');
            return makeSection(year, cards, i === 0);
        }).join('');

        const archiveSection = registryOnlyKeys.length ? (() => {
            const cards = registryOnlyKeys.map(key => {
                const gameConfig = getGameConfig(key);
                const sublabel = gameConfig ? `${gameConfig.name} ${gameConfig.year}` : null;
                return makeCard(key, sublabel, typeOf(key));
            }).join('');
            return makeSection('My Archives', cards, true);
        })() : '';

        presetsEl.innerHTML = archiveSection + sourceSections;

        // Refresh the published-archive badges in the background.
        if (navigator.onLine) {
            const keys = Object.keys(SCOUTING_SOURCES).filter(k => !localReg[k]?.archiveType);
            Promise.all(keys.map(async k => {
                const url = await findArchiveUrl(k);
                return [k, url ? (/_full_archive\.json$/.test(url) ? 'full'
                    : /_config_archive\.json$/.test(url) ? 'config' : 'plain') : null];
            })).then(found => {
                const next = {};
                for (const [k, t] of found) if (t) next[k] = t;
                localStorage.setItem(PUBLIC_ARCHIVE_TYPES, JSON.stringify(next));
                for (const [k, t] of found) {
                    const slot = presetsEl.querySelector(`[data-event-key="${k}"] .preset-archive`);
                    if (slot) slot.innerHTML = t ? archiveBadge(t) : '';
                }
            }).catch(() => {});
        }
    }

    // Show "Continue with [key]" if a key is already saved
    const savedKey = localStorage.getItem('lastEventKey');
    const continueDiv = document.getElementById('event-selector-continue');
    const continueBtn = document.getElementById('event-selector-continue-btn');
    if (savedKey && continueDiv && continueBtn) {
        continueBtn.textContent = `Continue with ${savedKey}`;
        continueDiv.style.display = 'block';
    } else if (continueDiv) {
        continueDiv.style.display = 'none';
    }

    overlay.style.display = 'flex';
}

window.closeEventSelector = function () {
    const overlay = document.getElementById('event-selector-overlay');
    if (overlay) overlay.style.display = 'none';
};

window.selectPresetEvent = async function (key) {
    const input = document.getElementById('eventKeyInput');
    const existingKey = input?.value.trim().toLowerCase();
    if (existingKey && existingKey !== key) {
        await _silentClearEvent(existingKey);
        state.nexusMatchCache = {};
    }

    if (input) input.value = key;
    localStorage.setItem('lastEventKey', key);
    updateAppEventKey(key);
    updateOBEStatus(key);
    renderScoutingSection();
    window.closeEventSelector();

    // Auto-load archive if one exists for this event
    const hint = document.getElementById('archiveHint');
    if (hint) hint.innerHTML = `<span style="color:#64748b;font-size:0.82em;">Checking for archive…</span>`;
    await loadEventArchive(key);
};

window.selectCustomEvent = function () {
    const input = document.getElementById('event-selector-custom-input');
    const key = input?.value.trim().toLowerCase();
    if (!key) return;
    window.selectPresetEvent(key);
};

window.openEventSelector = function () { showEventSelector(); };
