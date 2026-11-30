import { CONTROLLER_KEYBINDS_KEY } from '../constants';
import { runWithInvocation } from '../aspect/invocation-context';
import type { ExecutionContext, ILogger, IPlatformDriver } from '../interfaces';
import { KeybindMetadata, Type, Unsubscribe } from '../types';
import { formatError } from '../utils';
import { ControllerFlowHandler } from './controller-flow.handler';
import { collectHandlerMetadata } from './handler-metadata';

/**
 * KeybindBinder registers decorated controller keybinds on the platform driver.
 *
 * @category Core
 * @public
 */
export class KeybindBinder {
    private readonly registered = new Set<string>();

    constructor(
        private readonly platformDriver: IPlatformDriver,
        private readonly flowHandler: ControllerFlowHandler,
    ) {}

    private get logger(): ILogger {
        return this.flowHandler.logger;
    }

    /**
     * Binds all decorated keybinds for a given set of modules/controllers.
     * @param controllers Array of [ControllerClass, controllerInstance]
     */
    public bindControllerKeybinds(controllers: [Type, Record<string, unknown>][]): Unsubscribe[] {
        const unsubscribers: Unsubscribe[] = [];
        for (const [controllerType, controllerInstance] of controllers) {
            const keybinds: KeybindMetadata[] = collectHandlerMetadata<KeybindMetadata>(controllerType, CONTROLLER_KEYBINDS_KEY);

            for (const keybind of keybinds) {
                const handle = this.register(controllerInstance, keybind);
                if (typeof handle === 'function') {
                    unsubscribers.push(handle);
                }
            }
        }

        return unsubscribers;
    }

    private register(instance: Record<string, unknown>, keybind: KeybindMetadata): void | Unsubscribe {
        if (!this.platformDriver.registerKeybind) {
            this.logger.warn(`[Aurora] Driver ${this.platformDriver.constructor.name} does not support keybinds.`);
            return;
        }

        if (this.registered.has(keybind.command)) {
            this.logger.warn(`[Aurora] Keybind "${keybind.command}" is already registered, skipping.`);
            return;
        }

        try {
            const handle = this.platformDriver.registerKeybind({
                command: keybind.command,
                description: keybind.description,
                key: keybind.key,
                ...(keybind.mapper !== undefined ? { mapper: keybind.mapper } : {}),
                onPressed: this.createDispatcher(instance, keybind),
            });

            this.registered.add(keybind.command);

            return handle;
        } catch (error) {
            this.logger.error(`[Aurora] Failed to register keybind "${keybind.command}": ${formatError(error)}`);
        }
    }

    /**
     * Creates the press handler for a keybind method (guards + error isolation).
     */
    private createDispatcher(instance: Record<string, unknown>, keybind: KeybindMetadata): () => void {
        return () => {
            void this.dispatch(instance, keybind);
        };
    }

    private async dispatch(instance: Record<string, unknown>, keybind: KeybindMetadata): Promise<void> {
        try {
            const context: ExecutionContext = {
                name: keybind.command,
                args: [],
                getClass: () => instance.constructor as Type,
                getHandler: () => instance[keybind.methodName] as Function,
                getPlayer: () => undefined,
            };

            const allowed = await this.flowHandler.canActivate(context);
            if (!allowed) {
                this.logger.warn(`[Aurora] Access denied for keybind "${keybind.command}"`);
                return;
            }

            await runWithInvocation(
                { target: instance, methodName: keybind.methodName, context, guardsChecked: true },
                () => (instance[keybind.methodName] as () => Promise<void> | void)(),
            );
        } catch (error) {
            const source = (instance as { constructor: { name: string } }).constructor.name;
            this.logger.error(
                `[Aurora] Error handling keybind "${keybind.command}" on "${source}": ${formatError(error)}`,
            );
        }
    }
}
