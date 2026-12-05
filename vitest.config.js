import { defineConfig } from 'vitest/config';

// Run tests with `npm test`, not bare `npx vitest`: see tools/vitest.mjs for why.
// Kept separate from vite.config.js so tests don't load the app's build plugins or .env.
export default defineConfig({
    test: {
        include: ['tests/**/*.test.js'],
        environment: 'node',
    },
});
