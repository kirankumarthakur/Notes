/**
 * Called before each method call on an intercepted port. Throw (or reject) to make the call
 * fail without reaching the real implementation; do part of the work on the real object first
 * to simulate a failure half-way.
 */
export type CallInterceptor = (
  methodName: string,
  parameters: readonly unknown[],
) => void | Promise<void>;

/**
 * Wraps a port (a file system, a journal) so that a test can observe every call and inject
 * faults. Every method of `target` must be asynchronous, as the ports' are: the wrapper awaits
 * the interceptor before calling through.
 */
export function interceptCalls<Target extends object>(
  target: Target,
  interceptor: CallInterceptor,
): Target {
  return new Proxy(target, {
    get(inner, property) {
      const member: unknown = Reflect.get(inner, property, inner);
      if (typeof member !== 'function' || typeof property !== 'string') {
        return member;
      }
      return async (...parameters: unknown[]): Promise<unknown> => {
        await interceptor(property, parameters);
        return Reflect.apply(member, inner, parameters) as unknown;
      };
    },
  });
}
