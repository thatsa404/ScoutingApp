// Per-device UI preferences: split/standard mode, light/dark colour mode, config panel,
// team quips, and positioning of the mobile tab bars. setUIMode and switchHomeTab are
// called through window.* on purpose: core must not import features.

import { getTeamQuip } from '../../teamQuips.js';

export function initUIMode() {
    const saved = localStorage.getItem('uiMode');
    const hasManualPreference = localStorage.getItem('uiModeManual') === 'true' || saved === 'mobile' || saved === 'split';
    const mobileWidth = window.matchMedia('(max-width: 768px)');
    const autoMode = () => (mobileWidth.matches || /Mobi|Android|iPhone/i.test(navigator.userAgent)) ? 'mobile' : 'desktop';
    const apply = (mode, persist = false) => {
        window.setUIMode(mode, persist);
        window.switchHomeTab(mode === 'mobile' ? 'live' : 'setup');
    };
    if (saved && hasManualPreference) apply(saved, true);
    else {
        apply(autoMode());
        mobileWidth.addEventListener('change', event => {
            if (localStorage.getItem('uiModeManual') !== 'true') apply(event.matches ? 'mobile' : 'desktop');
        });
    }
}

window.setColorMode = function (mode) {
    localStorage.setItem('colorMode', mode);
    document.body.classList.toggle('light-mode', mode === 'light');
    document.getElementById('darkModeBtn')?.classList.toggle('active', mode === 'dark');
    document.getElementById('lightModeBtn')?.classList.toggle('active', mode === 'light');
};

window.toggleConfigPanel = function () {
    document.getElementById('config-panel')?.classList.toggle('open');
};

window.rerollQuip = function () {
    const container = document.getElementById('detailTeamQuip');
    const textEl = document.getElementById('detailTeamQuipText');
    if (!container || !container.dataset.tier || !textEl) return;
    // Re-roll always uses random tier-based quip, bypassing any event-specific quip
    textEl.textContent = getTeamQuip(Number(container.dataset.team), container.dataset.tier, true);
    container.dataset.hasEventQuip = 'false';
};

export function getQuipUserSeed() {
    let seed = parseInt(localStorage.getItem('quipUserSeed'), 10);
    if (!seed || isNaN(seed)) {
        seed = Math.floor(Math.random() * 0xffffffff);
        localStorage.setItem('quipUserSeed', String(seed));
    }
    return seed;
}

export function initColorMode() {
    const saved = localStorage.getItem('colorMode') || 'dark';
    window.setColorMode(saved);
}

export function positionMobileTabBars() {
    if (!document.body.classList.contains('mobile-ui')) return;
    const nav = document.querySelector('.mobile-bottom-nav');
    if (!nav) return;
    requestAnimationFrame(() => {
        const navTop = nav.getBoundingClientRect().top;
        const primaryBottom = window.innerHeight - navTop;
        // Position every visible primary tab bar flush against the nav bar
        document.querySelectorAll('.app-view > .detail-tabs').forEach(el => {
            el.style.bottom = primaryBottom + 'px';
        });
        // Force reflow, then position sub-tabs flush against dataTabs specifically
        const dataTabs = document.getElementById('dataTabs');
        if (dataTabs) {
            const tabTop = dataTabs.getBoundingClientRect().top;
            const subBottom = window.innerHeight - tabTop;
            ['tbaTabs', 'scoutingSubTabs'].forEach(id => {
                const el = document.getElementById(id);
                if (el) el.style.bottom = subBottom + 'px';
            });
        }
    });
}

// Keep old name as alias so existing call sites don't break
export const positionMobileSubTabs = positionMobileTabBars;

// Called once at startup (src/main.js), where main.js used to run this inline.
// A click anywhere outside the open config panel closes it.
export function initConfigPanel() {
    document.addEventListener('click', e => {
        const panel = document.getElementById('config-panel');
        const btn   = document.getElementById('configBtn');
        if (panel?.classList.contains('open') && !panel.contains(e.target) && !btn?.contains(e.target)) {
            panel.classList.remove('open');
        }
    });
}
