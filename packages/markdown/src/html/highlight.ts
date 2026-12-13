import type { LanguageFn } from 'highlight.js';
import hljs from 'highlight.js/lib/core';

type LanguageLoader = () => Promise<{ default: LanguageFn }>;

// A curated subset: highlight.js ships some 190 grammars and all of them together outweigh the
// rest of the app. Each grammar is its own lazily imported chunk, so an export pays only for the
// languages its code blocks actually use.
const LANGUAGE_LOADERS: Readonly<Record<string, LanguageLoader>> = {
  bash: () => import('highlight.js/lib/languages/bash'),
  c: () => import('highlight.js/lib/languages/c'),
  cpp: () => import('highlight.js/lib/languages/cpp'),
  csharp: () => import('highlight.js/lib/languages/csharp'),
  css: () => import('highlight.js/lib/languages/css'),
  diff: () => import('highlight.js/lib/languages/diff'),
  go: () => import('highlight.js/lib/languages/go'),
  ini: () => import('highlight.js/lib/languages/ini'),
  java: () => import('highlight.js/lib/languages/java'),
  javascript: () => import('highlight.js/lib/languages/javascript'),
  json: () => import('highlight.js/lib/languages/json'),
  kotlin: () => import('highlight.js/lib/languages/kotlin'),
  latex: () => import('highlight.js/lib/languages/latex'),
  markdown: () => import('highlight.js/lib/languages/markdown'),
  python: () => import('highlight.js/lib/languages/python'),
  ruby: () => import('highlight.js/lib/languages/ruby'),
  rust: () => import('highlight.js/lib/languages/rust'),
  sql: () => import('highlight.js/lib/languages/sql'),
  swift: () => import('highlight.js/lib/languages/swift'),
  typescript: () => import('highlight.js/lib/languages/typescript'),
  xml: () => import('highlight.js/lib/languages/xml'),
  yaml: () => import('highlight.js/lib/languages/yaml'),
};

const LANGUAGE_ALIASES: Readonly<Record<string, string>> = {
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  h: 'c',
  'c++': 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  cs: 'csharp',
  'c#': 'csharp',
  patch: 'diff',
  golang: 'go',
  toml: 'ini',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsonc: 'json',
  kt: 'kotlin',
  tex: 'latex',
  md: 'markdown',
  py: 'python',
  rb: 'ruby',
  rs: 'rust',
  ts: 'typescript',
  tsx: 'typescript',
  html: 'xml',
  svg: 'xml',
  yml: 'yaml',
};

/** The languages {@link highlightCode} can highlight, by canonical name. */
export const HIGHLIGHT_LANGUAGES: readonly string[] = Object.keys(LANGUAGE_LOADERS);

const loadingByLanguage = new Map<string, Promise<void>>();

/**
 * The canonical name of the supported language a code fence's info string asks for (`js` and
 * `JavaScript title="x"` both give `javascript`), or `null` if it names none.
 */
export function resolveHighlightLanguage(info: string): string | null {
  const name = (info.trim().split(/\s+/, 1)[0] ?? '').toLowerCase();
  if (Object.hasOwn(LANGUAGE_LOADERS, name)) return name;
  return Object.hasOwn(LANGUAGE_ALIASES, name) ? (LANGUAGE_ALIASES[name] ?? null) : null;
}

/**
 * Loads the grammars for the given canonical language names, so that {@link highlightCode} can
 * use them. Unknown names are ignored. A grammar that fails to load (offline, for instance) is
 * left unloaded — highlighting is decoration, and its absence must not fail a render — and is
 * tried again on the next call.
 */
export async function loadHighlightLanguages(languages: Iterable<string>): Promise<void> {
  const pending: Promise<void>[] = [];
  for (const language of new Set(languages)) {
    const loader = Object.hasOwn(LANGUAGE_LOADERS, language) ? LANGUAGE_LOADERS[language] : null;
    if (loader === null || loader === undefined) continue;
    let loading = loadingByLanguage.get(language);
    if (loading === undefined) {
      loading = loader().then(
        (module) => hljs.registerLanguage(language, module.default),
        () => {
          loadingByLanguage.delete(language);
        },
      );
      loadingByLanguage.set(language, loading);
    }
    pending.push(loading);
  }
  await Promise.all(pending);
}

/**
 * Highlights code as HTML: the code, escaped, with `<span class="hljs-…">` around its tokens.
 * Returns `null` if `language` is not a canonical name whose grammar has been loaded; the caller
 * then shows the code plain.
 */
export function highlightCode(code: string, language: string): string | null {
  if (!Object.hasOwn(LANGUAGE_LOADERS, language) || hljs.getLanguage(language) === undefined) {
    return null;
  }
  return hljs.highlight(code, { language, ignoreIllegals: true }).value;
}
