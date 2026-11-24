// ESLint flat config for the whole monorepo.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';
import security from 'eslint-plugin-security';
import react from 'eslint-plugin-react';
import reactHooks from 'eslint-plugin-react-hooks';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import next from '@next/eslint-plugin-next';

const FRONTEND = 'MediVault-main/{pages,components,context,hooks,utils,lib,config,src}/**/*.{js,jsx,ts,tsx}';

// .catch handlers that drop the error, and success toasts inside a catch block.
const SWALLOW = "CallExpression[callee.property.name='catch'] > ArrowFunctionExpression";
const NO_SWALLOW = [
  { selector: `${SWALLOW}[body.type='BlockStatement'][body.body.length=0]`, message: 'Handle or log the error; do not swallow it.' },
  { selector: `${SWALLOW}[body.type='Identifier'][body.name='undefined']`, message: 'Handle or log the error; do not swallow it.' },
  { selector: `${SWALLOW}[body.type='Literal'][body.raw='null']`, message: 'Handle or log the error; do not swallow it.' },
  { selector: "CatchClause CallExpression[callee.object.name='toast'][callee.property.name='success']", message: 'No success UI from an error path.' },
];

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**', '**/.next/**', '**/.next-build/**', '**/test-results/**', '**/coverage/**', 'archive/**', 'docs/**',
      'MediVault-main/public/**', 'services/ai-vaidya/vector_store/**',
      'services/ai-vaidya/rag/knowledge_base/**/*.json', 'services/ai-vaidya/services/**',
      'backend/prisma/migrations/**', '**/*.min.js', '**/next-env.d.ts',
    ],
  },
  js.configs.recommended,
  security.configs.recommended,
  {
    rules: {
      // Brief §2.10: errors are never swallowed.
      'no-empty': ['error', { allowEmptyCatch: false }],
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }],
      // Flags every obj[key]; the typed policy engine replaces this concern.
      'security/detect-object-injection': 'off',
    },
  },
  {
    files: ['backend/**/*.js', 'backend/scripts/**/*.mjs', 'services/ai-vaidya/**/*.js', 'scripts/**/*.{js,mjs}', '*.{js,mjs,cjs}', 'MediVault-main/*.js'],
    languageOptions: { globals: { ...globals.node }, sourceType: 'commonjs' },
  },
  { files: ['**/*.mjs'], languageOptions: { sourceType: 'module' } },
  // Playwright specs run in Node and evaluate code in the page.
  { files: ['e2e/**'], languageOptions: { sourceType: 'module', globals: { ...globals.node, ...globals.browser } } },
  { files: ['**/*.cjs'], languageOptions: { sourceType: 'commonjs', globals: { ...globals.node } } },
  // Load tests: k6 scripts (k6 globals) and the Node provider stub they run against.
  {
    files: ['load/**'],
    languageOptions: {
      sourceType: 'module',
      globals: { ...globals.node, __ENV: 'readonly', __VU: 'readonly', __ITER: 'readonly', open: 'readonly' },
    },
  },
  {
    files: ['backend/tests/**/*.test.js'],
    languageOptions: { sourceType: 'module', globals: { ...globals.node } },
  },
  {
    files: [FRONTEND],
    languageOptions: {
      sourceType: 'module',
      globals: { ...globals.browser, ...globals.node },
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    settings: { react: { version: 'detect' }, next: { rootDir: 'MediVault-main' } },
    plugins: { react, 'react-hooks': reactHooks, 'jsx-a11y': jsxA11y, '@next/next': next },
    rules: {
      ...react.configs.recommended.rules,
      ...react.configs['jsx-runtime'].rules,
      ...reactHooks.configs.recommended.rules,
      ...jsxA11y.flatConfigs.recommended.rules,
      ...next.configs.recommended.rules,
      'react/prop-types': 'off',
      // Text inside card-style labels sits 3–4 elements deep; the default depth (2) cannot see it.
      'jsx-a11y/label-has-associated-control': ['error', { depth: 5 }],
    },
  },
  {
    files: ['**/*.{ts,tsx}'],
    extends: [tseslint.configs.strict],
  },
  // Every rule is an error: legacy violations live in eslint-suppressions.json
  // (a ratchet — new violations fail, `npm run lint:prune` drops fixed ones).
  {
    rules: {
      ...Object.fromEntries(Object.keys(security.configs.recommended.rules).map((r) => [r, 'error'])),
      'security/detect-object-injection': 'off',
    },
  },
  {
    files: [FRONTEND],
    rules: {
      'react-hooks/exhaustive-deps': 'error',
      '@next/next/no-img-element': 'error',
      // Brief §6 Phase 8.9 / Gate 8: confirmations are AlertDialogs, never alert/confirm/prompt.
      'no-alert': 'error',
    },
  },
  // Test code builds paths and loads modules dynamically by design.
  {
    files: ['**/tests/**', '**/*.test.{js,ts}'],
    rules: { 'security/detect-non-literal-fs-filename': 'off', 'security/detect-non-literal-require': 'off' },
  },
  // Repository tooling reads and writes repo files by computed path; it never handles user input.
  {
    files: ['scripts/**', 'backend/scripts/**'],
    rules: {
      'security/detect-non-literal-fs-filename': 'off',
      'security/detect-non-literal-regexp': 'off',
      'security/detect-unsafe-regex': 'off',
    },
  },
  // Brief §2.10 / Gate 5: errors are never swallowed, and a catch never shows success.
  { rules: { 'no-restricted-syntax': ['error', ...NO_SWALLOW] } },
  // HTTP code must never reach the RLS-bypassing system context (brief §6 Phase 2.4).
  {
    files: ['backend/src/{routes,controllers,middlewares,modules}/**'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [{ group: ['**/platform/db/system*'], message: 'System (RLS bypass) context is for worker jobs only.' }] }],
      'no-restricted-syntax': ['error', ...NO_SWALLOW, {
        selector: "CallExpression[callee.name='require'][arguments.0.value=/platform.db.system/]",
        message: 'System (RLS bypass) context is for worker jobs only.',
      }],
    },
  },
);
