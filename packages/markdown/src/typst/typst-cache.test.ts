import { describe, expect, it } from 'vitest';
import { FakeTypstCompiler } from './fake-typst-compiler';
import { TypstCache } from './typst-cache';
import type { TypstCompileOptions, TypstFragment } from './typst-compiler';
import { TypstUnavailableError } from './typst-compiler';

const OPTIONS: TypstCompileOptions = { textColor: '#1c1b19', fontSizePx: 16, preamble: '' };

function math(source: string, display: TypstFragment['display'] = 'inline'): TypstFragment {
  return { source, display, isMath: true };
}

function compiledSources(compiler: FakeTypstCompiler): string[][] {
  return compiler.calls.map((call) => call.fragments.map((fragment) => fragment.source));
}

describe('TypstCache', () => {
  it('returns one result per fragment, in order', async () => {
    const compiler = new FakeTypstCompiler();
    const cache = new TypstCache(compiler);
    const fragments = [math('a'), math('bb'), math('ccc')];
    const results = await cache.compile(fragments, OPTIONS);
    expect(results).toEqual(await new FakeTypstCompiler().compile(fragments, OPTIONS));
  });

  it('compiles a fragment once and serves it from the cache afterwards', async () => {
    const compiler = new FakeTypstCompiler();
    const cache = new TypstCache(compiler);
    const first = await cache.compile([math('a'), math('b')], OPTIONS);
    const second = await cache.compile([math('b'), math('c'), math('a')], OPTIONS);
    expect(compiledSources(compiler)).toEqual([['a', 'b'], ['c']]);
    expect(second[0]).toBe(first[1]);
    expect(second[2]).toBe(first[0]);
  });

  it('sends the uncached fragments of one call as a single batch', async () => {
    const compiler = new FakeTypstCompiler();
    const cache = new TypstCache(compiler);
    await cache.compile([math('a'), math('b'), math('c')], OPTIONS);
    expect(compiler.calls).toHaveLength(1);
  });

  it('does not call the compiler when everything is cached, or nothing was asked', async () => {
    const compiler = new FakeTypstCompiler();
    const cache = new TypstCache(compiler);
    expect(await cache.compile([], OPTIONS)).toEqual([]);
    await cache.compile([math('a')], OPTIONS);
    await cache.compile([math('a')], OPTIONS);
    expect(compiler.calls).toHaveLength(1);
  });

  it('compiles a fragment repeated within one call once', async () => {
    const compiler = new FakeTypstCompiler();
    const cache = new TypstCache(compiler);
    const results = await cache.compile([math('a'), math('b'), math('a')], OPTIONS);
    expect(compiledSources(compiler)).toEqual([['a', 'b']]);
    expect(results[2]).toBe(results[0]);
  });

  it('de-duplicates identical requests that are in flight at the same time', async () => {
    const compiler = new FakeTypstCompiler();
    const cache = new TypstCache(compiler);
    const [first, second, third] = await Promise.all([
      cache.compile([math('a'), math('b')], OPTIONS),
      cache.compile([math('a'), math('b')], OPTIONS),
      cache.compile([math('b'), math('c')], OPTIONS),
    ]);
    expect(compiledSources(compiler)).toEqual([['a', 'b'], ['c']]);
    expect(second).toEqual(first);
    expect(third[0]).toBe(first[1]);
  });

  it('keys on every input', async () => {
    const compiler = new FakeTypstCompiler();
    const cache = new TypstCache(compiler);
    const variants: Array<[TypstFragment, TypstCompileOptions]> = [
      [math('a'), OPTIONS],
      [math('a', 'block'), OPTIONS],
      [{ source: 'a', display: 'inline', isMath: false }, OPTIONS],
      [math('a'), { ...OPTIONS, textColor: '#ffffff' }],
      [math('a'), { ...OPTIONS, fontSizePx: 18 }],
      [math('a'), { ...OPTIONS, preamble: '#let a = 1' }],
      [math('a'), { ...OPTIONS, blockWidthPx: 480 }],
    ];
    for (const [fragment, options] of variants) await cache.compile([fragment], options);
    expect(compiler.calls).toHaveLength(variants.length);
    for (const [fragment, options] of variants) await cache.compile([fragment], options);
    expect(compiler.calls).toHaveLength(variants.length);
  });

  it('does not confuse inputs whose concatenation is equal', async () => {
    const compiler = new FakeTypstCompiler();
    const cache = new TypstCache(compiler);
    await cache.compile([math('ab')], { ...OPTIONS, preamble: 'c' });
    await cache.compile([math('a')], { ...OPTIONS, preamble: 'bc' });
    expect(compiler.calls).toHaveLength(2);
  });

  it('caches failures too', async () => {
    const compiler = new FakeTypstCompiler({
      diagnose: (fragment) => (fragment.source === 'bad' ? ['unknown variable: bad'] : null),
    });
    const cache = new TypstCache(compiler);
    const [good, bad] = await cache.compile([math('good'), math('bad')], OPTIONS);
    expect(good?.ok).toBe(true);
    expect(bad).toEqual({ ok: false, diagnostics: ['unknown variable: bad'] });
    await cache.compile([math('bad')], OPTIONS);
    expect(compiler.calls).toHaveLength(1);
  });

  it('answers peek synchronously from the cache only', async () => {
    const compiler = new FakeTypstCompiler();
    const cache = new TypstCache(compiler);
    expect(cache.peek(math('a'), OPTIONS)).toBeUndefined();
    const [result] = await cache.compile([math('a')], OPTIONS);
    expect(cache.peek(math('a'), OPTIONS)).toBe(result);
    expect(cache.peek(math('a'), { ...OPTIONS, fontSizePx: 20 })).toBeUndefined();
    expect(compiler.calls).toHaveLength(1);
  });

  it('stays within its bound, dropping the least recently used fragment', async () => {
    const compiler = new FakeTypstCompiler();
    const cache = new TypstCache(compiler, { maxEntries: 2 });
    await cache.compile([math('a')], OPTIONS);
    await cache.compile([math('b')], OPTIONS);
    await cache.compile([math('a')], OPTIONS);
    await cache.compile([math('c')], OPTIONS);
    expect(cache.peek(math('b'), OPTIONS)).toBeUndefined();
    expect(cache.peek(math('a'), OPTIONS)).toBeDefined();
    expect(cache.peek(math('c'), OPTIONS)).toBeDefined();
    await cache.compile([math('b')], OPTIONS);
    expect(compiledSources(compiler)).toEqual([['a'], ['b'], ['c'], ['b']]);
  });

  it('returns every result of a call larger than its bound', async () => {
    const cache = new TypstCache(new FakeTypstCompiler(), { maxEntries: 2 });
    const results = await cache.compile([math('a'), math('b'), math('c'), math('d')], OPTIONS);
    expect(results.map((result) => result.ok)).toEqual([true, true, true, true]);
  });

  it('passes a rejection through and does not cache it', async () => {
    const compiler = new FakeTypstCompiler();
    const cache = new TypstCache(compiler);
    compiler.isUnavailable = true;
    await expect(cache.compile([math('a')], OPTIONS)).rejects.toBeInstanceOf(TypstUnavailableError);
    compiler.isUnavailable = false;
    const [result] = await cache.compile([math('a')], OPTIONS);
    expect(result?.ok).toBe(true);
    expect(compiler.calls).toHaveLength(2);
  });

  it('rejects when the wrapped compiler breaks the one-result-per-fragment contract', async () => {
    const cache = new TypstCache({ compile: async () => [] });
    await expect(cache.compile([math('a')], OPTIONS)).rejects.toThrow(/0 results for 1/);
  });

  it('forgets everything on clear, including work in flight', async () => {
    const compiler = new FakeTypstCompiler();
    const cache = new TypstCache(compiler);
    await cache.compile([math('a')], OPTIONS);
    const inFlight = cache.compile([math('b')], OPTIONS);
    cache.clear();
    expect((await inFlight)[0]?.ok).toBe(true);
    expect(cache.peek(math('a'), OPTIONS)).toBeUndefined();
    expect(cache.peek(math('b'), OPTIONS)).toBeUndefined();
  });

  it('rejects a bound that is not a positive integer', () => {
    expect(() => new TypstCache(new FakeTypstCompiler(), { maxEntries: 0 })).toThrow(RangeError);
  });
});
