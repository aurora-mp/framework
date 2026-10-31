/**
 * Narrows a value to a thenable without assuming it is a native `Promise`.
 *
 * Used by the advice chain to decide whether a step settled synchronously, so
 * synchronous calls stay synchronous instead of being lifted into a promise.
 *
 * @internal
 */
export function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
    return typeof (value as PromiseLike<unknown> | undefined)?.then === 'function';
}
