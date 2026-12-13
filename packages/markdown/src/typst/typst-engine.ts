/** The size of one page of a compiled document, in Typst points. */
export interface TypstPageSize {
  readonly widthPt: number;
  readonly heightPt: number;
}

/** What compiling one Typst document produced. */
export type TypstDocumentOutput =
  | {
      readonly ok: true;
      /** One SVG holding every page, as the typst.ts renderer lays them out. */
      readonly svg: string;
      readonly pages: readonly TypstPageSize[];
    }
  | {
      readonly ok: false;
      /** The compiler's error messages, one per entry. */
      readonly diagnostics: readonly string[];
    };

/**
 * The part of a Typst toolchain {@link BatchingTypstCompiler} builds on: whole documents in,
 * pages out. It is separate from the fragment logic so that logic can be tested without WASM,
 * and so the engine could run elsewhere (a worker) without the fragment logic moving.
 */
export interface TypstEngine {
  /**
   * Compiles a document. Resolves with diagnostics for invalid Typst; rejects only if the engine
   * itself fails, after which it must not be used again.
   */
  compileDocument(source: string): Promise<TypstDocumentOutput>;
  /** Releases the engine. */
  destroy(): void;
}
