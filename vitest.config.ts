import { defineConfig } from 'vitest/config';
import vue from '@vitejs/plugin-vue';

export default defineConfig({ plugins: [vue()], test: {
  // Keep the digest-pinned seed stylesheet intact when Vite loads it as raw text.
  css: { include: [/\/seed\/chat\/factory\/ui\.css(?:\?raw)?$/] },
  include: ['apps/**/*.test.{ts,mjs}', 'packages/**/*.test.{ts,mjs}', 'scripts/**/*.test.{ts,mjs}', 'examples/**/*.test.{ts,mjs}', 'tests/**/*.test.{ts,mjs}']
} });
