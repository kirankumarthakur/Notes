import { LruCache } from '../lru-cache';
import type {
  TypstCompileOptions,
  TypstCompiler,
  TypstFragment,
  TypstResult,
} from './typst-compiler';

export interface TypstCacheOptions {
  /** How many compiled fragments to keep; the least recently used go first. Default 512. */
  readonly maxEntries?: number;
}

const DEFAULT_MAX_ENTRIES = 512;

/**
 * A {@link TypstCompiler} that remembers what another one produced.
 *
 * Each fragment is cached on its own, keyed on everything that affects its output (the fragment
 * and every compile option), so re-rendering a text block after one formula changed compiles only
 * that formula. Fragments of one call that are not cached go to the wrapped compiler as a single
 * batch; a fragment that is already being compiled — by this call or an earlier one still in
 * flight — is not requested again. Failures are cached like renderings, since they are just as
 * determined by the input. A rejection (the compiler could not load) is not cached.
 */
export class TypstCache implements TypstCompiler {
  private readonly results: LruCache<string, TypstResult>;
  private readonly inFlight = new Map<string, Promise<TypstResult>>();

  constructor(
    private readonly compiler: TypstCompiler,
    options: TypstCacheOptions = {},
  ) {
    this.results = new LruCache(options.maxEntries ?? DEFAULT_MAX_ENTRIES);
  }

  /**
   * The cached result for a fragment, without compiling: for showing a formula — or a
   * placeholder of its size — synchronously while {@link compile} runs.
   */
  peek(fragment: TypstFragment, options: TypstCompileOptions): TypstResult | undefined {
    return this.results.get(cacheKey(fragment, options));
  }

  compile(
    fragments: readonly TypstFragment[],
    options: TypstCompileOptions,
  ): Promise<TypstResult[]> {
    const keys: string[] = [];
    const missingFragments: TypstFragment[] = [];
    const batchIndexByKey = new Map<string, number>();
    for (const fragment of fragments) {
      const key = cacheKey(fragment, options);
      keys.push(key);
      if (this.results.has(key) || this.inFlight.has(key) || batchIndexByKey.has(key)) continue;
      batchIndexByKey.set(key, missingFragments.length);
      missingFragments.push(fragment);
    }

    if (missingFragments.length > 0) {
      const batch = this.compileBatch(missingFragments, options);
      for (const [key, batchIndex] of batchIndexByKey) {
        this.track(
          key,
          batch.then((results) => resultAt(results, batchIndex)),
        );
      }
    }

    return Promise.all(
      keys.map((key) => {
        // No await separates the classification above from this read, so one of the two holds
        // the key; the rejection only guards against that invariant being broken.
        const known = this.results.get(key) ?? this.inFlight.get(key);
        return known ?? Promise.reject(new Error('Typst cache lost track of a fragment'));
      }),
    );
  }

  /** Forgets every cached result. Compilations in flight finish but are not remembered. */
  clear(): void {
    this.results.clear();
    this.inFlight.clear();
  }

  private async compileBatch(
    fragments: readonly TypstFragment[],
    options: TypstCompileOptions,
  ): Promise<readonly TypstResult[]> {
    const results = await this.compiler.compile(fragments, options);
    if (results.length !== fragments.length) {
      throw new Error(
        `Typst compiler returned ${results.length} results for ${fragments.length} fragments`,
      );
    }
    return results;
  }

  /** Holds a fragment as in flight until it resolves into the cache, or fails and is dropped. */
  private track(key: string, result: Promise<TypstResult>): void {
    this.inFlight.set(key, result);
    // After clear(), or once a newer request has replaced this one, the outcome is stale.
    const isCurrent = (): boolean => this.inFlight.get(key) === result;
    result.then(
      (value) => {
        if (!isCurrent()) return;
        this.inFlight.delete(key);
        this.results.set(key, value);
      },
      () => {
        if (isCurrent()) this.inFlight.delete(key);
      },
    );
  }
}

function resultAt(results: readonly TypstResult[], index: number): TypstResult {
  const result = results[index];
  if (result === undefined) throw new Error(`Typst compiler returned no result ${index}`);
  return result;
}

function cacheKey(fragment: TypstFragment, options: TypstCompileOptions): string {
  return JSON.stringify([
    fragment.source,
    fragment.display,
    fragment.isMath,
    options.textColor,
    options.fontSizePx,
    options.preamble,
    options.blockWidthPx ?? null,
  ]);
}
