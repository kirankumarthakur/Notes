# Inkleaf — conventions for contributors and agents

Read `docs/architecture/01-high-level-design.md` first; the format is specified in
`02-storage-format.md`, module design in `03-low-level-design.md`, the pen pipeline in
`04-ink-engine.md`, the app's screens and code organisation in `05-app-design.md`. Use the vocabulary defined in the high-level design (§2) exactly.

## Commands

```sh
npm run typecheck      # tsc -b, all workspaces
npm run lint           # eslint, includes the layering rules
npm run test           # vitest, all unit tests
npx vitest run packages/core          # one package
npm run test:e2e       # Playwright, apps/web
npm run check          # typecheck + lint + test — must pass before a change is done
npm run format         # prettier --write
```

Dependencies are already installed. Do not run a bare `npm install` or `npm ci`. If a package
genuinely needs a new dependency, add it with
`flock /tmp/inkleaf-npm.lock npm install <name> -w <workspace>` and say so in your report.

## Layering (enforced by ESLint and project references)

`core` ← `storage` ← `sync`; `core` ← `ink`; `markdown` stands alone; `core` + `markdown` ←
`editor`; `apps/*` may use every package. Yjs is imported only by `@inkleaf/core` and
`@inkleaf/editor` (through `@inkleaf/core/yjs-binding`) — never by `apps/web`. Only `apps/web`
imports React. Packages are consumed as TypeScript source (`exports` → `src/index.ts`); export a
package's public API from its `src/index.ts` and nothing else.

## Naming

- Files and directories: `kebab-case.ts`. A file is named after the main thing it exports
  (`document-log.ts` exports `DocumentLog`). Tests sit beside the code: `document-log.test.ts`.
- Types, classes, interfaces: `PascalCase`, no `I` prefix. Functions and variables: `camelCase`.
  Module constants: `SCREAMING_SNAKE_CASE`.
- A port is named for its role (`NotebookFileSystem`); an adapter for its technology plus the
  port (`IndexedDbFileSystem`, `HttpRemoteStore`). Factories are `createX`.
- Names carry units and spaces where ambiguity is possible: `flushDelayMs`, `segmentTargetBytes`,
  `pagePoint` vs `surfacePoint`, `angleRadians`.
- Booleans read as predicates: `isSealed`, `hasPressure`, `canUndo`.
- No abbreviations beyond the universally known (`id`, `url`, `html`, `min`, `max`). Write
  `transform`, not `xf`; `index`, not `idx`; `event`, not `e`.
- Functions are verbs (`encodeRecord`, `planSync`); pure derivations may be nouns
  (`strokeBounds`). Event subscriptions are `onX(listener)` and return an unsubscribe function.

## Code

- TypeScript strict, including `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`. No
  `any`; no non-null `!` where a check is cheap. `import type` for types.
- Prefer pure functions over classes; use a class when there is state with a lifecycle, and give
  it an explicit `close()` or `destroy()`.
- Validate at boundaries (bytes from disk or network, DOM events). Data another replica could
  have written is untrusted: tolerate and skip, never throw. Programmer errors throw
  `RangeError`/`TypeError`.
- Comments explain why, constraints and invariants — not what the next line does. Public API gets
  a TSDoc comment.
- Every module has tests. Test behaviour through the public API; use the in-memory adapters, not
  mocks, for ports.
- Do not change a file under another package's `src/` to make your own compile. If a contract in
  another package is wrong or insufficient, say so in your report.
- Lifecycle: `close()` is asynchronous and flushes; `destroy()` is synchronous and only releases.
- While several packages are being built at once, check only your own:
  `npx tsc -b packages/<name>`, `npx eslint packages/<name>`, `npx vitest run packages/<name>`,
  `npx prettier --write packages/<name>`. Failures in someone else's package are theirs.
- Do not run `git add`, `git commit` or any other command that changes git state; the orchestrator
  commits.
