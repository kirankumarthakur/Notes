import { createSeededRandom } from '@inkleaf/storage/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SimulationSummary } from './simulation/notebook-simulation';
import { runSimulation } from './simulation/notebook-simulation';

/*
 * The property the storage format exists for (high-level design §8, low-level design §8):
 * whatever order replicas sync in and whatever goes wrong on the way, they end up with equal
 * documents and no acknowledged edit is lost. `runSimulation` documents the faults and the
 * checks; a failure names the seed, and `INKLEAF_SIMULATION_SEED=<n>` replays just that one.
 * `INKLEAF_SIMULATION_SEED=<first>-<last>` runs a range, for exploring beyond the fixed set,
 * and `INKLEAF_SIMULATION_STEPS=<n>` makes each of those histories longer or shorter.
 */

const FIXED_SEEDS = Array.from({ length: 32 }, (_, index) => index + 1);

const replaySeed = process.env['INKLEAF_SIMULATION_SEED'];
const seeds = replaySeed === undefined ? FIXED_SEEDS : parseSeeds(replaySeed);

const replaySteps = process.env['INKLEAF_SIMULATION_STEPS'];
const replayOptions = replaySteps === undefined ? {} : { stepCount: Number(replaySteps) };

function parseSeeds(text: string): number[] {
  const [first = Number.NaN, last = first] = text.split('-').map(Number);
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || last < first) {
    throw new RangeError(`INKLEAF_SIMULATION_SEED must be <n> or <first>-<last>, not "${text}"`);
  }
  return Array.from({ length: last - first + 1 }, (_, index) => first + index);
}

/**
 * Ids, nonces and CRDT client ids come from the platform's random source. Seeding it makes a
 * run depend on nothing but its seed, so that a failure can be replayed exactly.
 *
 * The switch is installed before any module loads, because some libraries keep hold of the
 * function they find at load time; replacing it later would pass them by.
 */
const platformRandomness = vi.hoisted(() => {
  const state: { source: { next(): number; bytes(length: number): Uint8Array } | null } = {
    source: null,
  };
  const platformCrypto = globalThis.crypto;
  const fillRandomly = platformCrypto.getRandomValues.bind(platformCrypto);
  const pickRandomly = Math.random;
  const fillFromSource = (view: ArrayBufferView): ArrayBufferView => {
    if (state.source === null) {
      return fillRandomly(view);
    }
    const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
    bytes.set(state.source.bytes(bytes.length));
    return view;
  };
  platformCrypto.getRandomValues = fillFromSource as typeof platformCrypto.getRandomValues;
  Math.random = () => (state.source === null ? pickRandomly() : state.source.next());
  return state;
});

function seedPlatformRandomness(seed: number): void {
  platformRandomness.source = createSeededRandom(seed ^ 0x5eed);
}

describe('multi-replica simulation', () => {
  const summaries: SimulationSummary[] = [];

  afterEach(() => {
    platformRandomness.source = null;
  });

  it.each(seeds)('converges without losing an acknowledged edit — seed %i', async (seed) => {
    seedPlatformRandomness(seed);
    summaries.push(await runSimulation({ seed, ...replayOptions }));
  });

  it.runIf(replaySeed === undefined)('exercised every kind of fault across the seeds', () => {
    const total = (key: keyof SimulationSummary): number =>
      summaries.reduce((sum, summary) => sum + summary[key], 0);
    expect(summaries).toHaveLength(FIXED_SEEDS.length);
    for (const key of [
      'acknowledgedOperations',
      'maybeLostOperations',
      'completedSyncs',
      'failedSyncs',
      'droppedRequests',
      'droppedResponses',
      'duplicatedRequests',
      'cutTransfers',
      'compactions',
      'crashes',
      'crashesDuringCompaction',
      'rollbacks',
      'resurrections',
      'permanentPageDeletions',
      'editsOfDeletedPages',
      'prunedSegments',
      'finalPageCount',
    ] as const) {
      expect(total(key), key).toBeGreaterThan(0);
    }
  });

  // Histories chosen because they end in the one outcome the simulation tolerates and must
  // still check: updates that had reached another store when a rollback destroyed the only
  // copy of what they build on. They can never be applied; everything else must still agree.
  it.runIf(replaySeed === undefined).each([323, 2008])(
    'leaves updates stranded by a rollback consistent everywhere — seed %i',
    async (seed) => {
      seedPlatformRandomness(seed);
      const summary = await runSimulation({ seed });
      expect(summary.strandedDocuments).toBeGreaterThan(0);
    },
  );

  it('is reproducible: the same seed gives the same history', async () => {
    seedPlatformRandomness(99);
    const first = await runSimulation({ seed: 99, stepCount: 60 });
    seedPlatformRandomness(99);
    const second = await runSimulation({ seed: 99, stepCount: 60 });
    expect(second).toEqual(first);
  });
});
