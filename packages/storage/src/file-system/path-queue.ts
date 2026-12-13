/**
 * Runs asynchronous operations one at a time per path, in call order.
 *
 * Every adapter needs this for the same reason: a compare-and-append reads a size and then
 * writes, and two of them interleaving on one path would both see the old size.
 */
export class PathQueue {
  private readonly tails = new Map<string, Promise<void>>();

  /** Runs `operation` after every operation queued earlier for `path` has settled. */
  run<Result>(path: string, operation: () => Promise<Result>): Promise<Result> {
    const previous = this.tails.get(path) ?? Promise.resolve();
    const result = previous.then(operation);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.tails.set(path, tail);
    void tail.then(() => {
      if (this.tails.get(path) === tail) {
        this.tails.delete(path);
      }
    });
    return result;
  }

  /** Resolves once everything queued so far, on every path, has settled. */
  async whenIdle(): Promise<void> {
    while (this.tails.size > 0) {
      await Promise.all(this.tails.values());
    }
  }
}
