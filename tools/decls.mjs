#!/usr/bin/env node
// Mechanical help for splitting main.js. See docs/REFACTOR_PLAN.md.
//
//   node tools/decls.mjs list [file]
//       Every top-level declaration with its line range, grouped under the file's
//       section banners ("// ── NAME ──" or "// 3. NAME").
//
//   node tools/decls.mjs move <from> <to> <name> [<name> ...] [--dry-run]
//       Cut each named top-level declaration out of <from> (with the comment block
//       directly above it) and append it to <to>, in source order. Then:
//         - function / const / let / class declarations get `export` in <to>;
//           `window.name = ...` assignments are moved as they are;
//         - <from> gets `import { ... } from '<to>'` for every moved name it still uses.
//       It does NOT add the imports <to> itself needs -- run `npm run lint` and add
//       what no-undef reports. It never edits anything except <from> and <to>.
//
//   node tools/decls.mjs deps <file> [<name> ...]
//       For each named top-level declaration (default: all), the top-level names of
//       <file> it uses (`needs`) and the declarations that use it (`used by`). Names
//       that <file> imports are not listed: they already live in a module. A group
//       can move out only if everything it `needs` moves with it or is already in a
//       module -- never import from main.js.
//
// Declarations come from a real parse (espree, the parser ESLint uses), so ranges are
// exact whatever the formatting, regex literals or template strings. Recognised
// top-level shapes (optionally `export`ed): function / async function / class /
// const / let / var declarations, and `window.name = ...` assignments. Any other
// top-level statement is load-time code: `list` shows it as `stmt`, and `move` never
// moves it.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative } from 'node:path';
import * as espree from 'espree';
import { analyze } from 'eslint-scope';

const BANNER = /^\/\/ (\d+\. |─{2,}|═)/;

function read(path) {
    const text = readFileSync(path, 'utf8');
    const nl = text.includes('\r\n') ? '\r\n' : '\n';
    return { lines: text.split(nl), nl };
}

function parse(lines) {
    return espree.parse(lines.join('\n'), { ecmaVersion: 'latest', sourceType: 'module', loc: true });
}

// What a top-level node declares: [{ name, kind }], or [] for a plain statement.
function declared(node) {
    const n = node.type === 'ExportNamedDeclaration' && node.declaration ? node.declaration : node;
    if (n.type === 'FunctionDeclaration') return [{ name: n.id.name, kind: 'function' }];
    if (n.type === 'ClassDeclaration') return [{ name: n.id.name, kind: 'class' }];
    if (n.type === 'VariableDeclaration') {
        return n.declarations.filter(d => d.id.type === 'Identifier').map(d => ({ name: d.id.name, kind: n.kind }));
    }
    const e = n.type === 'ExpressionStatement' ? n.expression : null;
    if (e?.type === 'AssignmentExpression' && e.operator === '=' && e.left.type === 'MemberExpression'
        && !e.left.computed && e.left.object.type === 'Identifier' && e.left.object.name === 'window') {
        return [{ name: e.left.property.name, kind: 'window' }];
    }
    return [];
}

// One entry per declared name: { name, kind, start, line, end, group } (0-based lines).
// `start` includes the comment block directly above, stopping at section banners.
// Names declared in one statement (`let a, b;`) share its range; `group` lists them.
function findDecls(lines) {
    const out = [];
    for (const node of parse(lines).body) {
        const names = declared(node);
        if (!names.length) continue;
        const line = node.loc.start.line - 1;
        const end = node.loc.end.line - 1;
        let start = line;
        while (start > 0 && lines[start - 1].startsWith('//') && !BANNER.test(lines[start - 1])) start--;
        const group = names.length > 1 ? names.map(x => x.name) : null;
        for (const d of names) out.push({ ...d, start, line, end, group });
    }
    return out;
}

// Top-level statements that are not declarations or imports, as [lineIndex, firstLine].
function findStatements(lines) {
    return parse(lines).body
        .filter(n => !declared(n).length && n.type !== 'ImportDeclaration')
        .map(n => [n.loc.start.line - 1, lines[n.loc.start.line - 1]]);
}

function list(file) {
    const { lines } = read(file);
    const decls = findDecls(lines);
    const stmts = new Map(findStatements(lines));
    let di = 0;
    for (let i = 0; i < lines.length; i++) {
        if (BANNER.test(lines[i])) console.log(`\n${String(i + 1).padStart(6)}  ${lines[i].replace(/[\s─━═-]{3,}$/, '')}`);
        if (stmts.has(i)) console.log(`${String(i + 1).padStart(6)}        stmt     ${stmts.get(i).slice(0, 70)}`);
        while (di < decls.length && decls[di].line === i) {
            const d = decls[di++];
            console.log(`${String(d.line + 1).padStart(6)}-${String(d.end + 1).padEnd(6)} ${d.kind.padEnd(8)} ${d.name}`);
        }
    }
}

// Dependency graph between the top-level declarations of one file.
// Returns Map(name -> { needs: Set, usedBy: Set }), keyed by declared name.
function graph(lines) {
    const ast = espree.parse(lines.join('\n'), { ecmaVersion: 'latest', sourceType: 'module', range: true, loc: true });
    const mod = analyze(ast, { ecmaVersion: 2022, sourceType: 'module' }).globalScope.childScopes.find(s => s.type === 'module');
    // top-level statements and the names they declare, ordered by position
    const owners = ast.body.map(n => ({ range: n.range, names: declared(n).map(d => d.name) })).filter(o => o.names.length);
    const ownerAt = pos => owners.find(o => o.range[0] <= pos && pos < o.range[1]);
    // window.* handlers are globals, not module variables: map their name to the owner
    const windowOwner = new Map();
    for (const o of owners) for (const n of o.names) windowOwner.set(n, o);
    const g = new Map();
    for (const o of owners) for (const n of o.names) g.set(n, { needs: new Set(), usedBy: new Set() });
    const link = (from, to) => {
        for (const a of from.names) for (const b of to.names) {
            if (a === b) continue;
            g.get(a).needs.add(b);
            g.get(b).usedBy.add(a);
        }
    };
    const scopes = [];
    (function collect(s) { scopes.push(s); s.childScopes.forEach(collect); })(mod);
    for (const s of scopes) {
        for (const ref of s.references) {
            const from = ownerAt(ref.identifier.range[0]);
            if (!from) continue;
            const v = ref.resolved;
            if (v && v.scope === mod) {
                if (v.defs.some(d => d.type === 'ImportBinding')) continue;   // already in a module
                const to = ownerAt(v.defs[0].name.range[0]);
                if (to && to !== from) link(from, to);
            } else if (!v && windowOwner.has(ref.identifier.name)) {
                const to = windowOwner.get(ref.identifier.name);
                if (to !== from) link(from, to);   // bare call to a window.* handler
            }
        }
    }
    return g;
}

function deps(file, names) {
    const g = graph(read(file).lines);
    for (const name of names.length ? names : [...g.keys()]) {
        const e = g.get(name);
        if (!e) { console.log(`${name}: not a top-level declaration in ${file}`); continue; }
        console.log(`${name}\n    needs:   ${[...e.needs].sort().join(' ') || '-'}\n    used by: ${[...e.usedBy].sort().join(' ') || '-'}`);
    }
}

function importPath(from, to) {
    let p = relative(dirname(from), to).split('\\').join('/');
    if (!p.startsWith('.')) p = './' + p;
    return p;
}

function move(from, to, names, dry) {
    const src = read(from);
    const all = findDecls(src.lines);
    const picked = [];
    for (const name of names) {
        const hits = all.filter(d => d.name === name);
        if (hits.length !== 1) throw new Error(`${name}: expected 1 top-level declaration in ${from}, found ${hits.length}`);
        picked.push(hits[0]);
    }
    picked.sort((a, b) => a.start - b.start);

    const kill = new Set();
    const blocks = [];
    for (const d of picked) {
        if (d.group && !d.group.every(n => names.includes(n))) {
            throw new Error(`${d.name} is declared in one statement with ${d.group.join(', ')}; move them together`);
        }
        if (kill.has(d.line)) continue;   // a second name from the same statement
        const body = src.lines.slice(d.start, d.end + 1);
        if (d.kind !== 'window') {
            const k = d.line - d.start;
            if (!body[k].startsWith('export ')) body[k] = 'export ' + body[k];
        }
        blocks.push(body.join(src.nl));
        for (let i = d.start; i <= d.end; i++) kill.add(i);
        // Drop one blank line so removal does not leave a double gap.
        if (src.lines[d.end + 1]?.trim() === '' && (d.start === 0 || src.lines[d.start - 1].trim() === '')) kill.add(d.end + 1);
        console.log(`${d.kind.padEnd(8)} ${d.name.padEnd(34)} lines ${d.start + 1}-${d.end + 1}`);
    }

    let rest = src.lines.filter((_, i) => !kill.has(i));

    // Names the source still uses after the cut need importing (window handlers excepted:
    // they stay reachable as globals, and index.html calls them that way).
    const restText = rest.join('\n');
    const needed = picked
        .filter(d => d.kind !== 'window')
        .map(d => d.name)
        .filter(n => new RegExp(`(?<![\\w$.])${n.replace(/\$/g, '\\$')}(?![\\w$])`).test(restText));
    const lets = picked.filter(d => d.kind === 'let' && needed.includes(d.name));
    if (needed.length) {
        const spec = importPath(from, to);
        const existing = rest.findIndex(l => l.startsWith('import ') && l.includes(`'${spec}'`));
        if (existing >= 0) {
            const m = /\{([^}]*)\}/.exec(rest[existing]);
            const merged = [...new Set([...(m ? m[1].split(',').map(s => s.trim()).filter(Boolean) : []), ...needed])];
            rest[existing] = `import { ${merged.join(', ')} } from '${spec}';`;
        } else {
            let at = 0;
            rest.forEach((l, i) => { if (l.startsWith('import ')) at = i + 1; });
            rest.splice(at, 0, `import { ${needed.join(', ')} } from '${spec}';`);
        }
        console.log(`import into ${from}: { ${needed.join(', ')} } from '${spec}'`);
    }
    for (const [i, l] of findStatements(rest)) {
        const uses = picked.filter(d => new RegExp(`(?<![\\w$.])${d.name.replace(/\$/g, '\\$')}(?![\\w$])`).test(l));
        if (uses.length) {
            console.warn(`WARNING: top-level statement left in ${from} uses ${uses.map(d => d.name).join(', ')}`
                + ` (line ${i + 1}): ${l.trim().slice(0, 60)}. Load-time code does not move; decide where it belongs.`);
        }
    }
    for (const d of lets) {
        console.warn(`WARNING: ${d.name} is a \`let\` still used in ${from}. An imported binding is read-only;`
            + ` if ${from} assigns it, move it into src/core/state.js instead (see the plan).`);
    }

    if (dry) { console.log('(dry run: nothing written)'); return; }
    const tgtText = existsSync(to) ? readFileSync(to, 'utf8').replace(/\s*$/, '') + src.nl + src.nl : '';
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, tgtText + blocks.join(src.nl + src.nl) + src.nl);
    writeFileSync(from, rest.join(src.nl));
    console.log(`moved ${picked.length} declaration(s) to ${to}. Next: npm run lint`);
}

const [cmd, ...args] = process.argv.slice(2);
const dry = args.includes('--dry-run');
const pos = args.filter(a => a !== '--dry-run');
try {
    if (cmd === 'list') list(pos[0] || 'main.js');
    else if (cmd === 'move' && pos.length >= 3) move(pos[0], pos[1], pos.slice(2), dry);
    else if (cmd === 'deps' && pos.length >= 1) deps(pos[0], pos.slice(1));
    else {
        console.error('usage: node tools/decls.mjs list [file]\n'
            + '       node tools/decls.mjs move <from> <to> <name>... [--dry-run]\n'
            + '       node tools/decls.mjs deps <file> [<name>...]');
        process.exit(2);
    }
} catch (e) {
    console.error(`error: ${e.message}`);
    process.exit(1);
}
