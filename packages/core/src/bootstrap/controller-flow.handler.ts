import { EventMetadata, RpcMetadata, Type } from '../types';
import { ExecutionContext, Guard, ILogger, MethodParameter } from '../interfaces';
import { EventType, MethodParamType, RpcType } from '../enums';
import { GUARDS_METADATA_KEY, LOGGER_SERVICE } from '../constants';
import { Container } from '../di';
import { isPromiseLike } from '../utils';

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null;
}

/**
 * Number of arguments the transport prepends before the handler's own payload.
 * Only the client-event surfaces hand the player in slot 0; every other driver
 * callback delivers the payload at slot 0.
 */
function leadingArgCount(handler: EventMetadata | RpcMetadata): number {
    return handler.type === EventType.ON_CLIENT || handler.type === RpcType.ON_CLIENT ? 1 : 0;
}

/**
 * Some transports deliver an object payload pre-stringified.
 *
 * Only an object survives the round trip. A bare scalar is returned untouched,
 * because a client controls this string: parsing `"1337"` into a number or
 * `"true"` into a boolean would hand handlers a type they never asked for.
 */
function coercePayload(value: unknown): unknown {
    if (typeof value !== 'string') {
        return value;
    }

    try {
        const parsed: unknown = JSON.parse(value);

        return isRecord(parsed) ? parsed : value;
    } catch {
        return value;
    }
}

function resolveParam(param: MethodParameter, context: ExecutionContext, payloadArgs: readonly unknown[]): unknown {
    switch (param.type) {
        case MethodParamType.PLAYER:
            return param.data ? (context.player as Record<string, unknown> | undefined)?.[param.data] : context.player;

        case MethodParamType.SOURCE:
            return context.source;

        case MethodParamType.PAYLOAD: {
            const payload = coercePayload(payloadArgs[0]);

            if (!param.data) {
                return payload;
            }

            return isRecord(payload) ? payload[param.data] : undefined;
        }

        case MethodParamType.PARAM: {
            const payload = coercePayload(payloadArgs[0]);

            return isRecord(payload) ? payload[param.data as string] : undefined;
        }

        default:
            throw new Error(`Unknown parameter type ${(param as { type: string }).type}`);
    }
}

/**
 * Orchestrates the execution pipeline for controller/service methods:
 * - Resolves method parameters (via decorators)
 * - Executes guards if defined
 * - Invokes the decorated method on the instance
 */
export class ControllerFlowHandler {
    constructor(private readonly container: Container) {}

    public get logger(): ILogger {
        return this.container.has(LOGGER_SERVICE) ? this.container.resolve<ILogger>(LOGGER_SERVICE) : console;
    }

    /**
     * Maps the ExecutionContext to an array of arguments for the controller method.
     * @param context The current execution context containing raw arguments.
     * @param handler Metadata for the event handler including parameter definitions.
     * @returns An array of arguments to apply to the controller method.
     */
    public createArgs(context: ExecutionContext, handler: EventMetadata | RpcMetadata): unknown[] {
        if (!handler.params?.length) {
            return context.args;
        }

        const sorted: MethodParameter[] = [...handler.params].sort((a, b) => a.index - b.index);
        const decoratedIndices = new Set(sorted.map((p) => p.index));
        const highestDecoratedIndex = sorted[sorted.length - 1]!.index;

        const leading = leadingArgCount(handler);
        const payloadArgs = context.args.slice(leading);

        // @Payload()/@Param() both read the first payload argument, so it must
        // not also be handed to an undecorated parameter.
        const readsPayload = sorted.some((p) => p.type === MethodParamType.PAYLOAD || p.type === MethodParamType.PARAM);

        // The prepended player stays in the positional pool unless @Player() or
        // @Source() already delivers that identity, so `onFoo(player, @Payload() data)`
        // still binds its undecorated first parameter.
        const claimsPlayer = sorted.some(
            (p) => p.type === MethodParamType.PLAYER || p.type === MethodParamType.SOURCE,
        );
        const leadingPool = claimsPlayer ? [] : context.args.slice(0, leading);
        const positional = [...leadingPool, ...payloadArgs.slice(readsPayload ? 1 : 0)];

        const args: unknown[] = [];
        let next = 0;

        for (let index = 0; index <= highestDecoratedIndex; index++) {
            if (decoratedIndices.has(index)) {
                continue;
            }

            args[index] = positional[next++];
        }

        for (const param of sorted) {
            args[param.index] = resolveParam(param, context, payloadArgs);
        }

        while (next < positional.length) {
            args.push(positional[next++]);
        }

        return args;
    }

    public async canActivate(context: ExecutionContext): Promise<boolean> {
        const guards = this.collectGuards(context.getClass(), context.getHandler().name);

        return this.runGuards(guards, context);
    }

    /**
     * Resolves the guards protecting a single method, class-level guards first.
     *
     * @param targetClass The class declaring the method.
     * @param methodName The method to look up.
     */
    public collectGuards(targetClass: Type, methodName: string): Type<Guard>[] {
        const classGuards: Type<Guard>[] = Reflect.getMetadata(GUARDS_METADATA_KEY, targetClass) || [];
        const methodGuards: Type<Guard>[] =
            Reflect.getMetadata(GUARDS_METADATA_KEY, targetClass.prototype, methodName) || [];

        return [...classGuards, ...methodGuards];
    }

    /**
     * Runs guards in order, short-circuiting on the first denial.
     *
     * Stays synchronous while the guards do, so a synchronous guard on a
     * synchronous method does not force the call to become a promise.
     *
     * @param guards The guards to run.
     * @param context The context handed to each guard.
     * @returns `true` when every guard allowed the call.
     */
    public runGuards(guards: readonly Type<Guard>[], context: ExecutionContext): boolean | Promise<boolean> {
        for (let index = 0; index < guards.length; index++) {
            const guard = guards[index]!;
            const allowed = this.container.resolve<Guard>(guard).canActivate(context);

            if (isPromiseLike(allowed)) {
                return Promise.resolve(allowed).then((value) => {
                    if (!value) {
                        this.logDenial(guard, context);
                        return false;
                    }

                    return this.runGuards(guards.slice(index + 1), context);
                });
            }

            if (!allowed) {
                this.logDenial(guard, context);
                return false;
            }
        }

        return true;
    }

    public hasGuards(targetClass: Type): boolean {
        const proto = targetClass.prototype;
        const classGuards = Reflect.getMetadata(GUARDS_METADATA_KEY, targetClass) || [];

        if (classGuards.length) return true;

        return Object.getOwnPropertyNames(proto).some(
            (m) => m !== 'constructor' && (Reflect.getMetadata(GUARDS_METADATA_KEY, proto, m) || []).length > 0,
        );
    }

    private logDenial(guard: Type<Guard>, context: ExecutionContext): void {
        this.logger.debug(
            `[Aurora] Access denied by ${guard.name} on ${context.getClass().name}.${context.getHandler().name}`,
        );
    }
}
