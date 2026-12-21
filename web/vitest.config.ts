import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      include: ['{src,server}/**/*.{ts,tsx}'],
      reporter: ['text', ['lcovonly', { projectRoot: import.meta.dirname + '/..' }]],
    },
    projects: [
      { test: { name: 'unit', include: ['tests/unit/**/*.test.ts'], environment: 'node' } },
      { test: { name: 'server', include: ['tests/server/**/*.test.ts'], environment: 'node', testTimeout: 15_000,
        // The real Tywin API reads notification configuration; never inherit a developer's webhook.
        env: { TYWIN_DISCORD_WEBHOOK_URL: '', TYWIN_DISCORD_INCLUDE_REPOSITORIES: '' } } },
      {
        plugins: [react()],
        test: { name: 'ui', include: ['tests/ui/**/*.test.tsx'], environment: 'jsdom', setupFiles: ['tests/ui/setup.ts'], testTimeout: 15_000 },
      },
    ],
  },
});
