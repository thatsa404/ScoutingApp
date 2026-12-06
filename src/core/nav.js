// Navigation helpers: match ordering, previous/next steppers in the team, match and
// route headers, back-button layers (history.pushState), and the split-view right
// panel stack.
// Calls up into screens (switchView, viewTeamDetail, viewMatchDetail, the match-detail
// and lightbox closers) go through window.* on purpose: core must not import features.
// Window handlers: goBack, pushNavState and friends as defined below.

import { db } from './db.js';
import { state } from './state.js';

export const rightPanelHistory = [];

export function pushCurrentRightPanel() {
    if (!document.body.classList.contains('split-ui')) return;
    for (const id of ['teamDetailView', 'matchDetailView', 'matchPrepView']) {
        const el = document.getElementById(id);
        const d = el?.style.display;
        if (d && d !== 'none') {
            rightPanelHistory.push({ id, display: d });
            el.style.display = 'none';
            return;
        }
    }
}

export function popRightPanel() {
    if (rightPanelHistory.length === 0) return false;
    const { id, display } = rightPanelHistory.pop();
    document.getElementById(id).style.display = display;
    return true;
}

// Push a history entry so the native back gesture can dismiss overlays
export function pushNavState(overlay) {
    // One entry per OVERLAY, not per item: stepping to the next team or match re-opens the
    // same overlay, and an entry for each would make Back walk back through every one.
    if (history.state?.overlay === overlay) return;
    history.pushState({ overlay }, '');
}

// Arrow buttons in each header, and a horizontal swipe on the header itself. Swipes are
// kept to the header on purpose: the pages below scroll sideways (tables, charts) and the
// route inspector pans its plots, so a swipe there already means something.
export const _matchOrderRe = /_(qm|ef|qf|sf|f)(\d+)(?:m(\d+))?$/;

export function matchOrder(key) {
    const m = _matchOrderRe.exec(String(key));
    if (!m) return [9, 0, 0];
    return [{ qm: 0, ef: 1, qf: 2, sf: 3, f: 4 }[m[1]], Number(m[2]), Number(m[3] || 0)];
}

export const cmpMatch = (a, b) => {
    const x = matchOrder(a), y = matchOrder(b);
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] || String(a).localeCompare(String(b));
};

export const shortKey = (k) => String(k).replace(/^[^_]+_/, '');

// prev / next: { label, title, go } or null (disabled)
export function setStepNav(host, prev, next) {
    if (!host) return;
    host.textContent = '';
    for (const [dir, it] of [['prev', prev], ['next', next]]) {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'step-btn'; b.dataset.dir = dir; b.disabled = !it;
        const lbl = document.createElement('span');
        lbl.className = 'lbl'; lbl.textContent = it ? it.label : '';
        if (dir === 'prev') { b.append('\u2039', lbl); lbl.textContent = it ? ' ' + it.label : ''; }
        else { lbl.textContent = it ? it.label + ' ' : ''; b.append(lbl, '\u203a'); }
        b.title = it ? (dir === 'prev' ? 'Previous: ' : 'Next: ') + it.title : (dir === 'prev' ? 'No previous' : 'No next');
        if (it) b.onclick = (e) => { e.stopPropagation(); it.go(); };
        host.appendChild(b);
    }
}

export function attachStepSwipe(el, getNav) {
    if (!el || el._stepSwipe) return;
    el._stepSwipe = true;
    el.style.touchAction = 'pan-y';
    let x0 = null, y0 = 0, t0 = 0;
    el.addEventListener('pointerdown', (e) => {
        if (e.target.closest('button, a, input, select, textarea')) { x0 = null; return; }
        x0 = e.clientX; y0 = e.clientY; t0 = performance.now();
    });
    el.addEventListener('pointerup', (e) => {
        if (x0 === null) return;
        const dx = e.clientX - x0, dy = e.clientY - y0, dt = performance.now() - t0;
        x0 = null;
        if (Math.abs(dx) < 60 || Math.abs(dx) < 2 * Math.abs(dy) || dt > 700) return;
        const nav = getNav();
        (dx < 0 ? nav?.next : nav?.prev)?.go();      // swipe left = next, right = previous
    });
    el.addEventListener('pointercancel', () => { x0 = null; });
}

// A second tap while one step is still loading is ignored, not queued.
let _stepBusy = false;

export async function stepTo(fn) {
    if (_stepBusy) return;
    _stepBusy = true;
    try { await fn(); } finally { _stepBusy = false; }
}

let _teamNav = null;

let _matchNav = null;

export async function setTeamNav(team) {
    const host = document.getElementById('detailNav');
    if (!host) return;
    setStepNav(host, null, null);
    let nums = [];
    try { nums = (await db.teams.where('eventKey').equals(team.eventKey).toArray()).map(t => Number(t.teamNumber)).sort((a, b) => a - b); } catch { /* no event */ }
    if (Number(state.activeTeamNumber) !== Number(team.teamNumber)) return;      // a newer team took over
    const i = nums.indexOf(Number(team.teamNumber));
    const mk = (n) => n == null ? null : { label: String(n), title: `Team ${n}`, go: () => stepTo(async () => {
        await window.viewTeamDetail(n, state.lastDetailTab);        // stay on the same tab: compare team to team
        document.querySelectorAll('#teamDetailView .detail-tab-content').forEach(c => { c.scrollTop = 0; });
    }) };
    _teamNav = { prev: i > 0 ? mk(nums[i - 1]) : null, next: (i >= 0 && i < nums.length - 1) ? mk(nums[i + 1]) : null };
    setStepNav(host, _teamNav.prev, _teamNav.next);
    attachStepSwipe(host.parentElement, () => _teamNav);
}

export async function setMatchNav(match) {
    const host = document.getElementById('matchNav');
    if (!host) return;
    setStepNav(host, null, null);
    let list = [];
    try {
        list = (await db.matches.where('eventKey').equals(match.eventKey).toArray())
            .filter(m => m.key === match.key || (Number(m.redScore) >= 0 && Number(m.blueScore) >= 0))   // played ones, like the schedule
            .sort((a, b) => cmpMatch(a.key, b.key));
    } catch { /* no event */ }
    if (state._activeMatchKey !== match.key) return;
    const i = list.findIndex(m => m.key === match.key);
    const mk = (m) => m && { label: 'Q' + m.matchNumber, title: `Qual ${m.matchNumber}`, go: () => stepTo(async () => {
        await window.viewMatchDetail(m.key);
        const v = document.getElementById('matchDetailView');
        if (v) { v.scrollTop = 0; v.querySelector('.modal-content')?.scrollTo?.(0, 0); }
    }) };
    _matchNav = { prev: i > 0 ? mk(list[i - 1]) : null, next: (i >= 0 && i < list.length - 1) ? mk(list[i + 1]) : null };
    setStepNav(host, _matchNav.prev, _matchNav.next);
    attachStepSwipe(host.parentElement, () => _matchNav);
}

// LAYERED OVERLAYS (the route inspector, full-screen routes, the gallery review panel):
// the phone's Back must do what the on-screen Close does, and Close must not leave a dead
// Back press behind. pushNavState above leaves its history entry in place when an overlay
// is closed by its own button, so the next Back appears to do nothing; layers keep their
// entry honest instead --
//   open   push one entry (once per layer; replacing an open layer reuses it)
//   Back   the popstate handler closes the topmost layer, which is already one step back
//   Close  the layer's own close calls navLayerClosed, which steps history back over its
//          entry so Back is not wasted
export const _navLayers = [];       // [{ id, close, isOpen, viaBack }], oldest first

let _navExpectPop = false;   // the next popstate is OUR history.back(), not the user's

export function navLayerOpen(id, close, isOpen = () => true) {
    const have = _navLayers.find(l => l.id === id);
    if (have) { have.close = close; have.isOpen = isOpen; return; }
    history.pushState({ overlay: id }, '');
    _navLayers.push({ id, close, isOpen, viaBack: false });
}

export function navLayerClosed(id) {
    const i = _navLayers.findIndex(l => l.id === id);
    if (i < 0) return;
    const [layer] = _navLayers.splice(i, 1);
    if (layer.viaBack || history.state?.overlay !== id) return;   // Back already consumed it
    _navExpectPop = true;
    history.back();
    // if the browser never reports the pop, do not swallow the user's next Back
    setTimeout(() => { _navExpectPop = false; }, 800);
}

// Returns true when a layer took the Back press.
export function navLayerBack() {
    if (_navExpectPop) { _navExpectPop = false; return true; }
    while (_navLayers.length) {
        const layer = _navLayers[_navLayers.length - 1];
        if (!layer.isOpen()) { _navLayers.pop(); continue; }   // closed some other way
        layer.viaBack = true;
        layer.close();
        const k = _navLayers.indexOf(layer);
        if (k >= 0) _navLayers.splice(k, 1);
        return true;
    }
    return false;
}

export function updateDetailBackButton() {
    const btn = document.getElementById('detailBackBtn');
    if (!btn) return;

    // Change the label based on where the user was previously
    if (window.previousView === 'matchPrepView') {
        btn.innerText = '← Back';
    } else if (window.previousView === 'teamView') {
        btn.innerText = '← Back to Statbotics';
    } else {
        btn.innerText = '← Back';
    }
}
window.updateDetailBackButton = updateDetailBackButton;

window.goBack = function () {
    if (document.body.classList.contains('split-ui')) {
        document.getElementById('teamDetailView').style.display = 'none';
        if (!popRightPanel()) {
            document.getElementById('splitRightPanel').style.display = 'flex';
        }
        return;
    }
    // Always hide the overlay explicitly — it may have been opened in split mode
    // before the user switched to desktop, leaving currentView pointing at the
    // left-panel view instead of teamDetailView.
    document.getElementById('teamDetailView').style.display = 'none';
    window.switchView(window.previousView);
};

// Called once at startup (src/main.js), where main.js used to run this inline.
// Native back gesture/button: close the topmost visible overlay.
export function initNavigation() {
    window.addEventListener('popstate', () => {
        if (navLayerBack()) return;
        if (document.getElementById('scoutingBreakdownModal').style.display !== 'none') {
            window.closeScoutingBreakdown();
        } else if (document.getElementById('photoLightbox').style.display !== 'none') {
            window.closeLightbox();
        } else if (document.getElementById('matchDetailView').style.display !== 'none') {
            window.closeMatchDetail();
        } else if (document.getElementById('teamDetailView').style.display !== 'none') {
            window.goBack();
        } else if (window.currentView === 'matchPrepView') {
            window.switchView('scheduleView');
        }
    });
}
