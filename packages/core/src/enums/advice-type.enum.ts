/**
 * The kinds of advice an aspect can contribute to a join point.
 *
 * Ordered here the way they nest around the target method: `BEFORE` runs first,
 * `AROUND` surrounds the call, and the `AFTER_*` kinds observe its outcome.
 *
 * @public
 */
export enum AdviceType {
    /**
     * Runs before the method. Cannot change the arguments or the result, but a
     * throw from it aborts the call.
     */
    BEFORE = 'before',

    /**
     * Surrounds the method. Receives a join point whose `proceed()` invokes the
     * rest of the chain, so it can short-circuit, retry, or transform the result.
     */
    AROUND = 'around',

    /**
     * Runs after the method returns normally, receiving the returned value.
     * Observational: its own return value is ignored.
     */
    AFTER_RETURNING = 'afterReturning',

    /**
     * Runs when the method throws, receiving the error. The original error is
     * always rethrown afterwards.
     */
    AFTER_THROWING = 'afterThrowing',

    /**
     * Runs after the method settles, whether it returned or threw.
     */
    AFTER = 'after',
}
