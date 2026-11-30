import { AdviceType } from '../enums';
import type { ExecutionContext, JoinPoint } from '../interfaces';
import { Type } from '../types';
import { isPromiseLike } from '../utils';

/**
 * Mutable state shared by every link of the chain for a single method call.
 *
 * @public
 */
export interface Invocation {
    readonly target: object;
    readonly targetClass: Type;
    readonly className: string;
    readonly methodName: string;
    args: unknown[];
    readonly context?: ExecutionContext;
    readonly guardsChecked: boolean;

    /**
     * Backing store for {@link JoinPoint.state}, created on first access.
     */
    state?: Record<string, unknown>;
}

/**
 * One step of a woven call: takes the invocation and returns the result, either
 * directly or as a promise.
 *
 * @public
 */
export type AdviceStage = (invocation: Invocation) => unknown;

/**
 * A single piece of advice, normalised so the chain builder does not care
 * whether it came from an aspect or from `@UseInterceptors()`.
 *
 * @public
 */
export interface AdviceLink {
    readonly type: AdviceType;

    /**
     * Human-readable origin, used when reporting an error thrown by the advice.
     */
    readonly label: string;

    /**
     * Whether the chain should fire this advice and move on without waiting for
     * it or letting it fail the call. Never set on `@Around`.
     */
    readonly detached?: boolean;

    /**
     * Whether the advice method was declared `async`, used to warn when it
     * would silently lift a synchronous target into a promise. Unknown for
     * interceptors, which are resolved lazily on first call.
     */
    readonly isAsync?: boolean;

    /**
     * @param joinPoint The call being advised.
     * @param extra The returned value for `AFTER_RETURNING`, the error for
     *              `AFTER_THROWING`, unused otherwise.
     */
    invoke(joinPoint: JoinPoint, extra?: unknown): unknown;
}

/**
 * Reports an error thrown by observational advice, which must never replace the
 * outcome of the advised call.
 *
 * @public
 */
export type AdviceErrorHandler = (link: AdviceLink, error: unknown) => void;

let adviceDepth = 0;

/**
 * Whether the current synchronous call stack is already inside an advice body.
 *
 * A woven method reached from inside advice runs unadvised. Without this an
 * aspect that touches one of its own dependencies — the logger, in the shape
 * the docs recommend — re-enters its own advice and recurses until the stack
 * overflows.
 *
 * Only the synchronous portion of an advice body is covered: once the advice
 * awaits, later calls are advised normally, because suppressing them would mean
 * silently dropping advice from unrelated interleaved work.
 *
 * @public
 */
export function isExecutingAdvice(): boolean {
    return adviceDepth > 0;
}

function invokeAdvice(link: AdviceLink, joinPoint: JoinPoint, extra?: unknown): unknown {
    adviceDepth++;

    try {
        return link.invoke(joinPoint, extra);
    } finally {
        adviceDepth--;
    }
}

function denyProceed(): never {
    throw new Error('[Aurora] proceed() is only available to @Around advice and interceptors.');
}

function createJoinPoint(invocation: Invocation, proceed: (...args: unknown[]) => unknown): JoinPoint {
    return {
        target: invocation.target,
        targetClass: invocation.targetClass,
        className: invocation.className,
        methodName: invocation.methodName,
        get args(): unknown[] {
            return invocation.args;
        },
        ...(invocation.context ? { context: invocation.context } : {}),
        get state(): Record<string, unknown> {
            invocation.state ??= {};

            return invocation.state;
        },
        proceed,
    };
}

function observe(link: AdviceLink, invocation: Invocation, extra: unknown, onAdviceError: AdviceErrorHandler): unknown {
    try {
        return invokeAdvice(link, createJoinPoint(invocation, denyProceed), extra);
    } catch (error) {
        onAdviceError(link, error);
        return undefined;
    }
}

/**
 * Drains a detached advice's promise so a rejection is reported instead of
 * going unhandled, without the caller ever waiting on it.
 */
function settleDetached(link: AdviceLink, outcome: unknown, onAdviceError: AdviceErrorHandler): void {
    if (!isPromiseLike(outcome)) {
        return;
    }

    void Promise.resolve(outcome).catch((error: unknown) => onAdviceError(link, error));
}

function wrapBefore(link: AdviceLink, next: AdviceStage, onAdviceError: AdviceErrorHandler): AdviceStage {
    if (link.detached) {
        return (invocation) => {
            settleDetached(link, observe(link, invocation, undefined, onAdviceError), onAdviceError);

            return next(invocation);
        };
    }

    return (invocation) => {
        const outcome = invokeAdvice(link, createJoinPoint(invocation, denyProceed));

        if (isPromiseLike(outcome)) {
            return outcome.then(() => next(invocation));
        }

        return next(invocation);
    };
}

function wrapAround(link: AdviceLink, next: AdviceStage, onAdviceError: AdviceErrorHandler): AdviceStage {
    return (invocation) => {
        let proceeded: unknown;

        const joinPoint = createJoinPoint(invocation, (...args: unknown[]) => {
            if (args.length) {
                invocation.args = args;
            }

            proceeded = next(invocation);

            return proceeded;
        });

        const outcome = invokeAdvice(link, joinPoint);

        // Proceeding and then returning something else detaches the call from
        // its result: the caller sees a non-promise and the rejection surfaces
        // as unhandled. Skipping proceed() altogether stays legal, and around
        // advice still owns the return value, so this only reports.
        if (isPromiseLike(proceeded) && !isPromiseLike(outcome)) {
            onAdviceError(link, new Error('around advice discarded the promise returned by proceed()'));

            void Promise.resolve(proceeded).catch((error: unknown) => onAdviceError(link, error));
        }

        return outcome;
    };
}

function settleAfterReturning(
    link: AdviceLink,
    invocation: Invocation,
    value: unknown,
    onAdviceError: AdviceErrorHandler,
): unknown {
    const outcome = observe(link, invocation, value, onAdviceError);

    if (link.detached) {
        settleDetached(link, outcome, onAdviceError);

        return value;
    }

    if (isPromiseLike(outcome)) {
        return outcome.then(
            () => value,
            (error: unknown) => {
                onAdviceError(link, error);
                return value;
            },
        );
    }

    return value;
}

function wrapAfterReturning(link: AdviceLink, next: AdviceStage, onAdviceError: AdviceErrorHandler): AdviceStage {
    return (invocation) => {
        const result = next(invocation);

        if (isPromiseLike(result)) {
            return result.then((value: unknown) => settleAfterReturning(link, invocation, value, onAdviceError));
        }

        return settleAfterReturning(link, invocation, result, onAdviceError);
    };
}

function settleAfterThrowing(
    link: AdviceLink,
    invocation: Invocation,
    error: unknown,
    onAdviceError: AdviceErrorHandler,
): unknown {
    const outcome = observe(link, invocation, error, onAdviceError);

    if (link.detached) {
        settleDetached(link, outcome, onAdviceError);

        throw error;
    }

    if (isPromiseLike(outcome)) {
        return outcome.then(
            () => {
                throw error;
            },
            (adviceError: unknown) => {
                onAdviceError(link, adviceError);
                throw error;
            },
        );
    }

    throw error;
}

function wrapAfterThrowing(link: AdviceLink, next: AdviceStage, onAdviceError: AdviceErrorHandler): AdviceStage {
    return (invocation) => {
        try {
            const result = next(invocation);

            if (isPromiseLike(result)) {
                return result.then(undefined, (error: unknown) =>
                    settleAfterThrowing(link, invocation, error, onAdviceError),
                );
            }

            return result;
        } catch (error) {
            return settleAfterThrowing(link, invocation, error, onAdviceError);
        }
    };
}

function settleAfter(
    link: AdviceLink,
    invocation: Invocation,
    onAdviceError: AdviceErrorHandler,
    settle: () => unknown,
): unknown {
    const outcome = observe(link, invocation, undefined, onAdviceError);

    if (link.detached) {
        settleDetached(link, outcome, onAdviceError);

        return settle();
    }

    if (isPromiseLike(outcome)) {
        return outcome.then(settle, (error: unknown) => {
            onAdviceError(link, error);
            return settle();
        });
    }

    return settle();
}

function wrapAfter(link: AdviceLink, next: AdviceStage, onAdviceError: AdviceErrorHandler): AdviceStage {
    return (invocation) => {
        try {
            const result = next(invocation);

            if (isPromiseLike(result)) {
                return result.then(
                    (value: unknown) => settleAfter(link, invocation, onAdviceError, () => value),
                    (error: unknown) =>
                        settleAfter(link, invocation, onAdviceError, () => {
                            throw error;
                        }),
                );
            }

            return settleAfter(link, invocation, onAdviceError, () => result);
        } catch (error) {
            return settleAfter(link, invocation, onAdviceError, () => {
                throw error;
            });
        }
    };
}

function wrapLink(link: AdviceLink, next: AdviceStage, onAdviceError: AdviceErrorHandler): AdviceStage {
    switch (link.type) {
        case AdviceType.BEFORE:
            return wrapBefore(link, next, onAdviceError);

        case AdviceType.AROUND:
            return wrapAround(link, next, onAdviceError);

        case AdviceType.AFTER_RETURNING:
            return wrapAfterReturning(link, next, onAdviceError);

        case AdviceType.AFTER_THROWING:
            return wrapAfterThrowing(link, next, onAdviceError);

        case AdviceType.AFTER:
            return wrapAfter(link, next, onAdviceError);

        default:
            return next;
    }
}

/**
 * Folds a sorted list of advice around the target call.
 *
 * Each link checks whether the step below it settled synchronously and only
 * goes asynchronous when it has to, so advising a synchronous method with
 * synchronous advice leaves it synchronous and allocates no promises.
 *
 * @param links Advice to apply, outermost first.
 * @param target The stage that invokes the real method.
 * @param onAdviceError Reporter for errors thrown by observational advice.
 * @returns The outermost stage of the woven chain.
 * @public
 */
export function buildAdviceChain(
    links: readonly AdviceLink[],
    target: AdviceStage,
    onAdviceError: AdviceErrorHandler,
): AdviceStage {
    let stage = target;

    for (let index = links.length - 1; index >= 0; index--) {
        stage = wrapLink(links[index]!, stage, onAdviceError);
    }

    return stage;
}
