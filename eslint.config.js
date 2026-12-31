import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import eslintConfigPrettier from 'eslint-config-prettier';

export default tseslint.config(
  {
    ignores: ['dist/**', 'dist-plugin/**', 'appwalk-output/**', 'appwalk-live/**', 'test-results/**'],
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
    files: ['scripts/**/*.mjs'],
    languageOptions: {
      globals: { process: 'readonly', console: 'readonly', setTimeout: 'readonly', clearTimeout: 'readonly' },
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
  {
    // The command line is one way to start an execution, a chat is another. What both use must know neither, or it
    // starts to depend on something only one of them has.
    files: ['src/**/*.ts'],
    ignores: ['src/cli/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: [{ group: ['**/cli/*'], message: 'Only the command line itself may use src/cli.' }] },
      ],
    },
  },
  {
    files: ['src/execution/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [{ group: ['**/cli/*', '**/chat/*'], message: 'An execution must not depend on what started it.' }],
        },
      ],
    },
  },
);
