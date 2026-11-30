import { EventType } from '../enums';
import { runWithInvocation } from '../aspect/invocation-context';
import { CONTROLLER_EVENTS_KEY, CONTROLLER_PARAMS_KEY, GUARDS_METADATA_KEY } from '../constants';
import type { ExecutionContext, ILogger, IPlatformDriver } from '../interfaces';
import { decodePlayerRefs, decodeRemotePlayerRefs } from '../player/player-entity-ref';
import { PlayerRegistry } from '../player/player-registry';
import { EventMetadata, Type, Unsubscribe } from '../types';
import { ControllerFlowHandler } from './controller-flow.handler';
import { collectHandlerMetadata } from './handler-metadata';

/**
 * Whether this transport is local-only, so a {@link PlayerEntityRef} on it was
 * minted by our own process rather than by a peer.
 *
 * `ON` is same-process `emit`, `ON_SERVER` is the server talking to its own
 * client. Everything else can carry a ref an attacker wrote by hand.
 *
 * This is a hint, not the whole defence: a driver may route a remotely
 * triggerable event through `on()`, so refs are additionally bound to the
 * reported sender whenever there is one.
 */
/** Keeps an unsubscribe handle when the driver returns one. */
function collect(into: Unsubscribe[], handle: void | Unsubscribe): void {
    if (typeof handle === 'function') {
        into.push(handle);
    }
}

function isLocalTransport(type: EventType): boolean {
    return type === EventType.ON || type === EventType.ON_SERVER;
}

/**
 * EventBinder attaches decorated controller events to the platform driver.
 *
 * @category Core
 * @public
 */
export class EventBinder {
    private readonly boundTransports = new Map<string, EventType>();

    constructor(
        private readonly platformDriver: IPlatformDriver,
        private readonly flowHandler: ControllerFlowHandler,
        private readonly playerRegistry?: PlayerRegistry,
    ) {}

    private get logger(): ILogger {
        return this.flowHandler.logger;
    }

    /**
     * Binds all controller event handlers for a given set of modules/controllers.
     * @param controllersWithInstances Array of [ControllerClass, controllerInstance]
     */
    public bindControllerEvents(controllersWithInstances: [Type, Record<string, unknown>][]): Unsubscribe[] {
        const unsubscribers: Unsubscribe[] = [];
        for (const [controllerType, controllerInstance] of controllersWithInstances) {
            const eventHandlers: EventMetadata[] = collectHandlerMetadata<EventMetadata>(controllerType, CONTROLLER_EVENTS_KEY);
            for (const handler of eventHandlers) {
                const params =
                    Reflect.getOwnMetadata(CONTROLLER_PARAMS_KEY, controllerType.prototype, handler.methodName) ?? [];
                handler.params = params;

                const guards =
                    Reflect.getOwnMetadata(GUARDS_METADATA_KEY, controllerType.prototype, handler.methodName) ?? [];
                handler.guards = guards;

                this.checkTransportCollision(handler, controllerType);

                const dispatcher = this.createDispatcher(controllerInstance, handler);

                switch (handler.type) {
                    case EventType.ON:
                        if (!this.platformDriver.on) {
                            this.warnUnsupported(handler.type);
                            break;
                        }
                        collect(unsubscribers, this.platformDriver.on(handler.name, dispatcher));
                        break;
                    case EventType.ON_CLIENT:
                        if (!this.platformDriver.onClient) {
                            this.warnUnsupported(handler.type);
                            break;
                        }
                        collect(unsubscribers, this.platformDriver.onClient(handler.name, dispatcher));
                        break;
                    case EventType.ON_SERVER:
                        if (!this.platformDriver.onServer) {
                            this.warnUnsupported(handler.type);
                            break;
                        }
                        collect(unsubscribers, this.platformDriver.onServer(handler.name, dispatcher));
                        break;
                    case EventType.ON_NUI:
                        if (!this.platformDriver.onNuiCallback) {
                            this.warnUnsupported(handler.type);
                            break;
                        }
                        collect(unsubscribers, this.platformDriver.onNuiCallback(handler.name, (payload) => dispatcher(payload)));
                        break;
                    default:
                        this.logger.warn(`[Aurora] Unknown event type "${handler.type}" for event "${handler.name}".`);
                }
            }
        }

        return unsubscribers;
    }

    /**
     * Warns when one event name is bound on more than one transport.
     *
     * On FiveM, net-safety is a property of the event *name*, not of the
     * listener: registering `@OnClient('x')` makes the name remotely
     * triggerable for the whole resource, so an `@On('x')` elsewhere becomes
     * reachable by any player even though it reads as a local-only handler.
     */
    private checkTransportCollision(handler: EventMetadata, controllerType: Type): void {
        const previous = this.boundTransports.get(handler.name);

        if (previous === undefined) {
            this.boundTransports.set(handler.name, handler.type);
            return;
        }

        if (previous === handler.type) {
            return;
        }

        const remote = isLocalTransport(previous) !== isLocalTransport(handler.type);
        if (remote) {
            this.logger.warn(
                `[Aurora] Event "${handler.name}" is bound as both "${previous}" and "${handler.type}" (${controllerType.name}.${handler.methodName}). On FiveM a name registered for a remote transport is remotely triggerable for the whole resource, so the local handler can be invoked by a client. Use distinct names.`,
            );
        }
    }

    private warnUnsupported(handlerType: EventType) {
        this.logger.warn(
            `[Aurora] Driver ${this.platformDriver.constructor.name} does not support event type "${handlerType}".`,
        );
    }

    /**
     * Creates a dispatcher for the event handler method (param injection).
     */
    private createDispatcher(
        instance: Record<string, unknown>,
        handler: EventMetadata,
    ): (...args: unknown[]) => Promise<void> {
        return async (...rawArgs: unknown[]) => {
            const capturedSource = this.platformDriver.getInvocationSource?.();
            try {
                const isClientEvent = handler.type === EventType.ON_CLIENT;
                // The driver, not the client, supplies the leading source on a client event.
                const source = isClientEvent
                    ? (capturedSource ?? (typeof rawArgs[0] === 'number' ? rawArgs[0] : undefined))
                    : capturedSource;
                const wrappedPlayer = source !== undefined ? this.playerRegistry?.get(source) : undefined;

                if (isClientEvent && !wrappedPlayer) {
                    this.logger.warn(
                        `[Aurora] Dropped "${handler.name}" from unregistered source ${String(source)}`,
                    );

                    return;
                }

                // A ref is only rehydrated when it provably belongs to the
                // caller: local transports with no sender, or a remote sender
                // naming itself. Anything else is stripped, never passed on.
                const payloadArgs = isClientEvent ? rawArgs.slice(1) : rawArgs;
                const decoded =
                    isLocalTransport(handler.type) && capturedSource === undefined
                        ? decodePlayerRefs(payloadArgs, this.playerRegistry)
                        : decodeRemotePlayerRefs(payloadArgs, this.playerRegistry, source);
                const args = isClientEvent ? [wrappedPlayer, ...decoded] : decoded;
                const contextPlayer = wrappedPlayer;

                const context: ExecutionContext = {
                    name: handler.name,
                    args,
                    payload: args,
                    player: contextPlayer,
                    ...(capturedSource !== undefined ? { source: capturedSource } : {}),
                    getClass: () => instance.constructor as Type,
                    getHandler: () => instance[handler.methodName] as Function,
                    getPlayer: () => contextPlayer,
                };

                const allowed = await this.flowHandler.canActivate(context);
                if (!allowed) {
                    this.logger.warn(`[Aurora] Access denied for event "${handler.name}"`);
                    return;
                }

                const methodArgs = this.flowHandler.createArgs(context, handler);
                await runWithInvocation(
                    { target: instance, methodName: handler.methodName, context, guardsChecked: true },
                    () => (instance[handler.methodName] as (...a: unknown[]) => Promise<void> | void)(...methodArgs),
                );
            } catch (error) {
                const source = (instance as { constructor: { name: string } }).constructor.name;
                const detail = error instanceof Error ? error.message : String(error);
                this.logger.error(`[Aurora] Error handling event "${handler.name}" on "${source}": ${detail}`);
            }
        };
    }
}
