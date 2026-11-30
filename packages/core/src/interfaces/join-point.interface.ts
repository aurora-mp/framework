import { Type } from '../types';
import type { ExecutionContext } from './execution-context.interface';

/**
 * A single advised method call. Handed to every piece of advice and to every
 * {@link Interceptor} so they can inspect the call and, for around advice,
 * control whether and how it continues.
 *
 * @public
 */
export interface JoinPoint {
    /**
     * The instance the method is being called on.
     */
    readonly target: object;

    /**
     * The class declaring the method.
     */
    readonly targetClass: Type;

    /**
     * Convenience alias for `targetClass.name`.
     */
    readonly className: string;

    /**
     * The name of the method being called.
     */
    readonly methodName: string;

    /**
     * The current arguments. Reflects any replacement made by an outer
     * `proceed(...)` call.
     */
    readonly args: unknown[];

    /**
     * The execution context, when the call arrived through an event, RPC or
     * keybind dispatcher. Absent for plain service-to-service calls.
     */
    readonly context?: ExecutionContext;

    /**
     * Scratch space shared by every piece of advice applied to this one call,
     * and by nothing else. Use it to hand a value from `@Before` to an
     * `@After*` kind, such as a start time or a snapshot of the arguments taken
     * before the method could mutate them.
     *
     * Created on first access, so advice that never touches it costs nothing.
     * Two concurrent calls to the same method get two separate objects, so it
     * is safe under reentrancy where an aspect field would not be.
     */
    readonly state: Record<string, unknown>;

    /**
     * Continues the chain and ultimately invokes the target method.
     *
     * Available to around advice and interceptors only; the other advice kinds
     * throw if they call it, since their position in the chain is fixed.
     *
     * @param args Replacement arguments. Omit to proceed with the current ones.
     * @returns Whatever the rest of the chain returns — a value for a synchronous
     *          chain, a promise once anything in it is asynchronous.
     */
    proceed(...args: unknown[]): unknown;
}
