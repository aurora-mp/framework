import { createStateBagDecorator } from '@aurora-mp/core';

/**
 * Runs the method when a key of any entity's state bag changes.
 * The method receives the bag name, the key and the new value.
 *
 * @param key - State bag key to watch.
 * @returns A method decorator that registers the handler as a state bag listener.
 */
export function OnAnyState(key: string): MethodDecorator {
    return createStateBagDecorator('any')(key);
}
