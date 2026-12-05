// ESLint is here for ONE job: catch references to names that do not exist.
//
// The app has no type checker and `vite build` does not resolve free variables, so a
// function moved into a module without its import still builds -- and then throws a
// ReferenceError only when someone clicks the button that reaches it. `no-undef` finds
// those statically. See docs/REFACTOR_PLAN.md (Phase 0).
//
// Style rules are deliberately off: this is a safety net for the main.js refactor, not
// a formatter, and a noisy lint run is one people learn to ignore.

import globals from 'globals';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

// Every `window.name = ...` in the app makes `name` a real global at runtime, and
// index.html's inline onclick="name()" handlers depend on that. Scanning for them here
// (instead of keeping a hand-written list) keeps lint correct as code moves between
// modules: a handler is known wherever it is defined.
const APP_SOURCES = ['main.js', 'teamQuips.js', 'games', 'src'];

function listJs(path) {
    let st;
    try { st = statSync(path); } catch { return []; }
    if (st.isFile()) return path.endsWith('.js') ? [path] : [];
    return readdirSync(path).flatMap(name => listJs(join(path, name)));
}

function windowGlobals() {
    const names = {};
    const exported = new Set();
    for (const file of APP_SOURCES.flatMap(listJs)) {
        const text = readFileSync(file, 'utf8');
        for (const m of text.matchAll(/^\s*window\.([A-Za-z_$][\w$]*)\s*=(?!=)/gm)) {
            names[m[1]] = 'writable';
        }
        for (const m of text.matchAll(/^export\s+(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/gm)) {
            exported.add(m[1]);
        }
    }
    // A name a module EXPORTS must be imported, even if it is also mirrored onto window
    // (e.g. window.db, kept for the console). Otherwise a module could use `db` with no
    // import and lint would pass because of the mirror.
    for (const n of exported) delete names[n];
    return names;
}

export default [
    {
        ignores: ['dist/**', 'node_modules/**', 'robot-tracker/**', 'public/**',
                  'nexus-relay/**', 'rtrack-relay/**', '**/.wrangler/**'],
    },
    {
        files: ['main.js', 'teamQuips.js', 'games/**/*.js', 'src/**/*.js'],
        languageOptions: {
            ecmaVersion: 'latest',
            sourceType: 'module',
            globals: {
                ...globals.browser,
                ...windowGlobals(),
                YT: 'readonly',            // YouTube IFrame API, loaded at runtime
                LZString: 'readonly',      // lz-string, <script> tag in index.html
            },
        },
        rules: {
            'no-undef': 'error',
            // Redeclaring a top-level name silently shadows it once code is split up.
            'no-redeclare': 'error',
            'no-dupe-keys': 'error',
            'no-import-assign': 'error',   // reassigning an imported binding (see state.js rule)
        },
    },
    {
        files: ['tests/**/*.js', 'eslint.config.js', 'vite.config.js', 'vitest.config.js', 'tools/**/*.mjs'],
        languageOptions: {
            ecmaVersion: 'latest',
            sourceType: 'module',
            globals: { ...globals.node },
        },
        rules: { 'no-undef': 'error' },
    },
];
