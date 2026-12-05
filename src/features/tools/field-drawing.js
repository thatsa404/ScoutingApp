// Tools > Field tab: the season's field image with a drawing canvas on top (pen colours,
// undo, erase, fullscreen). Exported lets are the drawing state; initFieldDrawing runs once
// at boot. Registers window.fieldToggleDraw, fieldSetColor, fieldFullscreen, fieldUndo, fieldErase.

// Strokes: { pts: [{x,y}…] normalized to IMAGE rect (0–1), color }
//
// Key design: _fPt() reads img.getBoundingClientRect() live on every touch/mouse
// event. The canvas fills the wrapper via CSS (inset:0 100%/100%) and its buffer
// is sized to the image rendered dimensions. Coordinate mapping is always fresh —
// no timing-sensitive JS positioning that can fail mid-fullscreen-transition.
export let fieldStrokes       = [];

export let fieldDrawing       = false;

export let fieldCurrentStroke = [];

export let fieldCanvas        = null;

export let fieldCtx           = null;

export let fieldActiveYear    = null;

export let fieldDrawMode      = false;

export let fieldColor         = '#f8fafc'; // white default

// Match prep radar palette (R1-R3 red shades, B1-B3 blue shades) + white
export const _FC = [
    { id:'fcR1', color:'#ef4444', label:'R1' },
    { id:'fcR2', color:'#f87171', label:'R2' },
    { id:'fcR3', color:'#fca5a5', label:'R3' },
    { id:'fcB1', color:'#3b82f6', label:'B1' },
    { id:'fcB2', color:'#60a5fa', label:'B2' },
    { id:'fcB3', color:'#93c5fd', label:'B3' },
    { id:'fcW',  color:'#f8fafc', label:'W'  },
];

export function initFieldTab() {
    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase() || '';
    const year = eventKey.match(/^(\d{4})/)?.[1] || '2026';
    const container = document.getElementById('tools-tab-field');

    if (year !== fieldActiveYear) {
        fieldStrokes = [];
        fieldActiveYear = year;
    }

    const bs = `background:#1e293b;border:1px solid #334155;padding:6px 12px;border-radius:5px;cursor:pointer;font-size:0.82em;font-weight:600;color:`;
    const colorDots = _FC.map(c =>
        `<button id="${c.id}" onclick="fieldSetColor('${c.color}')" title="${c.label}"
            style="width:22px;height:22px;border-radius:4px;background:${c.color};border:2px solid ${c.color===fieldColor?'#fff':'transparent'};cursor:pointer;padding:0;flex-shrink:0;"></button>`
    ).join('');

    container.innerHTML = `
        <div id="fieldWrapper" style="border-radius:8px;overflow:hidden;">
            <div id="fieldToolbar" style="display:flex;gap:8px;align-items:center;padding:10px;flex-wrap:wrap;background:#0f172a;">
                <button id="fieldDrawToggle" onclick="fieldToggleDraw()" style="${bs}#94a3b8;">Draw</button>
                <button onclick="fieldUndo()"       style="${bs}#f8fafc;">Undo</button>
                <button onclick="fieldErase()"      style="${bs}#ef4444;">Erase All</button>
                <button onclick="fieldFullscreen()" style="${bs}#94a3b8;">⛶ Fullscreen</button>
                <div style="display:flex;gap:4px;align-items:center;margin-left:4px;">
                    <span style="color:#475569;font-size:0.72em;white-space:nowrap;">Color:</span>
                    ${colorDots}
                </div>
            </div>
            <div id="fieldImageWrap" style="position:relative;width:100%;max-width:960px;line-height:0;">
                <img id="fieldBgImg" src="${import.meta.env.BASE_URL}field/${year}-field.png"
                    style="display:block;width:100%;user-select:none;pointer-events:none;" draggable="false">
                <canvas id="fieldDrawCanvas"
                    style="position:absolute;inset:0;width:100%;height:100%;touch-action:none;"></canvas>
            </div>
        </div>`;

    fieldCanvas = document.getElementById('fieldDrawCanvas');
    fieldCtx    = fieldCanvas.getContext('2d');
    fieldDrawing = false;
    fieldCurrentStroke = [];
    _fUpdateToggle();

    const img = document.getElementById('fieldBgImg');
    const doSize = () => _fSizeCanvas(img);
    if (img.complete && img.naturalWidth) doSize();
    else img.addEventListener('load', doSize);

    // Bind to the wrapper so touch hits regardless of canvas buffer state.
    // touchstart/touchmove need passive:false to call preventDefault (blocks scroll).
    const wrap = document.getElementById('fieldImageWrap');
    wrap.addEventListener('mousedown',   _fDown);
    wrap.addEventListener('mousemove',   _fMove);
    wrap.addEventListener('mouseup',     _fUp);
    wrap.addEventListener('mouseleave',  _fUp);
    wrap.addEventListener('touchstart',  _fTouchStart, { passive: false });
    wrap.addEventListener('touchmove',   _fTouchMove,  { passive: false });
    wrap.addEventListener('touchend',    _fUp);
    wrap.addEventListener('touchcancel', _fUp);
}

// Resize the canvas drawing buffer to match the image's rendered dimensions.
// The canvas CSS (inset:0 / 100%×100%) already fills the wrapper — only the
// buffer needs updating so stroke line-width stays proportional.
export function _fSizeCanvas(img) {
    img = img || document.getElementById('fieldBgImg');
    if (!fieldCanvas || !img) return;
    const r = img.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return;
    fieldCanvas.width  = Math.round(r.width);
    fieldCanvas.height = Math.round(r.height);
    fieldRedraw();
}

export function _fUpdateToggle() {
    const btn = document.getElementById('fieldDrawToggle');
    if (!btn) return;
    if (fieldDrawMode) {
        btn.textContent = 'Drawing';
        btn.style.background  = '#166534';
        btn.style.color       = '#4ade80';
        btn.style.borderColor = '#166534';
    } else {
        btn.textContent = 'Draw';
        btn.style.background  = '#1e293b';
        btn.style.color       = '#94a3b8';
        btn.style.borderColor = '#334155';
    }
}

window.fieldToggleDraw = () => { fieldDrawMode = !fieldDrawMode; _fUpdateToggle(); };

window.fieldSetColor = (color) => {
    fieldColor = color;
    _FC.forEach(({ id, color: c }) => {
        const btn = document.getElementById(id);
        if (btn) btn.style.borderColor = c === color ? '#fff' : 'transparent';
    });
};

window.fieldFullscreen = () => {
    const el = document.getElementById('fieldWrapper');
    if (!el) return;

    if (document.fullscreenElement) { document.exitFullscreen(); return; }

    const isFaux = el.classList.contains('field-faux-fs');
    if (isFaux) {
        el.classList.remove('field-faux-fs');
        document.body.style.overflow = '';
        [60, 200].forEach(ms => setTimeout(() => _fSizeCanvas(), ms));
        return;
    }

    // iOS Safari does not support requestFullscreen on arbitrary elements —
    // use a CSS fixed-overlay as a universal fallback.
    const tryFaux = () => {
        el.classList.add('field-faux-fs');
        document.body.style.overflow = 'hidden';
        [60, 200, 450].forEach(ms => setTimeout(() => _fSizeCanvas(), ms));
    };
    if (el.requestFullscreen) el.requestFullscreen().catch(tryFaux);
    else tryFaux();
};

// _fPt reads the IMAGE's live bounding rect for coordinates, not the canvas.
// This is the key fix: accurate at call time regardless of canvas CSS state or
// any fullscreen transition timing.
export function _fPt(e) {
    const img = document.getElementById('fieldBgImg');
    const r = img ? img.getBoundingClientRect() : fieldCanvas.getBoundingClientRect();
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
}

export function _fDown(e)       { if (!fieldDrawMode) return; fieldDrawing = true; fieldCurrentStroke = [_fPt(e)]; }

export function _fMove(e)       { if (!fieldDrawing) return; fieldCurrentStroke.push(_fPt(e)); _fDrawLive(); }

export function _fUp()          { if (!fieldDrawing) return; fieldDrawing = false; if (fieldCurrentStroke.length) { fieldStrokes.push({ pts: [...fieldCurrentStroke], color: fieldColor }); fieldCurrentStroke = []; fieldRedraw(); } }

export function _fTouchStart(e) { e.preventDefault(); if (!fieldDrawMode) return; fieldDrawing = true; fieldCurrentStroke = [_fPt(e.touches[0])]; }

export function _fTouchMove(e)  { e.preventDefault(); if (!fieldDrawing) return; fieldCurrentStroke.push(_fPt(e.touches[0])); _fDrawLive(); }

export function _fStroke(ctx, stroke) {
    const { pts, color } = stroke;
    const W = fieldCanvas.width, H = fieldCanvas.height;
    if (!pts.length) return;
    ctx.strokeStyle = color;
    ctx.fillStyle   = color;
    ctx.beginPath();
    if (pts.length === 1) { ctx.arc(pts[0].x * W, pts[0].y * H, 2, 0, Math.PI * 2); ctx.fill(); return; }
    ctx.moveTo(pts[0].x * W, pts[0].y * H);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x * W, pts[i].y * H);
    ctx.stroke();
}

export function fieldRedraw() {
    if (!fieldCtx) return;
    fieldCtx.clearRect(0, 0, fieldCanvas.width, fieldCanvas.height);
    fieldCtx.lineWidth = 3;
    fieldCtx.lineCap   = 'round';
    fieldCtx.lineJoin  = 'round';
    for (const s of fieldStrokes) _fStroke(fieldCtx, s);
}

export function _fDrawLive() {
    fieldRedraw();
    const W = fieldCanvas.width, H = fieldCanvas.height;
    if (fieldCurrentStroke.length < 2) return;
    fieldCtx.strokeStyle = fieldColor;
    fieldCtx.lineWidth   = 3;
    fieldCtx.lineCap     = 'round';
    fieldCtx.lineJoin    = 'round';
    fieldCtx.beginPath();
    fieldCtx.moveTo(fieldCurrentStroke[0].x * W, fieldCurrentStroke[0].y * H);
    for (let i = 1; i < fieldCurrentStroke.length; i++)
        fieldCtx.lineTo(fieldCurrentStroke[i].x * W, fieldCurrentStroke[i].y * H);
    fieldCtx.stroke();
}

window.fieldUndo  = () => { fieldStrokes.pop(); fieldRedraw(); };

window.fieldErase = () => { fieldStrokes = []; fieldDrawing = false; fieldCurrentStroke = []; fieldRedraw(); };

// Called once at startup (src/main.js), where main.js used to run this inline.
// Resize after fullscreen transitions -- retry a few times for Android layout settling.
export function initFieldDrawing() {
    document.addEventListener('fullscreenchange', () => {
        if (!fieldCanvas) return;
        [60, 200, 450].forEach(ms => setTimeout(() => _fSizeCanvas(), ms));
    });
}
