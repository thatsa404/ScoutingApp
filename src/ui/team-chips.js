// Team presentation shared by many screens: tier badges and colours, our-team star,
// EPA rank tiers, and mobile team chips with long-press (initTeamChips registers the
// listeners once at startup). Long-press calls window.highlightTeam (schedule/match-prep)
// through window on purpose: shared UI must not import features.

import { escapeMobileText } from '../core/format.js';

export const TIER_BG  = { S: '#f59e0b', A: '#4ade80', B: '#a855f7', C: '#64748b' };

export const TIER_STYLE = {
    S: { color: '#f59e0b', bg: 'rgba(245,158,11,0.08)' },
    A: { color: '#4ade80', bg: 'rgba(74,222,128,0.07)' },
    B: { color: '#a855f7', bg: 'rgba(168,85,247,0.06)' },
    C: { color: '#64748b', bg: 'rgba(100,116,139,0.03)' },
};

export function tierBadge(tier, extraClass = '', label = '') {
    const bg = TIER_BG[tier] || TIER_BG.C;
    const fg = tier === 'C' ? '#f8fafc' : '#0f172a';
    const text = label ? `${tier} ${label}` : tier;
    return `<span class="${extraClass}" style="display:inline-block;padding:1px 7px;border-radius:4px;font-size:0.72em;font-weight:800;background:${bg};color:${fg};letter-spacing:0.06em;vertical-align:middle;">${text}</span>`;
}

export const OWN_TEAM = '1768';

export function ownStar(tn) {
    return String(tn) === OWN_TEAM
        ? `<span style="color:#fbbf24;font-size:0.65em;vertical-align:middle;margin-left:3px;line-height:1;">★</span>`
        : '';
}

export function epaRankTier(allTeams, myVal, fieldFn) {
    const vals = allTeams.map(fieldFn).filter(v => v != null && !isNaN(v)).sort((a, b) => b - a);
    const rank = vals.findIndex(v => v <= myVal + 0.001);
    const r = rank < 0 ? vals.length : rank;
    return r < 8 ? 'S' : r < 20 ? 'A' : r < 32 ? 'B' : 'C';
}

export function mobileTeamChip(teamNumber, alliance) {
    const team = String(teamNumber);
    const own = team === OWN_TEAM ? ' is-own' : '';
    return `<button class="mobile-team-chip ${alliance}${own}" data-team="${escapeMobileText(team)}"
        aria-label="Open team ${escapeMobileText(team)} details"
        onclick="openMobileTeamProfile('${encodeURIComponent(team)}')">${escapeMobileText(team)}${team === OWN_TEAM ? ' ★' : ''}</button>`;
}

// Long-press a mobile schedule chip to highlight the team (like the desktop table's
// click); a plain tap keeps opening its profile via the chip's own onclick. Delegated
// on document rather than wired per-chip, so it keeps working across every re-render
// of the match cards without re-attaching anything.
export const CHIP_LONG_PRESS_MS = 500;

export const CHIP_MOVE_CANCEL_PX = 10;

let _chipPressTimer = null, _chipPressXY = null, _chipSuppressClick = false;

export function _chipPressStart(e) {
    const chip = e.target.closest('.mobile-team-chip');
    if (!chip || !e.isPrimary) return;
    _chipPressXY = { x: e.clientX, y: e.clientY };
    clearTimeout(_chipPressTimer);
    _chipPressTimer = setTimeout(() => {
        _chipPressTimer = null;
        _chipSuppressClick = true;          // eat the click the browser fires after pointerup
        if (navigator.vibrate) navigator.vibrate(12);
        window.highlightTeam(chip.dataset.team);
    }, CHIP_LONG_PRESS_MS);
}

export function _chipPressMove(e) {
    if (!_chipPressTimer || !_chipPressXY) return;
    // A finger sliding off the chip is a scroll, not a hold -- don't hijack it.
    if (Math.hypot(e.clientX - _chipPressXY.x, e.clientY - _chipPressXY.y) > CHIP_MOVE_CANCEL_PX) {
        clearTimeout(_chipPressTimer);
        _chipPressTimer = null;
    }
}

export function _chipPressEnd() {
    clearTimeout(_chipPressTimer);
    _chipPressTimer = null;
}

// Called once at startup, at the point main.js used to register these listeners.
export function initTeamChips() {
    document.addEventListener('pointerdown', _chipPressStart);
    document.addEventListener('pointermove', _chipPressMove);
    document.addEventListener('pointerup', _chipPressEnd);
    document.addEventListener('pointercancel', _chipPressEnd);
    // Capture phase, ahead of the chip's own onclick attribute, so a long-press's resulting
    // click never reaches openMobileTeamProfile.
    document.addEventListener('click', e => {
        if (!_chipSuppressClick) return;
        _chipSuppressClick = false;
        if (e.target.closest('.mobile-team-chip')) {
            e.preventDefault();
            e.stopImmediatePropagation();
        }
    }, true);
}
