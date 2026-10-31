import type { ExecutionContext } from '../interfaces';

/**
 * Information a dispatcher hands to the weaver for the call it is about to make.
 *
 * @public
 */
export interface PendingInvocation {
    /**
     * The instance the dispatcher is about to call. The woven wrapper must
     * ignore a pending invocation whose target is not itself.
     */
    target: object;

    /**
     * The method the dispatcher is about to call, matched alongside `target`.
     */
    methodName: string;

    /**
     * The context the dispatcher already built for this call.
     */
    context: ExecutionContext;

    /**
     * Whether the dispatcher has already run the handler's guards, so the woven
     * chain must not run them a second time.
     */
    guardsChecked: boolean;
}

let pending: PendingInvocation | undefined;

/**
 * Invokes `fn` with a pending invocation available to the woven wrapper.
 *
 * The handoff is a module-level slot rather than an async-local store because
 * no async-local facility exists on every platform the framework targets.
 *
 * The slot is addressed to one `target`/`methodName` pair and every reader must
 * check it matches before trusting it. Without that check an unwoven handler
 * would leave the slot set while it ran, and the first woven method it called
 * would inherit `guardsChecked: true` and skip its own guards.
 *
 * @param invocation The context and guard state for the call.
 * @param fn The call to make.
 * @returns Whatever `fn` returns.
 * @public
 */
export function runWithInvocation<T>(invocation: PendingInvocation, fn: () => T): T {
    pending = invocation;

    try {
        return fn();
    } finally {
        pending = undefined;
    }
}

/**
 * Takes the pending invocation, if any, and clears the slot so a nested call
 * from inside the advised method does not inherit it.
 *
 * @public
 */
export function consumePendingInvocation(): PendingInvocation | undefined {
    const invocation = pending;
    pending = undefined;

    return invocation;
}
