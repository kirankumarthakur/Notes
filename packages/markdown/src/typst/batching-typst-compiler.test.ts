// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { BatchingTypstCompiler } from './batching-typst-compiler';
import type { TypstCompileOptions, TypstFragment } from './typst-compiler';
import { TypstUnavailableError } from './typst-compiler';
import type { TypstDocumentOutput, TypstEngine, TypstPageSize } from './typst-engine';

const OPTIONS: TypstCompileOptions = { textColor: '#1c1b19', fontSizePx: 16, preamble: '' };
const STRUT_HEIGHT_PT = 1600;

function math(source: string, display: TypstFragment['display'] = 'inline'): TypstFragment {
  return { source, display, isMath: true };
}

/**
 * An engine that understands just enough of the documents `buildTypstDocument` writes: it lays
 * each inline fragment out 10pt wide per character, 12pt tall with a 4pt descent, each block
 * 40pt tall, and fails the document if a fragment mentions `BAD`. A fragment mentioning `CRASH`
 * makes it reject, `TALL` makes an inline fragment taller than the strut, and `EXTRAPAGE` adds a
 * page nobody asked for.
 */
class FakeEngine implements TypstEngine {
  readonly documents: string[] = [];
  isDestroyed = false;
  private isBusy = false;
  hasOverlapped = false;

  async compileDocument(source: string): Promise<TypstDocumentOutput> {
    if (this.isBusy) this.hasOverlapped = true;
    this.isBusy = true;
    await Promise.resolve();
    this.isBusy = false;
    this.documents.push(source);

    if (source.includes('CRASH')) throw new Error('unreachable executed');
    const calls = source.split('\n').filter((line) => line.startsWith('#inkleaf-'));
    const bad = calls.find((line) => line.includes('BAD'));
    if (bad !== undefined) return { ok: false, diagnostics: ['unknown variable: BAD'] };

    const pages: TypstPageSize[] = [];
    const labels: string[] = [];
    for (const call of calls) {
      const body = /\$ ?(.*?) ?\$"/.exec(call)?.[1] ?? '';
      const widthPt = 10 * body.length;
      if (call.startsWith('#inkleaf-inline(')) {
        const heightPt = call.includes('TALL') ? STRUT_HEIGHT_PT + 50 : 12;
        pages.push({ widthPt, heightPt }, { widthPt, heightPt: STRUT_HEIGHT_PT + 4 });
        labels.push(body, `strut of ${body}`);
      } else {
        pages.push({ widthPt, heightPt: 40 });
        labels.push(body);
      }
    }
    if (source.includes('EXTRAPAGE')) pages.push({ widthPt: 1, heightPt: 1 });

    const groups = labels.map(
      (label, index) =>
        `<g class="typst-page" transform="translate(0, ${index})" data-shows="${label}"/>`,
    );
    const svg = `<svg xmlns="http://www.w3.org/2000/svg">${groups.join('')}</svg>`;
    return { ok: true, svg, pages };
  }

  destroy(): void {
    this.isDestroyed = true;
  }
}

function createCompiler(): { compiler: BatchingTypstCompiler; engines: FakeEngine[] } {
  const engines: FakeEngine[] = [];
  const compiler = new BatchingTypstCompiler(async () => {
    const engine = new FakeEngine();
    engines.push(engine);
    return engine;
  });
  return { compiler, engines };
}

describe('BatchingTypstCompiler', () => {
  it('does not load the engine until something is compiled, and loads it once', async () => {
    const { compiler, engines } = createCompiler();
    expect(engines).toHaveLength(0);
    expect(await compiler.compile([], OPTIONS)).toEqual([]);
    expect(engines).toHaveLength(0);
    await compiler.compile([math('a')], OPTIONS);
    await compiler.compile([math('b')], OPTIONS);
    expect(engines).toHaveLength(1);
  });

  it('loads the engine ahead of time on preload', async () => {
    const { compiler, engines } = createCompiler();
    await compiler.preload();
    expect(engines).toHaveLength(1);
  });

  it('compiles all fragments of a call as one document', async () => {
    const { compiler, engines } = createCompiler();
    const results = await compiler.compile([math('a'), math('bb', 'block'), math('ccc')], OPTIONS);
    expect(engines[0]?.documents).toHaveLength(1);
    expect(results.map((result) => result.ok)).toEqual([true, true, true]);
  });

  it('reports size and baseline in em of the font size', async () => {
    const { compiler } = createCompiler();
    const [inline, block] = await compiler.compile([math('abc'), math('abcd', 'block')], OPTIONS);
    // 30pt × 12pt with a 4pt descent, at 16px per em.
    expect(inline).toMatchObject({ ok: true, widthEm: 1.875, heightEm: 0.75, baselineEm: 0.5 });
    expect(block).toMatchObject({ ok: true, widthEm: 2.5, heightEm: 2.5, baselineEm: null });
  });

  it('returns each fragment’s own page as a standalone SVG at the origin', async () => {
    const { compiler } = createCompiler();
    const results = await compiler.compile([math('a'), math('b', 'block'), math('c')], OPTIONS);
    const shownIn = (svg: string): Array<string | null> =>
      [
        ...new DOMParser().parseFromString(svg, 'image/svg+xml').querySelectorAll('.typst-page'),
      ].map((page) => page.getAttribute('data-shows'));
    // Each SVG holds the fragment's render page and nothing else — not its strut page either.
    expect(results.map((result) => (result.ok ? shownIn(result.svg) : null))).toEqual([
      ['a'],
      ['b'],
      ['c'],
    ]);
    for (const result of results) {
      expect(result.ok && result.svg).not.toContain('transform');
    }
  });

  it('fails only the bad fragment, by compiling the others on their own', async () => {
    const { compiler, engines } = createCompiler();
    const fragments = [math('a'), math('BAD'), math('c')];
    const results = await compiler.compile(fragments, OPTIONS);
    expect(results[0]).toMatchObject({ ok: true, widthEm: 0.625 });
    expect(results[1]).toEqual({ ok: false, diagnostics: ['unknown variable: BAD'] });
    expect(results[2]).toMatchObject({ ok: true, widthEm: 0.625 });
    // One attempt together, then one document per fragment.
    expect(engines[0]?.documents).toHaveLength(1 + fragments.length);
  });

  it('gives the same result for a fragment alone, in a batch, and beside a failure', async () => {
    const { compiler } = createCompiler();
    const [alone] = await compiler.compile([math('abc')], OPTIONS);
    const [, batched] = await compiler.compile([math('x'), math('abc')], OPTIONS);
    const [, besideFailure] = await compiler.compile([math('BAD'), math('abc')], OPTIONS);
    expect(batched).toEqual(alone);
    expect(besideFailure).toEqual(alone);
  });

  it('does not retry a lone failing fragment', async () => {
    const { compiler, engines } = createCompiler();
    const results = await compiler.compile([math('BAD')], OPTIONS);
    expect(results).toEqual([{ ok: false, diagnostics: ['unknown variable: BAD'] }]);
    expect(engines[0]?.documents).toHaveLength(1);
  });

  it('fails a fragment that adds pages instead of mismatching the rest', async () => {
    const { compiler } = createCompiler();
    const results = await compiler.compile([math('a'), math('EXTRAPAGE'), math('c')], OPTIONS);
    expect(results.map((result) => result.ok)).toEqual([true, false, true]);
    expect(results[1]).toMatchObject({ diagnostics: [expect.stringContaining('Page breaks')] });
  });

  it('reports no baseline for an inline fragment too tall to measure', async () => {
    const { compiler } = createCompiler();
    const [tall] = await compiler.compile([math('TALL')], OPTIONS);
    expect(tall).toMatchObject({ ok: true, baselineEm: null });
  });

  it('rejects unusable options with RangeError, without loading the engine', async () => {
    const { compiler, engines } = createCompiler();
    await expect(compiler.compile([math('a')], { ...OPTIONS, textColor: 'red' })).rejects.toThrow(
      RangeError,
    );
    await expect(compiler.compile([], { ...OPTIONS, fontSizePx: -1 })).rejects.toThrow(RangeError);
    expect(engines).toHaveLength(0);
  });

  it('rejects with TypstUnavailableError when the engine cannot load, then retries', async () => {
    let attempts = 0;
    const compiler = new BatchingTypstCompiler(async () => {
      attempts += 1;
      if (attempts === 1) throw new TypeError('Failed to fetch');
      return new FakeEngine();
    });
    const failure = compiler.compile([math('a')], OPTIONS);
    await expect(failure).rejects.toBeInstanceOf(TypstUnavailableError);
    await expect(failure).rejects.toThrow(/Failed to fetch/);
    const [result] = await compiler.compile([math('a')], OPTIONS);
    expect(result?.ok).toBe(true);
    expect(attempts).toBe(2);
  });

  it('replaces an engine that crashed', async () => {
    const { compiler, engines } = createCompiler();
    await expect(compiler.compile([math('CRASH')], OPTIONS)).rejects.toBeInstanceOf(
      TypstUnavailableError,
    );
    expect(engines[0]?.isDestroyed).toBe(true);
    const [result] = await compiler.compile([math('a')], OPTIONS);
    expect(result?.ok).toBe(true);
    expect(engines).toHaveLength(2);
  });

  it('runs overlapping calls one at a time, in order', async () => {
    const { compiler, engines } = createCompiler();
    const results = await Promise.all([
      compiler.compile([math('a'), math('BAD')], OPTIONS),
      compiler.compile([math('bb')], OPTIONS),
      compiler.compile([math('ccc')], OPTIONS),
    ]);
    expect(engines[0]?.hasOverlapped).toBe(false);
    expect(results.map((call) => call.length)).toEqual([2, 1, 1]);
    expect(engines[0]?.documents.at(-1)).toContain('$ccc$');
  });

  it('keeps working after a call that rejected', async () => {
    const { compiler } = createCompiler();
    await expect(compiler.compile([math('a')], { ...OPTIONS, textColor: '' })).rejects.toThrow();
    const [result] = await compiler.compile([math('a')], OPTIONS);
    expect(result?.ok).toBe(true);
  });

  it('releases the engine on destroy and rejects afterwards', async () => {
    const { compiler, engines } = createCompiler();
    await compiler.compile([math('a')], OPTIONS);
    compiler.destroy();
    await Promise.resolve();
    expect(engines[0]?.isDestroyed).toBe(true);
    await expect(compiler.compile([math('a')], OPTIONS)).rejects.toBeInstanceOf(
      TypstUnavailableError,
    );
  });
});
