/**
 * Whether a function was declared `async`, and therefore always returns a
 * promise.
 *
 * Only native async functions are recognised: a plain function that happens to
 * return a promise is indistinguishable from one that does not until it runs.
 *
 * @internal
 */
export function isAsyncFunction(value: Function): boolean {
    return value.constructor?.name === 'AsyncFunction';
}
