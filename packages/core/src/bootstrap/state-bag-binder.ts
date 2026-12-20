import { CONTROLLER_STATE_BAGS_KEY } from '../constants';
import type { ILogger, IPlatformDriver } from '../interfaces';
import { StateBagMetadata, Type, Unsubscribe } from '../types';
import { formatError } from '../utils';
import { collectHandlerMetadata } from './handler-metadata';
import { createLoopDispatcher } from './loop-dispatcher';

/**
 * StateBagBinder registers decorated state bag handlers on the platform
 * driver. An `'own'` handler receives `(value)`, an `'any'` handler receives
 * `(bagName, key, value)`.
 *
 * @category Core
 * @public
 */
export class StateBagBinder {
    constructor(
        private readonly platformDriver: IPlatformDriver,
        private readonly logger: () => ILogger,
    ) {}

    /**
     * Binds all decorated state bag handlers for a given set of controllers.
     * @param controllers Array of [ControllerClass, controllerInstance]
     * @returns The handles that remove every bound handler.
     */
    public bindControllerStateBags(controllers: [Type, Record<string, unknown>][]): Unsubscribe[] {
        const unsubscribers: Unsubscribe[] = [];

        for (const [controllerType, controllerInstance] of controllers) {
            const handlers = collectHandlerMetadata<StateBagMetadata>(controllerType, CONTROLLER_STATE_BAGS_KEY);

            for (const handler of handlers) {
                const handle = this.register(controllerType, controllerInstance, handler);
                if (handle) {
                    unsubscribers.push(handle);
                }
            }
        }

        return unsubscribers;
    }

    private register(
        controllerType: Type,
        instance: Record<string, unknown>,
        handler: StateBagMetadata,
    ): Unsubscribe | undefined {
        const label = `State bag handler "${controllerType.name}.${handler.methodName}"`;

        if (!this.platformDriver.onStateBagChange) {
            this.logger().warn(
                `[Aurora] Driver ${this.platformDriver.constructor.name} does not support state bags, skipping ${label}.`,
            );

            return undefined;
        }

        const dispatch = createLoopDispatcher(instance, handler.methodName, label, this.logger);
        const forward =
            handler.scope === 'own'
                ? (_bagName: string, _key: string, value: unknown) => dispatch(value)
                : (bagName: string, key: string, value: unknown) => dispatch(bagName, key, value);

        try {
            return this.platformDriver.onStateBagChange(handler.key, handler.scope, forward);
        } catch (error) {
            this.logger().error(`[Aurora] Failed to bind ${label}: ${formatError(error)}`);

            return undefined;
        }
    }
}
