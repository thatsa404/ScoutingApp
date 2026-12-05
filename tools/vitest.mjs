// Runs Vitest from a working directory whose Windows drive letter is upper case.
//
// VS Code's terminal often starts in `c:\...`. Vitest then loads its runner under two
// spellings of the same path, and every test file fails at its first `describe` with
// "Cannot read properties of undefined (reading 'config')". Setting `root` in the
// config does not help -- the process cwd itself has to agree. Elsewhere this is a
// pass-through.
//
// Usage: node tools/vitest.mjs [vitest args...]   (npm test runs `run`)

import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cwd = process.cwd().replace(/^[a-z]:/, d => d.toUpperCase());
const bin = fileURLToPath(new URL('../node_modules/vitest/vitest.mjs', import.meta.url))
    .replace(/^[a-z]:/, d => d.toUpperCase());

const r = spawnSync(process.execPath, [bin, ...process.argv.slice(2)], { cwd, stdio: 'inherit' });
process.exit(r.status ?? 1);
