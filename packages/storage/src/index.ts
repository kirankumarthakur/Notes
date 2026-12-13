/*
 * @inkleaf/storage — notebooks as bytes on disk.
 *
 * This entry point is safe for browser bundles. The Node file-system adapter is exported from
 * `@inkleaf/storage/node`; contract suites and test doubles from `@inkleaf/storage/testing`.
 */
export * from './file-system/notebook-file-system';
export * from './file-system/memory-file-system';
export * from './file-system/indexed-db-file-system';
export * from './file-system/directory-file-system';
export { storageFailureReason, toNotebookStorageError } from './file-system/storage-error-mapping';
export { deleteIndexedDb } from './indexed-db-requests';
export * from './journal/replica-journal';
export * from './journal/memory-replica-journal';
export * from './journal/indexed-db-replica-journal';
export * from './layout';
export * from './log/crc32c';
export * from './log/segment-codec';
export * from './log/supersession';
export * from './log/segment-cursor';
export * from './log/supersession-scanner';
export * from './log/segment-directory-reader';
export * from './log/document-log';
export * from './log/bind-document-to-log';
export * from './notebook-manifest';
export * from './asset-store';
export * from './page-purge';
export * from './notebook-archive';
