#!/usr/bin/env node
// Move top-level `let` variables of a file onto the shared state object in
// src/core/state.js (docs/REFACTOR_PLAN.md, section 5.1).
//
//   node tools/to-state.mjs <file> --group "<comment>" <name> [<name> ...] [--dry-run]
//
// For each name it:
//   - finds the top-level `let` (it must be top-level and declared on its own);
//   - rewrites every reference that RESOLVES to that variable -- found with
//     eslint-scope, so locals, parameters and properties with the same name are left
//     alone -- to `state.name`, expanding shorthand `{ name }` to `{ name: state.name }`;
//   - deletes the declaration (and the comment block directly above it) and adds
//     `name: <initialiser>,` to the state object, under a `// <group>` comment and
//     keeping any trailing comment;
//   - adds `import { state } from '<relative>/src/core/state.js'` to <file> if needed.
//
// The initialiser is copied as text. If it uses names from <file>, `npm run lint`
// reports them in state.js -- state initialisers should be plain values.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative } from 'node:path';
import * as espree from 'espree';
import { analyze } from 'eslint-scope';

const STATE = 'src/core/state.js';
const STATE_HEADER = `// Mutable state shared between modules. ES module imports are read-only bindings, so a
// variable that more than one module ASSIGNS lives here instead (docs/REFACTOR_PLAN.md
// section 5.1). Always read and write it as state.name -- never destructure it, which
// takes a copy. Group fields by feature, with a comment saying who writes them.

export const state = {
};
`;

const argv = process.argv.slice(2);
const dry = argv.includes('--dry-run');
const gi = argv.indexOf('--group');
const group = gi >= 0 ? argv[gi + 1] : null;
const rest = argv.filter((a, i) => a !== '--dry-run' && i !== gi && i !== gi + 1);
const [file, ...names] = rest;
if (!file || !names.length || !group) {
    console.error('usage: node tools/to-state.mjs <file> --group "<comment>" <name>... [--dry-run]');
    process.exit(2);
}

const text = readFileSync(file, 'utf8');
const nl = text.includes('\r\n') ? '\r\n' : '\n';
const ast = espree.parse(text, { ecmaVersion: 'latest', sourceType: 'module', range: true, loc: true });
const scopes = analyze(ast, { ecmaVersion: 2022, sourceType: 'module' });
const moduleScope = scopes.globalScope.childScopes.find(s => s.type === 'module');

// parent links, for spotting shorthand properties
const parent = new Map();
(function walk(node) {
    for (const key of Object.keys(node)) {
        if (key === 'parent') continue;
        const v = node[key];
        for (const child of Array.isArray(v) ? v : [v]) {
            if (child && typeof child.type === 'string') { parent.set(child, node); walk(child); }
        }
    }
})(ast);

const edits = [];     // { start, end, text }
const fields = [];    // lines for state.js
let refCount = 0;

for (const name of names) {
    const variable = moduleScope.set.get(name);
    if (!variable) throw new Error(`${name}: not a top-level variable in ${file}`);
    const def = variable.defs[0];
    if (variable.defs.length !== 1 || def.type !== 'Variable' || def.parent.kind !== 'let') {
        throw new Error(`${name}: expected one top-level \`let\``);
    }
    const decl = def.parent;
    if (decl.declarations.length !== 1) throw new Error(`${name}: declared together with others; split the declaration first`);
    if (!ast.body.includes(decl)) throw new Error(`${name}: declaration is not a top-level statement`);

    // References (the declaration's own identifier is not one of them).
    for (const ref of variable.references) {
        const id = ref.identifier;
        if (id === def.name) continue;
        const p = parent.get(id);
        if (p?.type === 'Property' && p.shorthand && p.value === id) {
            edits.push({ start: p.range[0], end: p.range[1], text: `${name}: state.${name}` });
        } else {
            edits.push({ start: id.range[0], end: id.range[1], text: `state.${name}` });
        }
        refCount++;
    }

    // Remove the declaration line(s) plus the comment block directly above it.
    const lines = text.split(nl);
    const first = decl.loc.start.line - 1;
    const last = decl.loc.end.line - 1;
    let top = first;
    while (top > 0 && lines[top - 1].trimStart().startsWith('//') && !/^\/\/ (\d+\. |─{2,})/.test(lines[top - 1])) top--;
    const lineStart = idx => lines.slice(0, idx).reduce((n, l) => n + l.length + nl.length, 0);
    const trailing = lines[last].slice(decl.loc.end.column).trim();   // e.g. "// reset per cycle"
    const above = lines.slice(top, first).map(l => '    ' + l.trim());
    edits.push({ start: lineStart(top), end: lineStart(last + 1), text: '' });

    const init = def.node.init ? text.slice(def.node.init.range[0], def.node.init.range[1]) : 'undefined';
    fields.push(...above, `    ${name}: ${init.replace(/\n/g, '\n    ')},${trailing ? ' ' + trailing : ''}`);
    console.log(`${name.padEnd(28)} ${String(variable.references.length).padStart(3)} references`);
}

// apply edits back to front
edits.sort((a, b) => b.start - a.start);
for (let i = 1; i < edits.length; i++) {
    if (edits[i].end > edits[i - 1].start) throw new Error('overlapping edits -- move these variables in separate runs');
}
let out = text;
for (const e of edits) out = out.slice(0, e.start) + e.text + out.slice(e.end);

// import
let spec = relative(dirname(file), STATE).split('\\').join('/');
if (!spec.startsWith('.')) spec = './' + spec;
if (!out.includes(`from '${spec}'`)) {
    const ls = out.split(nl);
    let at = 0;
    ls.forEach((l, i) => { if (l.startsWith('import ')) at = i + 1; });
    ls.splice(at, 0, `import { state } from '${spec}';`);
    out = ls.join(nl);
}

// state.js
let st = existsSync(STATE) ? readFileSync(STATE, 'utf8') : STATE_HEADER;
const close = st.lastIndexOf('};');
const block = `    // ${group}\n${fields.join('\n')}\n`;
st = st.slice(0, close) + (st.slice(0, close).endsWith('{\n') ? '' : '\n') + block + st.slice(close);

console.log(`${refCount} references rewritten in ${file}; ${names.length} field(s) added to ${STATE}`);
if (dry) { console.log('(dry run: nothing written)'); process.exit(0); }
writeFileSync(file, out);
writeFileSync(STATE, st);
