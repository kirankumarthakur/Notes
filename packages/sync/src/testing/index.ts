/*
 * @inkleaf/sync/testing — the RemoteStore contract suite and the fault-injecting store, for
 * packages that implement the port or build on the engine. Imports `vitest`; never import it
 * from application code.
 */
export * from './remote-store-contract';
export * from './faulty-remote-store';
