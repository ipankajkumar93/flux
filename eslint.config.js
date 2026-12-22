// ESLint flat config (Baseline v1, Phase 1 / U-T4).
// Legacy code is NOT expected to be clean: `npm run lint:changed` enforces that new files are clean
// and changed files gain no new problems (see scripts/lint-changed.mjs). Formatting is Prettier's job.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import svelte from 'eslint-plugin-svelte';
import prettier from 'eslint-config-prettier';
import globals from 'globals';

export default tseslint.config(
  {
    ignores: ['dist/', 'dist-demo/', 'node_modules/', '.tmp-test/', 'coverage/', 'test-results/', 'playwright-report/', 'AUDIT/', 'feed/', 'openwrt/', 'site/']
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  ...svelte.configs.recommended,
  prettier,
  ...svelte.configs.prettier,
  {
    languageOptions: {
      globals: { ...globals.browser, __APP_VERSION__: 'readonly' }
    },
    rules: {
      // Router data (SSIDs, hostnames, DHCP names, logs) is attacker-controlled: no HTML injection, no eval.
      'svelte/no-at-html-tags': 'error',
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
      // `any` is allowed only with a written justification; legacy uses are counted, not blocked.
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }
      ]
    }
  },
  {
    files: ['**/*.svelte', '**/*.svelte.ts'],
    languageOptions: {
      parserOptions: { parser: tseslint.parser, extraFileExtensions: ['.svelte'] }
    }
  },
  {
    // Node-side files: build config, scripts and tests.
    files: [
      'vite.config.ts',
      'svelte.config.js',
      'eslint.config.js',
      'scripts/**',
      'tests/**',
      '.claude/**',
      '.agents/**',
      '.gemini/**'
    ],
    languageOptions: { globals: { ...globals.node } }
  },
  {
    // CommonJS scripts: require() is how they import.
    files: ['**/*.cjs'],
    languageOptions: { sourceType: 'commonjs' },
    rules: { '@typescript-eslint/no-require-imports': 'off' }
  }
);
