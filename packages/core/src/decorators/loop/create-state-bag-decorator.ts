import { CONTROLLER_STATE_BAGS_KEY } from '../../constants';
import { StateBagMetadata, StateBagScope } from '../../types';

/**
 * Factory for method decorators that run a controller method when a state bag key changes.
 *
 * @param scope Whether to watch the local player's own state bag or any entity's.
 * @returns A decorator factory taking the state bag key to watch.
 */
export function createStateBagDecorator(scope: StateBagScope): (key: string) => MethodDecorator {
    return (key: string): MethodDecorator => {
        return (target: object, methodKey: string | symbol) => {
            const existing: StateBagMetadata[] =
                Reflect.getOwnMetadata(CONTROLLER_STATE_BAGS_KEY, target.constructor) ?? [];

            const updated: StateBagMetadata[] = [
                ...existing,
                {
                    methodName: methodKey as string,
                    key,
                    scope,
                },
            ];

            Reflect.defineMetadata(CONTROLLER_STATE_BAGS_KEY, updated, target.constructor);
        };
    };
}
