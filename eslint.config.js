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
    // Layering: lower layers must never import upper ones, and Yjs is confined to core and the
    // editor. See docs/architecture/01-high-level-design.md §5.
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
            '@inkleaf/editor',
            '@inkleaf/web',
            '@inkleaf/core/yjs-binding',
            'react',
            'react-dom',
            'yjs',
            'y-*',
            'lib0',
            'lib0/*',
          ],
        },
      ],
    },
  },
  {
    files: ['packages/sync/**/*.ts', 'apps/sync-server/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            '@inkleaf/ink',
            '@inkleaf/markdown',
            '@inkleaf/editor',
            '@inkleaf/web',
            '@inkleaf/core/yjs-binding',
            'react',
            'react-dom',
            'yjs',
            'y-*',
            'lib0',
            'lib0/*',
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
            '@inkleaf/editor',
            '@inkleaf/web',
            '@inkleaf/core/yjs-binding',
            'react',
            'react-dom',
            'yjs',
            'y-*',
            'lib0',
            'lib0/*',
          ],
        },
      ],
    },
  },
  {
    files: ['packages/markdown/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: ['@inkleaf/*', 'react', 'react-dom', 'yjs', 'y-*', 'lib0', 'lib0/*'] },
      ],
    },
  },
  {
    files: ['packages/editor/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            '@inkleaf/storage',
            '@inkleaf/sync',
            '@inkleaf/ink',
            '@inkleaf/web',
            'react',
            'react-dom',
          ],
        },
      ],
    },
  },
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: ['@inkleaf/core/yjs-binding', 'yjs', 'y-*', 'lib0', 'lib0/*'] },
      ],
    },
  },
);
