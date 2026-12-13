/** Joins the class names that are present; `false`, `null` and `undefined` are skipped. */
export function classNames(...parts: readonly (string | false | null | undefined)[]): string {
  return parts.filter((part): part is string => typeof part === 'string' && part !== '').join(' ');
}
