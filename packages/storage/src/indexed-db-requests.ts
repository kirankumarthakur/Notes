/**
 * Promise wrappers over IndexedDB's event-based API, shared by the file-system and journal
 * adapters. Rejections carry the platform's `DOMException`, which the adapters map to
 * `NotebookStorageError`.
 */

/** Resolves with a request's result, or rejects with its error. */
export function awaitRequest<Result>(request: IDBRequest<Result>): Promise<Result> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

/**
 * Resolves when a transaction has committed. A quota failure surfaces here rather than on the
 * request that caused it, so a write is durable only once this resolves.
 */
export function awaitTransaction(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () =>
      reject(transaction.error ?? new Error('IndexedDB transaction aborted'));
    transaction.onerror = () =>
      reject(transaction.error ?? new Error('IndexedDB transaction failed'));
  });
}

/** The global `indexedDB`, where there is one. */
export function defaultIndexedDb(): IDBFactory {
  const factory = (globalThis as { indexedDB?: IDBFactory }).indexedDB;
  if (factory === undefined) {
    throw new TypeError('IndexedDB is not available here; pass an IDBFactory explicitly');
  }
  return factory;
}

/**
 * Opens a database at `version`, calling `upgrade` to create its object stores when it is new.
 * The connection closes itself if another tab needs to upgrade or delete the database.
 */
export function openIndexedDb(
  factory: IDBFactory,
  databaseName: string,
  version: number,
  upgrade: (database: IDBDatabase) => void,
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open(databaseName, version);
    request.onupgradeneeded = () => upgrade(request.result);
    request.onblocked = () =>
      reject(new Error(`IndexedDB database ${databaseName} is blocked by another connection`));
    request.onerror = () => reject(request.error ?? new Error('IndexedDB open failed'));
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => database.close();
      resolve(database);
    };
  });
}

/** Deletes a whole database: how the app removes a notebook, or its journal, from a browser. */
export function deleteIndexedDb(databaseName: string, factory?: IDBFactory): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = (factory ?? defaultIndexedDb()).deleteDatabase(databaseName);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error ?? new Error('IndexedDB delete failed'));
    // Other tabs holding the database close on `versionchange`; the delete then proceeds.
    request.onblocked = () => undefined;
  });
}
