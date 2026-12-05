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
// Declarations are found by these shapes at column 0 (optionally after `export `):
//   function name / async function name / class name / const name / let name /
//   window.name =
// A multi-line declaration ends at the next line that starts at column 0 with `}`, `]`
// or `)`. main.js is formatted consistently enough for that; the tool checks that the
// cut text's brackets balance and refuses to write if they don't.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative } from 'node:path';

const BANNER = /^\/\/ (\d+\. |─{2,}|═)/;
// A top-level statement that is not a declaration: `db.version(1)...`, `bootApp();`,
// `document.addEventListener(...)`. These run at load time and are NOT moved by `move`.
const STMT = /^(?!import\b|export\b|\/\/|\/\*|\*|[}\])])[A-Za-z_$(]/;
const DECL = /^(export\s+)?(?:(async\s+)?function\*?\s+([A-Za-z_$][\w$]*)|class\s+([A-Za-z_$][\w$]*)|(const|let|var)\s+([A-Za-z_$][\w$]*)|window\.([A-Za-z_$][\w$]*)\s*=(?!=))/;

function read(path) {
    const text = readFileSync(path, 'utf8');
    const nl = text.includes('\r\n') ? '\r\n' : '\n';
    return { lines: text.split(nl), nl };
}

function declName(line) {
    const m = DECL.exec(line);
    if (!m) return null;
    if (m[3]) return { name: m[3], kind: 'function' };
    if (m[4]) return { name: m[4], kind: 'class' };
    if (m[6]) return { name: m[6], kind: m[5] };
    return { name: m[7], kind: 'window' };
}

// Rough bracket balance, ignoring line comments and simple string literals.
// Template literals are kept (their ${} braces balance by construction).
function balance(text) {
    const stripped = text
        .replace(/\/\/[^\n]*/g, '')
        .replace(/'(?:\\.|[^'\\\n])*'/g, "''")
        .replace(/"(?:\\.|[^"\\\n])*"/g, '""');
    let d = 0;
    for (const ch of stripped) {
        if ('{[('.includes(ch)) d++;
        else if ('}])'.includes(ch)) d--;
    }
    return d;
}

function findDecls(lines) {
    const out = [];
    for (let i = 0; i < lines.length; i++) {
        const d = declName(lines[i]);
        if (!d) continue;
        let end = i;
        if (balance(lines[i]) !== 0) {
            end = lines.findIndex((l, j) => j > i && /^[}\])]/.test(l));
            if (end < 0) throw new Error(`no closing line for ${d.name} (line ${i + 1})`);
        }
        let start = i;
        while (start > 0 && lines[start - 1].startsWith('//') && !BANNER.test(lines[start - 1])) start--;
        out.push({ ...d, start, line: i, end });
        i = end;
    }
    return out;
}

// Top-level lines that are statements rather than declarations, as [index, text].
function findStatements(lines, decls) {
    const inside = new Set();
    for (const d of decls) for (let i = d.start; i <= d.end; i++) inside.add(i);
    return lines.map((l, i) => [i, l]).filter(([i, l]) => !inside.has(i) && STMT.test(l) && !DECL.test(l));
}

function list(file) {
    const { lines } = read(file);
    const decls = findDecls(lines);
    const stmts = new Map(findStatements(lines, decls));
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
        const body = src.lines.slice(d.start, d.end + 1);
        if (balance(body.join('\n')) !== 0) throw new Error(`${d.name}: brackets do not balance in lines ${d.start + 1}-${d.end + 1}; move it by hand`);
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
    const leftDecls = findDecls(rest);
    for (const [i, l] of findStatements(rest, leftDecls)) {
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
    else {
        console.error('usage: node tools/decls.mjs list [file]\n'
            + '       node tools/decls.mjs move <from> <to> <name>... [--dry-run]');
        process.exit(2);
    }
} catch (e) {
    console.error(`error: ${e.message}`);
    process.exit(1);
}
