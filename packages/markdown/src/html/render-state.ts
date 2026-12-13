import type { Token } from 'markdown-it';
import type { MathSyntax } from '../math/math-span';
import type { TypstResult } from '../typst/typst-compiler';
import type { ProtectedMath } from './math-placeholders';

/** Why an image is shown as its description instead of being loaded. */
export type ImageUnavailableReason = 'remote' | 'missing' | 'invalid';

/** A reference to a notebook asset, waiting for the app to say where its bytes can be loaded. */
export interface AssetReference {
  readonly assetHash: string;
  /** Points the referring token at the URL, or marks it unavailable when there is none. */
  resolve(url: string | null): void;
}

/**
 * Everything one render knows beyond its tokens. It travels as markdown-it's `env`, so the
 * parser and renderer instance can be shared between renders, concurrent ones included.
 */
export interface RenderState {
  readonly math: ProtectedMath;
  readonly mathSyntax: MathSyntax;
  /** Asset references met while parsing, resolved before rendering. */
  readonly assetReferences: AssetReference[];
  readonly unavailableImages: Map<Token, ImageUnavailableReason>;
  /** Compiled Typst for math tokens and `typst` fences, filled in before rendering. */
  readonly typstResults: Map<Token, TypstResult>;
  /** Why Typst could not be used at all in this render, if it could not. */
  typstUnavailableReason: string | null;
}

// markdown-it types `env` as `any`; membership here is what proves an env is one of ours.
const KNOWN_STATES = new WeakSet<object>();

export function createRenderState(math: ProtectedMath, mathSyntax: MathSyntax): RenderState {
  const state: RenderState = {
    math,
    mathSyntax,
    assetReferences: [],
    unavailableImages: new Map(),
    typstResults: new Map(),
    typstUnavailableReason: null,
  };
  KNOWN_STATES.add(state);
  return state;
}

/** Narrows markdown-it's untyped `env` back to the state this package put there. */
export function asRenderState(env: unknown): RenderState {
  if (typeof env !== 'object' || env === null || !KNOWN_STATES.has(env)) {
    throw new TypeError('The Markdown rules of @inkleaf/markdown need a RenderState as env');
  }
  return env as RenderState;
}
