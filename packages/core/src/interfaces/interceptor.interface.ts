import type { JoinPoint } from './join-point.interface';

/**
 * Wraps a method call that was explicitly opted in with `@UseInterceptors()`.
 *
 * An interceptor is around advice attached by name rather than matched by a
 * pointcut: it must call `joinPoint.proceed()` to let the call through, and
 * whatever it returns becomes the result of the call.
 *
 * @public
 */
export interface Interceptor {
    /**
     * @param joinPoint The call being intercepted.
     * @returns The result of the call, usually `joinPoint.proceed()` or a value
     *          derived from it.
     */
    intercept(joinPoint: JoinPoint): unknown;
}
