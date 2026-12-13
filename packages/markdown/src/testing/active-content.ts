/**
 * Lists what in an HTML fragment could run script, navigate or load a resource, by parsing it the
 * way a browser would rather than by matching text. Needs a DOM (`@vitest-environment happy-dom`).
 *
 * `allowed` exempts attributes the test expects, as `tag[attribute]` (e.g. `a[href]`).
 */
export function findActiveContent(html: string, allowed: readonly string[] = []): string[] {
  const document = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  const findings: string[] = [];
  for (const element of document.body.querySelectorAll('*')) {
    const tag = element.tagName.toLowerCase();
    if (FORBIDDEN_TAGS.has(tag)) findings.push(`<${tag}>`);
    for (const attribute of element.attributes) {
      const name = attribute.name.toLowerCase();
      const label = `${tag}[${name}]`;
      if (allowed.includes(label)) continue;
      const loadsOrNavigates = URL_ATTRIBUTES.has(name);
      const runsScript = name.startsWith('on') || /^\s*javascript:/i.test(attribute.value);
      if (loadsOrNavigates || runsScript) findings.push(`${label}=${attribute.value}`);
    }
  }
  return findings;
}

const FORBIDDEN_TAGS = new Set([
  'script',
  'iframe',
  'object',
  'embed',
  'form',
  'base',
  'link',
  'meta',
  'style',
  'svg',
]);

const URL_ATTRIBUTES = new Set([
  'href',
  'src',
  'srcset',
  'action',
  'formaction',
  'xlink:href',
  'data',
  'poster',
  'background',
]);
