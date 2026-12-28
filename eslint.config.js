import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import eslintConfigPrettier from 'eslint-config-prettier';

export default tseslint.config(
  {
    ignores: ['dist/**', 'appwalk-output/**', 'appwalk-live/**', 'test-results/**'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  eslintConfigPrettier,
  {
    rules: {
      // Codebase convention: a leading underscore marks a binding as deliberately unused
      // (e.g. destructuring a value out just to exclude it from the rest).
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', destructuredArrayIgnorePattern: '^_' },
      ],
    },
  },
  {
    // Plain Node scripts, outside the TypeScript project.
    files: ['scripts/**/*.mjs', 'skill/**/*.mjs'],
    languageOptions: {
      globals: {
        process: 'readonly',
        console: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        Buffer: 'readonly',
        fetch: 'readonly',
      },
    },
  },
  {
    // The code is asynchronous throughout (route handlers, listeners, timers), and a promise nobody awaits fails
    // silently or after the run has moved on. Only these two rules need type information, and only the program is held
    // to them: a test file starts its tests with calls that return a promise nothing is meant to await.
    files: ['src/**/*.ts'],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
    },
  },
  {
    // The command line and the connector are two ways into the same program: each may use everything else, and
    // nothing else may use them, so what one of them needs from the other belongs in the shared part.
    files: ['src/**/*.ts'],
    ignores: ['src/cli/**', 'src/connector/**'],
    rules: { 'no-restricted-imports': ['error', { patterns: ['**/cli/*', '**/connector/*'] }] },
  },
  {
    files: ['src/connector/**/*.ts'],
    rules: { 'no-restricted-imports': ['error', { patterns: ['**/cli/*'] }] },
  },
  {
    files: ['src/cli/**/*.ts'],
    rules: { 'no-restricted-imports': ['error', { patterns: ['**/connector/*'] }] },
  },
  {
    // The destructive-action guard is a context-level route, which Playwright runs after every page-level
    // route. A page route that sends a request itself (`continue()`/`fetch()`) therefore bypasses it. Pass
    // requests on with `route.fallback()`; the guard (src/safety/guard.ts) is the one place that may send.
    files: ['src/**/*.ts'],
    ignores: ['src/safety/guard.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector:
            "CallExpression[callee.type='MemberExpression'][callee.object.name='route'][callee.property.name=/^(continue|fetch)$/]",
          message:
            'route.continue()/route.fetch() send the request without the destructive-action guard. Use route.fallback(), or evaluate the safety policy first and document the exception.',
        },
      ],
    },
  },
);
