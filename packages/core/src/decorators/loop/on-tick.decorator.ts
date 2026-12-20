import { CONTROLLER_TICKS_KEY } from '../../constants';
import { LoopOptions, TickMetadata } from '../../types';
import { assertLoopOptions } from './loop-options';

/**
 * Runs the decorated controller method on every platform tick.
 *
 * @param options Optional loop name and auto-start behaviour.
 * @returns A method decorator that registers the method in the controller's tick metadata.
 *
 * @throws {Error} If `autoStart` is `false` without a `name`.
 */
export function OnTick(options?: LoopOptions): MethodDecorator {
    assertLoopOptions('OnTick', options);

    return (target: object, methodKey: string | symbol) => {
        const existing: TickMetadata[] = Reflect.getOwnMetadata(CONTROLLER_TICKS_KEY, target.constructor) ?? [];

        const updated: TickMetadata[] = [
            ...existing,
            {
                methodName: methodKey as string,
                name: options?.name,
                autoStart: options?.autoStart ?? true,
            },
        ];

        Reflect.defineMetadata(CONTROLLER_TICKS_KEY, updated, target.constructor);
    };
}
