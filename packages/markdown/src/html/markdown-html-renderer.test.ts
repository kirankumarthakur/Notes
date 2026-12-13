// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { findActiveContent } from '../testing/active-content';
import { createSeededRandom } from '../testing/seeded-random';
import { FakeTypstCompiler } from '../typst/fake-typst-compiler';
import type { TypstCompileOptions } from '../typst/typst-compiler';
import type { MarkdownHtmlRendererOptions } from './markdown-html-renderer';
import { createMarkdownHtmlRenderer } from './markdown-html-renderer';

const ASSET_A = 'a'.repeat(64);
const ASSET_B = 'b'.repeat(64);
const PAGE_ID = '0123456789abcdef';
const TYPST_OPTIONS: TypstCompileOptions = { textColor: '#1c1b19', fontSizePx: 16, preamble: '' };
const SAFE_URL = /^(?:https?:\/\/|mailto:|#|blob:test\/|data:image\/(?:png|svg\+xml)[;,])/;

const BASE_OPTIONS: MarkdownHtmlRendererOptions = {
  resolveAssetUrl: (assetHash) => (assetHash === ASSET_A ? `blob:test/${assetHash}` : null),
  resolvePageLink: (pageId) => (pageId === PAGE_ID ? `#/page/${pageId}` : null),
  allowRemoteImages: false,
};

function render(
  source: string,
  options: Partial<MarkdownHtmlRendererOptions> = {},
  mathSyntax: 'latex' | 'typst' = 'latex',
): Promise<string> {
  return createMarkdownHtmlRenderer({ ...BASE_OPTIONS, ...options }).render(source, { mathSyntax });
}

function parse(html: string): HTMLElement {
  return new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html').body;
}

/** Fails if the HTML could run script, or load or link to anything outside the allow-list. */
function expectInert(html: string, context: string): void {
  expect(findActiveContent(html, ['a[href]', 'img[src]']), context).toEqual([]);
  for (const element of parse(html).querySelectorAll('[href], [src]')) {
    const url = element.getAttribute('href') ?? element.getAttribute('src') ?? '';
    expect(url, `${context} → ${url}`).toMatch(SAFE_URL);
  }
}

describe('createMarkdownHtmlRenderer', () => {
  describe('Markdown', () => {
    it('renders CommonMark blocks and inlines', async () => {
      const body = parse(
        await render('# Title\n\nSome *emphasis*, **strong** and `code`.\n\n> quote'),
      );
      expect(body.querySelector('h1')?.textContent).toBe('Title');
      expect(body.querySelector('em')?.textContent).toBe('emphasis');
      expect(body.querySelector('strong')?.textContent).toBe('strong');
      expect(body.querySelector('p code')?.textContent).toBe('code');
      expect(body.querySelector('blockquote p')?.textContent).toBe('quote');
    });

    it('renders tables and strikethrough', async () => {
      const body = parse(await render('| a | b |\n|---|:-:|\n| 1 | ~~2~~ |'));
      expect([...body.querySelectorAll('th')].map((cell) => cell.textContent)).toEqual(['a', 'b']);
      expect(body.querySelector('td s')?.textContent).toBe('2');
    });

    it('keeps the line breaks of the source, as the editor shows them', async () => {
      const body = parse(await render('first line\nsecond line'));
      expect(body.querySelectorAll('p br')).toHaveLength(1);
    });

    it('renders task lists with disabled checkboxes', async () => {
      const body = parse(
        await render('- [ ] open\n- [x] done\n- [X] also done\n- plain\n  - [ ] nested'),
      );
      const boxes = [...body.querySelectorAll('input')];
      expect(boxes.map((box) => box.getAttribute('type'))).toEqual(Array(4).fill('checkbox'));
      expect(boxes.every((box) => box.hasAttribute('disabled'))).toBe(true);
      expect(boxes.map((box) => box.hasAttribute('checked'))).toEqual([false, true, true, false]);
      const items = [...body.querySelectorAll('body > ul > li')];
      expect(items.map((item) => item.className)).toEqual([
        'task-list-item',
        'task-list-item',
        'task-list-item',
        '',
      ]);
      expect(items[0]?.textContent?.trim()).toBe('open');
      expect(body.querySelectorAll('ul.contains-task-list')).toHaveLength(2);
    });

    it('does not read a bracket that is not a task marker as one', async () => {
      const body = parse(
        await render('- [link](https://example.org)\n- [y] no\n- [ ]tight\n\n[ ] not in a list'),
      );
      expect(body.querySelectorAll('input')).toHaveLength(0);
    });

    it('links bare web addresses that spell out their scheme, and nothing fuzzier', async () => {
      const body = parse(
        await render('see https://example.org/a_b and example.com and me@example.com'),
      );
      const links = [...body.querySelectorAll('a')];
      expect(links.map((link) => link.getAttribute('href'))).toEqual(['https://example.org/a_b']);
    });
  });

  describe('LaTeX math', () => {
    it('typesets inline and display math with KaTeX', async () => {
      const body = parse(await render('Let $x^2$ be.\n\n$$\n\\int_0^1 x\n$$'));
      expect(body.querySelectorAll('.katex')).toHaveLength(2);
      expect(body.querySelectorAll('.katex-display')).toHaveLength(1);
      expect(body.textContent).not.toContain('$');
    });

    it('leaves Markdown syntax inside math alone', async () => {
      const body = parse(
        await render('$a*b$ and $c*d$, $x_1$ and $y_2$\n\n| m |\n|---|\n| $|x|$ |'),
      );
      expect(body.querySelectorAll('em')).toHaveLength(0);
      expect(body.querySelectorAll('.katex')).toHaveLength(5);
      expect(body.querySelectorAll('td')).toHaveLength(1);
      expect(body.querySelector('td annotation')?.textContent).toBe('|x|');
    });

    it('lets Markdown around math work', async () => {
      const body = parse(await render('# On $E=mc^2$\n\n*$a$* and [$b$](https://example.org)'));
      expect(body.querySelector('h1 .katex')).not.toBeNull();
      expect(body.querySelector('em .katex')).not.toBeNull();
      expect(body.querySelector('a .katex')).not.toBeNull();
    });

    it('does not typeset prices or escaped dollars', async () => {
      const body = parse(await render('costs $5 and $10, or \\$7 and \\$8'));
      expect(body.querySelectorAll('.katex')).toHaveLength(0);
      expect(body.textContent?.trim()).toBe('costs $5 and $10, or $7 and $8');
    });

    it('does not typeset math inside code, and shows it as written', async () => {
      const html = await render(
        '`$a$` and\n\n```\n$b$\n```\n\n    $c$ indented\n\n~~~js\n"$d$"\n~~~',
      );
      const body = parse(html);
      expect(body.querySelectorAll('.katex')).toHaveLength(0);
      expect([...body.querySelectorAll('code')].map((code) => code.textContent?.trim())).toEqual([
        '$a$',
        '$b$',
        '$c$ indented',
        '"$d$"',
      ]);
    });

    it('shows math as written where Markdown has no room for it', async () => {
      const html = await render(
        `![cost $x$ here](asset:${ASSET_A} "title $t$") and [link](https://example.org/$q$)`,
      );
      const body = parse(html);
      expect(body.querySelector('img')?.getAttribute('alt')).toBe('cost $x$ here');
      expect(body.querySelector('img')?.getAttribute('title')).toBe('title $t$');
      expect(body.querySelector('a')?.getAttribute('href')).toBe('https://example.org/$q$');
      expect(body.querySelectorAll('.katex')).toHaveLength(0);
    });

    it('applies the notebook macros', async () => {
      const macros = '\\newcommand{\\RR}{\\mathbb{R}}';
      const withMacros = await render('$\\RR$', { latexMacros: macros });
      expect(withMacros).toContain('mathbb');
      expect(await render('$\\RR$')).not.toContain('mathbb');
    });

    it('renders a formula KaTeX cannot parse as an error, not an exception', async () => {
      const body = parse(await render('before $\\frac{1}{$ after'));
      expect(body.querySelector('.katex-error')?.textContent).toBe('\\frac{1}{');
      expect(body.textContent).toContain('before');
      expect(body.textContent).toContain('after');
    });

    it('does not involve Typst for LaTeX math', async () => {
      const compiler = new FakeTypstCompiler();
      await render('$x$', { typst: { compiler, options: TYPST_OPTIONS } });
      expect(compiler.calls).toHaveLength(0);
    });
  });

  describe('Typst', () => {
    it('compiles all Typst of a block in one batch and shows it as images', async () => {
      const compiler = new FakeTypstCompiler();
      const source = 'Let $x^2$ be.\n\n$$\nsum_(k=1)^n k\n$$\n\n```typst\n= Title\n```';
      const html = await render(source, { typst: { compiler, options: TYPST_OPTIONS } }, 'typst');
      expect(compiler.calls).toHaveLength(1);
      expect(compiler.calls[0]?.options).toBe(TYPST_OPTIONS);
      expect(compiler.calls[0]?.fragments).toEqual([
        { source: 'x^2', display: 'inline', isMath: true },
        { source: '\nsum_(k=1)^n k\n', display: 'block', isMath: true },
        { source: '= Title\n', display: 'block', isMath: false },
      ]);

      const body = parse(html);
      const images = [...body.querySelectorAll('img.typst-image')];
      expect(images).toHaveLength(3);
      expect(
        images.every((image) => image.getAttribute('src')?.startsWith('data:image/svg+xml')),
      ).toBe(true);
      expect(images[0]?.getAttribute('style')).toContain('vertical-align:-0.2em');
      expect(images[0]?.closest('.typst-display')).toBeNull();
      expect(images[1]?.closest('p > .typst-display')).not.toBeNull();
      expect(images[2]?.closest('div.typst-block > .typst-display')).not.toBeNull();
      expect(body.querySelector('svg')).toBeNull();
    });

    it('compiles fenced typst blocks whatever the block’s math syntax', async () => {
      const compiler = new FakeTypstCompiler();
      const html = await render('$x$\n\n```typst\n#lorem(3)\n```', {
        typst: { compiler, options: TYPST_OPTIONS },
      });
      expect(compiler.calls[0]?.fragments).toEqual([
        { source: '#lorem(3)\n', display: 'block', isMath: false },
      ]);
      expect(parse(html).querySelectorAll('.katex')).toHaveLength(1);
      expect(parse(html).querySelectorAll('img.typst-image')).toHaveLength(1);
    });

    it('shows a fragment’s diagnostics, escaped, and keeps a failed block’s source', async () => {
      const compiler = new FakeTypstCompiler({
        diagnose: (fragment) =>
          fragment.source.includes('bad')
            ? [`unknown variable: <img src=x onerror=alert(1)> in ${fragment.source.trim()}`]
            : null,
      });
      const html = await render(
        'ok $x$ but $bad$\n\n```typst\n#bad("<script>alert(1)</script>")\n```',
        { typst: { compiler, options: TYPST_OPTIONS } },
        'typst',
      );
      expectInert(html, 'typst failure');
      const body = parse(html);
      expect(body.querySelectorAll('img.typst-image')).toHaveLength(1);
      const errors = [...body.querySelectorAll('.typst-error')];
      expect(errors).toHaveLength(2);
      expect(errors[0]?.textContent).toBe('unknown variable: <img src=x onerror=alert(1)> in bad');
      expect(body.querySelector('.typst-block pre code')?.textContent).toBe(
        '#bad("<script>alert(1)</script>")\n',
      );
    });

    it('shows Typst as source when there is no compiler', async () => {
      const body = parse(await render('a $x^2$ b\n\n```typst\n= T\n```', {}, 'typst'));
      expect(body.querySelector('code.math-source')?.textContent).toBe('$x^2$');
      expect(body.querySelector('pre code')?.textContent).toBe('= T\n');
      expect(body.querySelectorAll('img')).toHaveLength(0);
    });

    it('shows Typst as source, with the reason, when the compiler cannot load', async () => {
      const compiler = new FakeTypstCompiler();
      compiler.isUnavailable = true;
      const html = await render(
        'a $$x$$ b',
        { typst: { compiler, options: TYPST_OPTIONS } },
        'typst',
      );
      const source = parse(html).querySelector('code.math-source');
      expect(source?.textContent).toBe('$$x$$');
      expect(source?.getAttribute('title')).toContain('offline');
    });
  });

  describe('code', () => {
    it('highlights fenced code in a known language', async () => {
      const body = parse(await render('```ts\nconst a: number = 1;\n```'));
      const code = body.querySelector('pre > code');
      expect(code?.className).toBe('hljs language-typescript');
      expect(code?.querySelector('.hljs-keyword')?.textContent).toBe('const');
      expect(code?.textContent).toBe('const a: number = 1;\n');
    });

    it('shows code in an unknown language, or none, plain', async () => {
      const body = parse(await render('```brainfuck\n+<>\n```\n\n```\n<b>plain</b>\n```'));
      const blocks = [...body.querySelectorAll('pre > code')];
      expect(blocks.map((block) => block.className)).toEqual(['', '']);
      expect(blocks.map((block) => block.children.length)).toEqual([0, 0]);
      expect(blocks[1]?.textContent).toBe('<b>plain</b>\n');
    });

    it('never copies the info string into the output', async () => {
      const html = await render(
        '```js" onclick="alert(1)\nx\n```\n\n```"><script>alert(1)</script>\ny\n```',
      );
      expectInert(html, 'fence info');
      expect(html).not.toContain('onclick');
      expect(parse(html).querySelectorAll('pre > code')).toHaveLength(2);
    });
  });

  describe('links', () => {
    it('resolves page links through the app', async () => {
      const body = parse(await render(`[there](inkleaf:page/${PAGE_ID})`));
      const link = body.querySelector('a');
      expect(link?.getAttribute('href')).toBe(`#/page/${PAGE_ID}`);
      expect(link?.className).toBe('page-link');
      expect(link?.getAttribute('data-page-id')).toBe(PAGE_ID);
    });

    it('renders a link to a page that does not exist as plain text', async () => {
      const body = parse(await render('[*gone*](inkleaf:page/ffffffffffffffff)'));
      expect(body.querySelector('a')).toBeNull();
      expect(body.querySelector('span.broken-link em')?.textContent).toBe('gone');
    });

    it('keeps web and mail links, and isolates the pages web links open', async () => {
      const body = parse(
        await render('[w](https://example.org/x "t") [m](mailto:a@example.org) [f](#top)'),
      );
      const [web, mail, fragment] = [...body.querySelectorAll('a')];
      expect(web?.getAttribute('href')).toBe('https://example.org/x');
      expect(web?.getAttribute('rel')).toBe('noopener noreferrer');
      expect(web?.getAttribute('title')).toBe('t');
      expect(mail?.getAttribute('href')).toBe('mailto:a@example.org');
      expect(fragment?.getAttribute('href')).toBe('#top');
    });

    it('links to assets through the app, or not at all', async () => {
      const body = parse(await render(`[file](asset:${ASSET_A}) [lost](asset:${ASSET_B})`));
      expect(body.querySelector('a')?.getAttribute('href')).toBe(`blob:test/${ASSET_A}`);
      expect(body.querySelector('span.broken-link')?.textContent).toBe('lost');
    });

    it('never emits a destination outside the allow-list', async () => {
      const destinations = [
        'javascript:alert(1)',
        'JAVASCRIPT:alert(1)',
        'java&#x09;script:alert(1)',
        '&#106;avascript:alert(1)',
        'javascript&colon;alert(1)',
        '\\javascript:alert(1)',
        'vbscript:msgbox(1)',
        'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
        'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+',
        'file:///etc/passwd',
        '//evil.example/x',
        '/local/path',
        'relative.html',
        'inkleaf:page/../../settings',
        'asset:../../etc/passwd',
        '<javascript:alert(1)>',
      ];
      for (const destination of destinations) {
        const sources = [
          `[click](${destination})`,
          `[click](${destination} "title")`,
          `[click][ref]\n\n[ref]: ${destination}`,
          `![image](${destination})`,
          `<${destination}>`,
          destination,
        ];
        for (const source of sources) {
          const html = await render(source, { allowRemoteImages: true });
          expectInert(html, source);
          expect(parse(html).querySelectorAll('a, img'), source).toHaveLength(0);
        }
      }
    });
  });

  describe('images', () => {
    it('loads assets from where the app says, asking once per asset', async () => {
      const asked: string[] = [];
      const html = await render(`![one](asset:${ASSET_A}) ![again](asset:${ASSET_A} "caption")`, {
        resolveAssetUrl: async (assetHash) => {
          asked.push(assetHash);
          return `blob:test/${assetHash}`;
        },
      });
      const images = [...parse(html).querySelectorAll('img')];
      expect(images.map((image) => image.getAttribute('src'))).toEqual([
        `blob:test/${ASSET_A}`,
        `blob:test/${ASSET_A}`,
      ]);
      expect(images.map((image) => image.getAttribute('alt'))).toEqual(['one', 'again']);
      expect(images[1]?.getAttribute('title')).toBe('caption');
      expect(asked).toEqual([ASSET_A]);
    });

    it('renders an unavailable asset as its description', async () => {
      const body = parse(await render(`![a *lost* picture](asset:${ASSET_B})`));
      expect(body.querySelector('img')).toBeNull();
      const placeholder = body.querySelector('span.image-unavailable');
      expect(placeholder?.getAttribute('data-reason')).toBe('missing');
      expect(placeholder?.textContent).toBe('a lost picture');
    });

    it('does not load remote images unless allowed', async () => {
      const source = '![chart](https://example.org/chart.png)';
      const blocked = parse(await render(source));
      expect(blocked.querySelector('img')).toBeNull();
      expect(blocked.querySelector('span.image-unavailable')?.getAttribute('data-reason')).toBe(
        'remote',
      );
      expect(blocked.innerHTML).not.toContain('example.org');

      const allowed = parse(await render(source, { allowRemoteImages: true }));
      const image = allowed.querySelector('img');
      expect(image?.getAttribute('src')).toBe('https://example.org/chart.png');
      expect(image?.getAttribute('referrerpolicy')).toBe('no-referrer');
    });

    it('accepts an embedded raster image, as an image only', async () => {
      const dataUrl = 'data:image/png;base64,iVBORw0KGgo=';
      const body = parse(await render(`![dot](${dataUrl}) [not a link](${dataUrl})`));
      expect(body.querySelector('img')?.getAttribute('src')).toBe(dataUrl);
      expect(body.querySelector('a')).toBeNull();
    });

    it('cannot be given event handlers or extra attributes', async () => {
      const sources = [
        `![x" onerror="alert(1)](asset:${ASSET_A})`,
        `![x](asset:${ASSET_A} "t\\" onerror=\\"alert(1)")`,
        `![x](asset:${ASSET_A}" onerror="alert(1))`,
        '![x](https://example.org/a.png"onerror="alert(1))',
        `![<img src=x onerror=alert(1)>](asset:${ASSET_A})`,
        `![x](asset:${ASSET_B} "<script>alert(1)</script>")`,
      ];
      for (const source of sources) {
        const html = await render(source, { allowRemoteImages: true });
        expectInert(html, source);
        for (const image of parse(html).querySelectorAll('img')) {
          const names = [...image.attributes].map((attribute) => attribute.name).sort();
          expect(
            names.filter((name) => !['alt', 'referrerpolicy', 'src', 'title'].includes(name)),
            source,
          ).toEqual([]);
        }
      }
    });

    it('rejects when the asset resolver does', async () => {
      const failing = render(`![x](asset:${ASSET_A})`, {
        resolveAssetUrl: () => Promise.reject(new Error('store closed')),
      });
      await expect(failing).rejects.toThrow('store closed');
    });
  });

  describe('untrusted input', () => {
    it('does not interpret raw HTML', async () => {
      const sources = [
        '<script>alert(1)</script>',
        'text <img src=x onerror=alert(1)> text',
        '<iframe srcdoc="<script>alert(1)</script>"></iframe>',
        '<a href="javascript:alert(1)">x</a>',
        '<div onclick="alert(1)">\n\n*markdown*\n\n</div>',
        '<style>body{display:none}</style>',
        '<!-- comment --><svg onload=alert(1)>',
        '&lt;script&gt;alert(1)&lt;/script&gt;',
        '<scr<script>ipt>alert(1)</scr</script>ipt>',
      ];
      for (const source of sources) {
        const html = await render(source);
        expectInert(html, source);
        expect(
          parse(html).querySelectorAll('script, img, iframe, a, div, style, svg'),
          source,
        ).toHaveLength(0);
      }
    });

    it('keeps KaTeX from linking, loading or setting attributes, directly or through macros', async () => {
      const latexMacros = [
        '\\newcommand{\\evil}{\\href{javascript:alert(1)}{x}}',
        '\\def\\img{\\includegraphics{https://evil.example/a.png}}',
        '\\newcommand{\\attr}{\\htmlData{onclick=alert(1)}{x}}',
      ].join('\n');
      const sources = [
        '$\\href{javascript:alert(1)}{click}$',
        '$$\\href{https://evil.example}{click}$$',
        '$\\url{javascript:alert(1)}$',
        '$\\includegraphics{https://evil.example/a.png}$',
        '$\\htmlData{onclick=alert(1)}{x}$ $\\htmlClass{evil}{x}$ $\\htmlId{evil}{x}$',
        '$\\evil$ $\\img$ $\\attr$',
        '$\\text{<img src=x onerror=alert(1)>}$',
        '$<script>alert(1)</script>\\frac{$',
      ];
      for (const source of sources) {
        const html = await render(source, { latexMacros });
        expectInert(html, source);
        const body = parse(html);
        expect(body.querySelectorAll('a, img, script'), source).toHaveLength(0);
        expect(body.querySelector('.evil, #evil'), source).toBeNull();
      }
    });

    it('survives hostile macro definitions', async () => {
      const html = await render('$\\loop$ and $x$', {
        latexMacros: '\\def\\loop{\\loop\\loop}\n</span><script>alert(1)</script>\n\\newcommand{',
      });
      expectInert(html, 'macros');
      const body = parse(html);
      expect(body.querySelectorAll('.katex-error')).toHaveLength(1);
      expect(body.querySelectorAll('.katex')).toHaveLength(1);
    });

    it('cannot forge or collide with the math placeholders', async () => {
      const html = await render('$a$ mathn0e math0n0e n0e and &#109;athn0e');
      const body = parse(html);
      expect(body.querySelectorAll('.katex')).toHaveLength(1);
      expect(body.textContent).toContain('mathn0e math0n0e n0e and mathn0e');
    });

    it('stays inert for random mixtures of Markdown and attacks', async () => {
      const pieces = [
        '# heading',
        'plain *text* with **marks**',
        '$x^2$',
        '$$\\frac{a}{b}$$',
        '$\\href{javascript:alert(1)}{x}$',
        '`code <b>`',
        '```html\n<script>alert(1)</script>\n```',
        '```typst\n#image("https://evil.example/x.png")\n```',
        '- [ ] task <img src=x onerror=alert(1)>',
        '| a | b |\n|---|---|\n| <script> | $|y|$ |',
        `![alt](asset:${ASSET_A})`,
        `![alt"onerror="alert(1)](asset:${ASSET_B})`,
        '![remote](https://evil.example/pixel.gif)',
        '[link](javascript:alert(1))',
        '[link](https://example.org "x\\" onmouseover=\\"alert(1)")',
        `[page](inkleaf:page/${PAGE_ID})`,
        '<a href="javascript:alert(1)">raw</a>',
        '<svg/onload=alert(1)>',
        '> quote with $ and `',
        'costs $5 and $10',
        '"><script>alert(1)</script>',
        "' onmouseover='alert(1)",
        '&#x3C;script&#x3E;alert(1)&#x3C;/script&#x3E;',
        '\\',
        '$',
        '```',
      ];
      const compiler = new FakeTypstCompiler({
        diagnose: (fragment) =>
          fragment.source.includes('evil') ? ['failed: <script>alert(1)</script>'] : null,
      });
      const renderer = createMarkdownHtmlRenderer({
        ...BASE_OPTIONS,
        typst: { compiler, options: TYPST_OPTIONS },
      });
      for (let seed = 1; seed <= 150; seed += 1) {
        const random = createSeededRandom(seed);
        const parts: string[] = [];
        const count = 1 + random.integer(8);
        for (let index = 0; index < count; index += 1) {
          parts.push(random.pick(pieces), random.pick(['\n\n', '\n', ' ', '']));
        }
        const source = parts.join('');
        const mathSyntax = random.next() < 0.5 ? 'latex' : 'typst';
        const html = await renderer.render(source, { mathSyntax });
        expectInert(html, `seed ${seed} (${mathSyntax}): ${JSON.stringify(source)}`);
      }
    });
  });

  it('keeps concurrent renders apart', async () => {
    const compiler = new FakeTypstCompiler();
    const renderer = createMarkdownHtmlRenderer({
      ...BASE_OPTIONS,
      typst: { compiler, options: TYPST_OPTIONS },
    });
    const [latex, typst, plain] = await Promise.all([
      renderer.render('$x$', { mathSyntax: 'latex' }),
      renderer.render('$y$', { mathSyntax: 'typst' }),
      renderer.render('no math', { mathSyntax: 'typst' }),
    ]);
    expect(parse(latex).querySelectorAll('.katex')).toHaveLength(1);
    expect(parse(latex).querySelectorAll('img')).toHaveLength(0);
    expect(parse(typst).querySelector('img')?.getAttribute('alt')).toBe('y');
    expect(parse(plain).textContent?.trim()).toBe('no math');
  });

  it('renders an empty block to nothing', async () => {
    expect(await render('')).toBe('');
  });
});
