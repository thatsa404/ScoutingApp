// Structural checks on the module graph that the build and lint can't see.
//
// A module that registers window.* handlers (onclick targets, cross-screen calls) only
// does so if something imports it. If nothing does, the bundle never loads it and the
// handlers silently don't exist -- found in phase 4 when the route inspector moved out
// and its button stopped working. So: every such module must be reachable from main.js.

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
    return espree.parse(readFileSync(file, 'utf8'), { ecmaVersion: 'latest', sourceType: 'module' });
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

const registersWindowHandlers = file => parse(file).body.some(n =>
    n.type === 'ExpressionStatement' && n.expression.type === 'AssignmentExpression'
    && n.expression.left.type === 'MemberExpression' && n.expression.left.object.name === 'window');

describe('module graph', () => {
    const reachable = reachableFrom('main.js');

    it('loads every module that registers window.* handlers', () => {
        const orphans = listJs('src').filter(f => registersWindowHandlers(f) && !reachable.has(f));
        expect(orphans).toEqual([]);
    });

    it('resolves every relative import to an existing file', () => {
        const missing = [];
        for (const f of ['main.js', ...listJs('src'), ...listJs('games')]) {
            for (const target of localImports(f)) if (!existsSync(target)) missing.push(`${f} -> ${target}`);
        }
        expect(missing).toEqual([]);
    });
});
