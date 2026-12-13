/*
 * @inkleaf/storage/testing — the adapter contract suites and the test doubles this package's own
 * tests use, for packages that implement or build on its ports. Imports `vitest`; never import
 * it from application code.
 */
export * from '../file-system/file-system-contract';
export * from '../journal/replica-journal-contract';
export * from './counting-file-system';
export * from './grow-only-set-document';
export * from './intercept-calls';
export * from './log-test-support';
export * from './manual-timers';
export * from './memory-directory-handle';
export * from './seeded-random';
