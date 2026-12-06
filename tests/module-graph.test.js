// Structural checks on the module graph that the build and lint can't see.
//
// A module that registers window.* handlers (onclick targets, cross-screen calls) only
// does so if something imports it. If nothing does, the bundle never loads it and the
// handlers silently don't exist -- found in phase 4 when the route inspector moved out
// and its button stopped working. So: every such module must be reachable from src/main.js.

import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as espree from 'espree';

const norm = p => normalize(p).split('\\').join('/');

function listJs(dir) {
    return readdirSync(dir, { withFileTypes: true }).flatMap(e =>
        e.isDirectory() ? listJs(join(dir, e.name)) : e.name.endsWith('.js') ? [norm(join(dir, e.name))] : []);
}

function parse(file) {
    return espree.parse(readFileSync(file, 'utf8'), { ecmaVersion: 'latest', sourceType: 'module', range: true });
}

// Relative imports and re-exports of a file, resolved to repo paths.
function localImports(file) {
    return parse(file).body
        .filter(n => (n.type === 'ImportDeclaration' || n.type === 'ExportNamedDeclaration' || n.type === 'ExportAllDeclaration')
            && n.source && n.source.value.startsWith('.'))
        .map(n => norm(join(dirname(file), n.source.value)));
}

function reachableFrom(entry) {
    const seen = new Set();
    const stack = [norm(entry)];
    while (stack.length) {
        const f = stack.pop();
        if (seen.has(f) || !existsSync(f)) continue;
        seen.add(f);
        stack.push(...localImports(f));
    }
    return seen;
}

const isWindowAssign = n => n.type === 'ExpressionStatement' && n.expression.type === 'AssignmentExpression'
    && n.expression.left.type === 'MemberExpression' && n.expression.left.object.name === 'window';
const registersWindowHandlers = file => parse(file).body.some(isWindowAssign);

// Handler name -> the module that defines it (window.name = function ... / = name).
function handlerOwners(files) {
    const owner = {};
    for (const f of files) for (const n of parse(f).body) {
        if (!isWindowAssign(n)) continue;
        const { left, right } = n.expression;
        if (/Function/.test(right.type) || (right.type === 'Identifier' && right.name === left.property.name)) owner[left.property.name] = f;
    }
    return owner;
}

function walk(node, visit) {
    if (!node || typeof node.type !== 'string') return;
    visit(node);
    for (const k in node) {
        const v = node[k];
        if (Array.isArray(v)) v.forEach(c => walk(c, visit));
        else if (v && typeof v === 'object') walk(v, visit);
    }
}

describe('module graph', () => {
    const reachable = reachableFrom('src/main.js');

    it('loads every module that registers window.* handlers', () => {
        const orphans = listJs('src').filter(f => registersWindowHandlers(f) && !reachable.has(f));
        expect(orphans).toEqual([]);
    });

    it('resolves every relative import to an existing file', () => {
        const missing = [];
        for (const f of [...listJs('src'), ...listJs('games')]) {
            for (const target of localImports(f)) if (!existsSync(target)) missing.push(`${f} -> ${target}`);
        }
        expect(missing).toEqual([]);
    });

    // src/main.js no longer imports modules just to fix their load order, so module order
    // must not matter: at load a module may only import/export, declare (initialisers may
    // read localStorage or env) and assign window.* handlers. Startup work goes in init*().
    it('runs no load-time statements beyond declarations and window.* handlers', () => {
        const allowed = { 'src/core/db.js': /^db\.version\(/ };
        const found = [];
        for (const f of [...listJs('src'), ...listJs('games')]) {
            const text = readFileSync(f, 'utf8');
            for (const n of parse(f).body) {
                if (/Declaration$/.test(n.type) || isWindowAssign(n)) continue;
                const code = text.slice(n.start, n.end);
                if (f === 'src/main.js' || allowed[f]?.test(code)) continue;
                found.push(`${f}: ${code.slice(0, 60)}`);
            }
        }
        expect(found).toEqual([]);
    });

    // Screens call each other through imports, so lint and this graph see the dependency.
    // Only core/, ui/ and analytics/ may reach up into a screen, and they must use window.*
    // (they can't import features).
    it('has features call other features by import, not through window.*', () => {
        const files = listJs('src');
        const owner = handlerOwners(files);
        const hidden = [];
        for (const f of files.filter(f => !/^src\/(core|ui|analytics)\//.test(f))) {
            walk(parse(f), n => {
                if (n.type === 'MemberExpression' && !n.computed && n.object.name === 'window'
                    && owner[n.property.name] && owner[n.property.name] !== f)
                    hidden.push(`${f}: window.${n.property.name} (import it from ${owner[n.property.name]})`);
            });
        }
        expect(hidden).toEqual([]);
    });
});
