/**
 * Configuration options for an advice decorator, passed after its pointcut.
 *
 * @public
 */
export interface AdviceOptions {
    /**
     * Detaches the advice from the call it observes. The chain fires it and
     * moves on without waiting: a promise it returns is never awaited, and an
     * error it throws or rejects with is reported rather than propagated.
     *
     * This is what makes `async` observational advice safe on a synchronous
     * method. Without it, async advice turns the advised method into a
     * promise-returning one for every caller.
     *
     * Not valid on `@Around`, whose whole purpose is to decide the outcome.
     * Defaults to `false`.
     */
    detached?: boolean;
}
