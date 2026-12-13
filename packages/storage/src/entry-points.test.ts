import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SOURCE_DIRECTORY = dirname(fileURLToPath(import.meta.url));
const IMPORT_SPECIFIER =
  /(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]|import\s+['"]([^'"]+)['"]/g;

/** Every module specifier reachable from an entry point through relative imports. */
function reachableSpecifiers(entryFile: string): { specifiers: Set<string>; files: Set<string> } {
  const specifiers = new Set<string>();
  const files = new Set<string>();
  const pending = [join(SOURCE_DIRECTORY, entryFile)];
  for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
    if (files.has(file)) {
      continue;
    }
    files.add(file);
    for (const match of readFileSync(file, 'utf8').matchAll(IMPORT_SPECIFIER)) {
      const specifier = match[1] ?? match[2] ?? '';
      specifiers.add(specifier);
      if (specifier.startsWith('.')) {
        const base = join(dirname(file), specifier);
        const resolved = [`${base}.ts`, join(base, 'index.ts')].find((path) => existsSync(path));
        if (resolved === undefined) {
          throw new Error(`Cannot resolve ${specifier} from ${file}`);
        }
        pending.push(resolved);
      }
    }
  }
  return { specifiers, files };
}

const externalSpecifiers = (entryFile: string): string[] =>
  [...reachableSpecifiers(entryFile).specifiers]
    .filter((specifier) => !specifier.startsWith('.'))
    .sort();

describe('entry points', () => {
  it('keeps the main entry free of Node built-ins and test tooling', () => {
    expect(externalSpecifiers('index.ts')).toEqual(['@inkleaf/core', 'fflate']);
    const { files } = reachableSpecifiers('index.ts');
    expect([...files].some((file) => file.includes('testing') || file.endsWith('.test.ts'))).toBe(
      false,
    );
    expect([...files].some((file) => file.endsWith('node-file-system.ts'))).toBe(false);
  });

  it('exports the Node adapter from its own entry', () => {
    const specifiers = externalSpecifiers('node.ts');
    expect(specifiers).toContain('node:fs/promises');
    expect(reachableSpecifiers('node.ts').files.size).toBeGreaterThan(1);
  });

  it('keeps vitest confined to the testing entry', () => {
    expect(externalSpecifiers('testing/index.ts')).toContain('vitest');
    expect(externalSpecifiers('node.ts')).not.toContain('vitest');
  });

  it('declares exactly these entry points in package.json', () => {
    const manifest = JSON.parse(
      readFileSync(join(SOURCE_DIRECTORY, '..', 'package.json'), 'utf8'),
    ) as { exports: Record<string, string> };
    expect(manifest.exports).toEqual({
      '.': './src/index.ts',
      './node': './src/node.ts',
      './testing': './src/testing/index.ts',
    });
  });
});
