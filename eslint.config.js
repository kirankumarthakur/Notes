import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '.tsbuild/**',
      '**/node_modules/**',
      'coverage/**',
      '**/playwright-report/**',
      '**/test-results/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      eqeqeq: ['error', 'always'],
      'no-console': ['warn', { allow: ['warn', 'error'] }],
    },
  },
  {
    // TypeScript already reports undefined names, and knows each workspace's globals.
    files: ['**/*.{ts,tsx}'],
    rules: { 'no-undef': 'off' },
  },
  {
    files: ['scripts/**/*.mjs', '*.config.js'],
    languageOptions: {
      globals: { console: 'readonly', process: 'readonly', fetch: 'readonly', URL: 'readonly' },
    },
    rules: { 'no-console': 'off' },
  },
  {
    // Layering: lower layers must never import upper ones. See docs/architecture/01-high-level-design.md.
    files: ['packages/core/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', { patterns: ['@inkleaf/*', 'react', 'react-dom'] }],
    },
  },
  {
    files: ['packages/storage/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            '@inkleaf/sync',
            '@inkleaf/ink',
            '@inkleaf/markdown',
            '@inkleaf/web',
            'react',
            'react-dom',
            'yjs',
          ],
        },
      ],
    },
  },
  {
    files: ['packages/sync/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            '@inkleaf/ink',
            '@inkleaf/markdown',
            '@inkleaf/web',
            'react',
            'react-dom',
            'yjs',
          ],
        },
      ],
    },
  },
  {
    files: ['packages/ink/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            '@inkleaf/storage',
            '@inkleaf/sync',
            '@inkleaf/markdown',
            '@inkleaf/web',
            'react',
            'react-dom',
            'yjs',
          ],
        },
      ],
    },
  },
  {
    files: ['packages/markdown/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', { patterns: ['@inkleaf/*', 'react', 'react-dom', 'yjs'] }],
    },
  },
);
