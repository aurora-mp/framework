import { CONTROLLER_INTERVALS_KEY } from '../../constants';
import { IntervalMetadata, LoopOptions } from '../../types';
import { assertLoopOptions } from './loop-options';

/**
 * Runs the decorated controller method every `intervalMs` milliseconds.
 *
 * @param intervalMs Interval between runs, in milliseconds. Must be a finite number greater than zero.
 * @param options Optional loop name and auto-start behaviour.
 * @returns A method decorator that registers the method in the controller's interval metadata.
 *
 * @throws {Error} If `intervalMs` is not a finite positive number, or `autoStart` is `false` without a `name`.
 */
export function Every(intervalMs: number, options?: LoopOptions): MethodDecorator {
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
        throw new Error(`@Every requires a finite interval greater than zero, received ${intervalMs}.`);
    }

    assertLoopOptions('Every', options);

    return (target: object, methodKey: string | symbol) => {
        const existing: IntervalMetadata[] = Reflect.getOwnMetadata(CONTROLLER_INTERVALS_KEY, target.constructor) ?? [];

        const updated: IntervalMetadata[] = [
            ...existing,
            {
                methodName: methodKey as string,
                intervalMs,
                name: options?.name,
                autoStart: options?.autoStart ?? true,
            },
        ];

        Reflect.defineMetadata(CONTROLLER_INTERVALS_KEY, updated, target.constructor);
    };
}
