// Field geometry for robot tracks: orientation flips, normalisation, camera points, and
// when autonomous ends in a track file, and the colour each robot is drawn in. Pure.

// Field metres -> normalized 0-1 on the field image. The mapping ships INSIDE the track
// file (fieldRectPx / pxPerMeter / imageSize) precisely so the app never needs anything
// from robot-tracker/calib/, which is not deployed.
// The field PNG is drawn with y=0 at the BOTTOM. When the camera sat behind the y=FW
// touchline instead -- which is the case on 2026necmp1 -- everything in the plot is
// upside-down relative to what anyone watching the video saw, and reading a route means
// mentally inverting it.
//
// `cameraSide` comes from which half of the field the camera CANNOT fully see: a side
// camera loses its own corners to the edge of its field of view, not the far ones.
// See project.visible_region for the two measurements that establish it.
//
// A 180-DEGREE ROTATION, NOT A VERTICAL FLIP. Flipping y alone puts the camera's side
// at the bottom but mirrors left and right, so a robot that went right on screen goes
// left in the plot -- worse than leaving it alone, because it looks correct. Rotating
// maps (x,y) -> (FL-x, FW-y) and preserves handedness as seen from behind the camera.
//
// `cameraSide` is derived per calibration (see project.visible_region); which end a
// camera sits at is a property of the venue, not of the sport. Null means unknown, and
// unknown must draw as-is rather than guess.
// ROTATE THE WHOLE COMPOSITE, NOT THE COORDINATES. Transforming field metres before
// projection was the first attempt and it is wrong: the PNG depicts fixed red and blue
// ends, so rotating only the points draws every robot at the opposite alliance's end of
// a field that did not move. The image and the overlay have to turn together, which is
// one CSS transform on the element that contains both -- and the canvas needs no change
// at all. It is also why nothing here draws text: rotated labels would be upside down,
// and the team names live in chips outside the canvas.
export function _trackFlip(doc) {
    return doc?.field?.cameraSide === 'high-y';
}

// Applied to the wrapper holding the field <img> and its <canvas>.
export function applyFieldOrientation(el, doc) {
    if (!el) return;
    el.style.transform = _trackFlip(doc) ? 'rotate(180deg)' : '';
}

export function _trackNorm(doc) {
    const f = doc.field, R = f.fieldRectPx, ppm = f.pxPerMeter;
    const [W, H] = f.imageSize;
    // image +y maps to field -y, hence (y1 - Y) rather than (y0 + Y)
    return (x, y) => [(R.x0 + x * ppm) / W, (R.y1 - y * ppm) / H];
}

// Routes in the camera's perspective. Each robot carries `uv`, [u0, v0, u1, v1, ...] in
// 1920x1080 video pixels parallel to its samples, so drawing is a scale -- no projection
// in the app. Returns the points drawn, for clicks.
export function _camPoints(r) {
    const uv = r.uv, S = r.samples || [];
    if (!Array.isArray(uv) || uv.length !== 2 * S.length) return [];
    const out = [];
    for (let k = 0; k < S.length; k++) {
        const u = uv[2 * k], v = uv[2 * k + 1];
        if (u !== null && v !== null) out.push({ t: S[k].t, u, v });
    }
    return out;
}

// Auto ends at this many seconds after auto start. Exports carry it in
// sampling.phases.autoEndT; older files predate that field, so fall back to the 2026
// rulebook value rather than drawing nothing.
export const AUTO_END_DEFAULT = 20;

export function autoEndOf(doc) {
    // `phases` is a TOP-LEVEL key of the export, not a child of `sampling`. This read
    // the nested path for a while and therefore always got undefined, silently falling
    // back to the constant below -- which happens to equal C.AUTO_S, so the auto toggle
    // looked correct while ignoring the file entirely. Both paths are accepted now: the
    // real one first, the mistaken one after, so nothing that may have been written in
    // the wrong shape is orphaned.
    const v = doc?.phases?.autoEndT ?? doc?.sampling?.phases?.autoEndT;
    return (typeof v === 'number' && v > 0) ? v : AUTO_END_DEFAULT;
}

// A robot whose route is its own pose log (rtrack.logtracks), not the video tracker.
export function isLogRoute(robot) {
    return robot?.source === 'wpilog';
}

// Three shades per alliance so three robots of one colour stay distinguishable,
// matching the R1-R3 / B1-B3 intent of _FC in features/tools/field-drawing.js.
const _TRACK_SHADES = {
    red:  ['#ef4444', '#f87171', '#b91c1c'],
    blue: ['#3b82f6', '#60a5fa', '#1d4ed8'],
};

// One colour per robot: its station's shade, or its index when the station is unknown.
export function trackColourFor(robot, i) {
    const set = _TRACK_SHADES[robot.alliance] || ['#9aa0a6'];
    return set[((robot.station ? robot.station - 1 : i) % set.length + set.length) % set.length];
}
