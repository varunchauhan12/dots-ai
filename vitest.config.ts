import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // Tests must never reach a real webhook, whatever the developer's shell exports.
    env: { TYWIN_DISCORD_WEBHOOK_URL: '', TYWIN_DISCORD_INCLUDE_REPOSITORIES: '' },
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts', 'sample/**/*.ts'],
      exclude: ['sample/**/*.contract.ts'],
      reporter: ['text', 'lcovonly'],
    },
  },
});
