import { RpcType } from '../enums';
import { runWithInvocation } from '../aspect/invocation-context';
import { CONTROLLER_PARAMS_KEY, CONTROLLER_RPCS_KEY, GUARDS_METADATA_KEY } from '../constants';
import { RpcError } from '../errors/rpc-error';
import { RpcErrorCode } from '../rpc/rpc-codes';
import type { ExecutionContext, ILogger, IPlatformDriver } from '../interfaces';
import { PlayerRegistry } from '../player/player-registry';
import { RpcMetadata, Type, Unsubscribe } from '../types';
import { ControllerFlowHandler } from './controller-flow.handler';
import { collectHandlerMetadata } from './handler-metadata';

/** Keeps an unsubscribe handle when the driver returns one. */
function collect(into: Unsubscribe[], handle: void | Unsubscribe): void {
    if (typeof handle === 'function') {
        into.push(handle);
    }
}

export class RpcBinder {
    private readonly bound = new Set<string>();

    constructor(
        private readonly platformDriver: IPlatformDriver,
        private readonly flowHandler: ControllerFlowHandler,
        private readonly playerRegistry?: PlayerRegistry,
    ) {}

    private get logger(): ILogger {
        return this.flowHandler.logger;
    }

    public bindControllerRpcs(controllers: [Type, Record<string, unknown>][]): Unsubscribe[] {
        const unsubscribers: Unsubscribe[] = [];
        for (const [controllerType, controllerInstance] of controllers) {
            const rpcs: RpcMetadata[] = collectHandlerMetadata<RpcMetadata>(controllerType, CONTROLLER_RPCS_KEY);
            for (const rpc of rpcs) {
                const params =
                    Reflect.getOwnMetadata(CONTROLLER_PARAMS_KEY, controllerType.prototype, rpc.methodName) || [];
                rpc.params = params;

                const guards =
                    Reflect.getOwnMetadata(GUARDS_METADATA_KEY, controllerType.prototype, rpc.methodName) ?? [];
                rpc.guards = guards;

                if (this.bound.has(rpc.name)) {
                    // Two responders on one request id: whichever answers first
                    // wins and the other's result is silently discarded.
                    this.logger.warn(
                        `[Aurora] RPC "${rpc.name}" is already bound; skipping ${controllerType.name}.${rpc.methodName}.`,
                    );
                    continue;
                }
                this.bound.add(rpc.name);

                const dispatcher = this.createDispatcher(controllerInstance, rpc);

                switch (rpc.type) {
                    case RpcType.ON_CLIENT:
                        if (!this.platformDriver.onRpcServer) {
                            this.warnUnsupported(rpc.type);
                            break;
                        }
                        collect(unsubscribers, this.platformDriver.onRpcServer(rpc.name, dispatcher));
                        break;
                    case RpcType.ON_SERVER:
                        if (!this.platformDriver.onRpcClient) {
                            this.warnUnsupported(rpc.type);
                            break;
                        }
                        collect(unsubscribers, this.platformDriver.onRpcClient(rpc.name, dispatcher));
                        break;
                    case RpcType.ON_NUI:
                        if (!this.platformDriver.onNuiCallback) {
                            this.warnUnsupported(rpc.type);
                            break;
                        }
                        collect(unsubscribers, this.platformDriver.onNuiCallback(rpc.name, (payload) => dispatcher(payload)));
                        break;
                    default:
                        this.logger.warn(`[Aurora] Unknown RPC type "${rpc.type}" for RPC "${rpc.name}".`);
                }
            }
        }

        return unsubscribers;
    }

    private warnUnsupported(rpcType: RpcType) {
        this.logger.warn(
            `[Aurora] Driver ${this.platformDriver.constructor.name} does not support RPC type "${rpcType}".`,
        );
    }

    private createDispatcher(
        instance: Record<string, unknown>,
        rpc: RpcMetadata,
    ): (...args: unknown[]) => Promise<unknown> {
        return async (...args: unknown[]) => {
            const capturedSource = this.platformDriver.getInvocationSource?.();
            const wrappedPlayer = capturedSource !== undefined ? this.playerRegistry?.get(capturedSource) : undefined;
            const isClientRpc = rpc.type === RpcType.ON_CLIENT;

            // Never fall back to args[0]: on an inbound client RPC that is the
            // caller's own first argument, and guards reading context.getPlayer()
            // would be authorising against a value the client chose.
            if (isClientRpc && !wrappedPlayer) {
                this.logger.warn(`[Aurora] Rejected RPC "${rpc.name}" from unregistered source ${String(capturedSource)}`);

                throw new RpcError(`Unknown caller for RPC "${rpc.name}"`, RpcErrorCode.FORBIDDEN);
            }

            const player = isClientRpc ? wrappedPlayer : undefined;

            const context: ExecutionContext = {
                name: rpc.name,
                args,
                payload: args,
                player,
                ...(capturedSource !== undefined ? { source: capturedSource } : {}),
                getClass: () => instance.constructor as Type,
                getHandler: () => instance[rpc.methodName] as Function,
                getPlayer: () => player,
            };

            const allowed = await this.flowHandler.canActivate(context);
            if (!allowed) {
                this.logger.warn(`[Aurora] Access denied for RPC "${rpc.name}"`);
                throw new RpcError(`Access denied for RPC "${rpc.name}"`, RpcErrorCode.FORBIDDEN);
            }

            const rpcArgs = rpc.type === RpcType.ON_CLIENT ? [player, ...args] : args;
            const methodArgs = this.flowHandler.createArgs({ ...context, args: rpcArgs, payload: rpcArgs }, rpc);

            return await runWithInvocation(
                { target: instance, methodName: rpc.methodName, context, guardsChecked: true },
                () => (instance[rpc.methodName] as (...a: any[]) => any)(...methodArgs),
            );
        };
    }
}
