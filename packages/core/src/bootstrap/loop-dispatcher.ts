import type { ILogger } from '../interfaces';
import { formatError, isPromiseLike } from '../utils';

/**
 * Builds a dispatcher that calls a controller method directly on its instance.
 *
 * Ticks, intervals and state bag handlers have no caller, so no guards run.
 * A failure is logged once and then muted until the method succeeds again,
 * so a broken tick does not flood the console every frame. A returned promise
 * is handled the same way through its rejection.
 *
 * @param instance The controller instance owning the method.
 * @param methodName The method to call.
 * @param label Prefix for the failure log, e.g. `Tick "Class.method"`.
 * @param logger Resolves the logger at failure time.
 * @returns A function forwarding its arguments to the method.
 * @internal
 */
export function createLoopDispatcher(
    instance: Record<string, unknown>,
    methodName: string,
    label: string,
    logger: () => ILogger,
): (...args: unknown[]) => void {
    let failing = false;

    const succeed = (): void => {
        failing = false;
    };

    const fail = (error: unknown): void => {
        if (failing) {
            return;
        }

        failing = true;
        logger().error(`[Aurora] ${label} failed: ${formatError(error)}`);
    };

    return (...args: unknown[]) => {
        try {
            const result: unknown = (instance[methodName] as (...params: unknown[]) => unknown).apply(instance, args);

            if (isPromiseLike(result)) {
                result.then(succeed, fail);

                return;
            }

            succeed();
        } catch (error) {
            fail(error);
        }
    };
}
