import {
    ASPECT_METADATA_KEY,
    INTERCEPTORS_METADATA_KEY,
    LOGGER_SERVICE,
    PROTOTYPE_CHAIN_ROOT,
    WOVEN_INSTANCE_KEY,
} from '../constants';
import {
    AdviceErrorHandler,
    AdviceLink,
    AdviceStage,
    AspectRegistry,
    Invocation,
    buildAdviceChain,
    consumePendingInvocation,
} from '../aspect';
import { AdviceType } from '../enums';
import { Container } from '../di';
import type { ExecutionContext, Guard, ILogger, Interceptor } from '../interfaces';
import { PointcutTarget, Type } from '../types';
import { formatError, isPromiseLike } from '../utils';
import { ControllerFlowHandler } from './controller-flow.handler';

function collectMethods(targetClass: Type): Map<string, Function> {
    const methods = new Map<string, Function>();
    let proto: object | null = targetClass.prototype as object | null;

    while (proto && proto !== PROTOTYPE_CHAIN_ROOT) {
        for (const name of Object.getOwnPropertyNames(proto)) {
            if (name === 'constructor' || methods.has(name)) {
                continue;
            }

            // Read the descriptor rather than the value so accessor properties
            // are skipped instead of being invoked just to probe their type.
            const descriptor = Object.getOwnPropertyDescriptor(proto, name);
            if (typeof descriptor?.value !== 'function') {
                continue;
            }

            methods.set(name, descriptor.value as Function);
        }

        proto = Object.getPrototypeOf(proto) as object | null;
    }

    return methods;
}

function collectInterceptors(targetClass: Type, methodName: string): Type<Interceptor>[] {
    const classInterceptors: Type<Interceptor>[] = Reflect.getMetadata(INTERCEPTORS_METADATA_KEY, targetClass) || [];
    const methodInterceptors: Type<Interceptor>[] =
        Reflect.getMetadata(INTERCEPTORS_METADATA_KEY, targetClass.prototype, methodName) || [];

    return [...classInterceptors, ...methodInterceptors];
}

function createSyntheticContext(invocation: Invocation): ExecutionContext {
    const { args, targetClass, methodName } = invocation;

    return {
        name: `${targetClass.name}.${methodName}`,
        args,
        payload: args[1] ?? args[0],
        player: args[0],
        getClass: () => targetClass,
        getHandler: () => (targetClass.prototype as Record<string, Function>)[methodName]!,
        getPlayer: () => args[0],
    };
}

/**
 * Weaves guards, aspect advice and interceptors into the methods of instances
 * built by the DI container.
 *
 * Weaving replaces matched methods with own properties on the instance, so the
 * object identity every collaborator already holds keeps working and methods
 * nothing applies to are left untouched at zero cost.
 *
 * @category Core
 * @public
 */
export class AspectWeaver {
    private readonly registry = new AspectRegistry();
    private readonly deferred: Array<[object, Type]> = [];
    private armed = false;

    constructor(
        private readonly container: Container,
        private readonly flowHandler: ControllerFlowHandler,
    ) {}

    public get logger(): ILogger {
        return this.container.has(LOGGER_SERVICE) ? this.container.resolve<ILogger>(LOGGER_SERVICE) : console;
    }

    /**
     * Indexes an instantiated aspect so its advice participates in weaving.
     *
     * @param type The aspect class.
     * @param instance The resolved aspect instance.
     */
    public registerAspect(type: Type, instance: object): void {
        this.registry.register(type, instance);
    }

    /**
     * Enables weaving once every aspect has been registered, then weaves the
     * instances created before that point.
     *
     * Deferring until all aspects are known is what lets an aspect advise a
     * provider that was itself instantiated earlier in the bootstrap.
     */
    public arm(): void {
        if (this.armed) {
            return;
        }

        this.armed = true;

        for (const [instance, targetClass] of this.deferred.splice(0)) {
            this.weave(instance, targetClass);
        }
    }

    /**
     * Weaves one instance in place, or queues it when the weaver is not armed.
     *
     * Idempotent: an instance is only ever woven once.
     *
     * @param instance The instance to weave.
     * @param targetClass The class the instance was built from.
     * @returns The same instance, for call-site convenience.
     */
    public weave<T extends object>(instance: T, targetClass: Type): T {
        if (!this.armed) {
            this.deferred.push([instance, targetClass]);
            return instance;
        }

        if (Reflect.get(instance, WOVEN_INSTANCE_KEY) === true) {
            return instance;
        }

        Object.defineProperty(instance, WOVEN_INSTANCE_KEY, { value: true, enumerable: false });

        if (Reflect.getMetadata(ASPECT_METADATA_KEY, targetClass)) {
            return instance;
        }

        for (const [methodName, method] of collectMethods(targetClass)) {
            const woven = this.weaveMethod(instance, targetClass, methodName, method);

            if (!woven) {
                continue;
            }

            // Dispatchers identify a handler through `context.getHandler().name`,
            // so the wrapper has to answer to the name it replaced.
            Object.defineProperty(woven, 'name', { value: methodName, configurable: true });

            Object.defineProperty(instance, methodName, {
                value: woven,
                writable: true,
                configurable: true,
                enumerable: false,
            });
        }

        return instance;
    }

    private weaveMethod(
        instance: object,
        targetClass: Type,
        methodName: string,
        method: Function,
    ): ((...args: unknown[]) => unknown) | undefined {
        const pointcutTarget: PointcutTarget = { targetClass, className: targetClass.name, methodName, method };

        const guards = this.flowHandler.collectGuards(targetClass, methodName);
        const interceptors = collectInterceptors(targetClass, methodName);
        const advice = this.registry.collect(pointcutTarget);

        if (!guards.length && !interceptors.length && !advice.length) {
            return undefined;
        }

        const links: AdviceLink[] = [...advice, ...interceptors.map((type) => this.createInterceptorLink(type))];
        const invokeTarget: AdviceStage = (invocation) => method.apply(instance, invocation.args);

        let stage = buildAdviceChain(links, invokeTarget, this.createAdviceErrorHandler(targetClass, methodName));

        if (guards.length) {
            stage = this.wrapWithGuards(guards, stage);
        }

        return (...args: unknown[]) => {
            const pending = consumePendingInvocation();

            // Only trust a pending invocation addressed to this exact method.
            // An unwoven handler leaves the slot set for the duration of its
            // body, so anything it calls would otherwise inherit the
            // dispatcher's `guardsChecked` and skip its own guards.
            const dispatched =
                pending && pending.target === instance && pending.methodName === methodName ? pending : undefined;

            const invocation: Invocation = {
                target: instance,
                targetClass,
                className: targetClass.name,
                methodName,
                args,
                ...(dispatched ? { context: dispatched.context } : {}),
                guardsChecked: dispatched?.guardsChecked === true,
            };

            return stage(invocation);
        };
    }

    private wrapWithGuards(guards: readonly Type<Guard>[], next: AdviceStage): AdviceStage {
        return (invocation) => {
            if (invocation.guardsChecked) {
                return next(invocation);
            }

            const context = invocation.context ?? createSyntheticContext(invocation);
            const allowed = this.flowHandler.runGuards(guards, context);

            if (isPromiseLike(allowed)) {
                return allowed.then((value) => (value ? next(invocation) : this.denied(context)));
            }

            return allowed ? next(invocation) : this.denied(context);
        };
    }

    private denied(context: ExecutionContext): undefined {
        this.logger.warn(`[AspectWeaver] Access denied to ${context.name}`);

        return undefined;
    }

    private createInterceptorLink(type: Type<Interceptor>): AdviceLink {
        return {
            type: AdviceType.AROUND,
            label: type.name,
            // Resolved on first call, not at weave time: interceptors may be
            // declared in a module that is instantiated after this target.
            invoke: (joinPoint) => this.container.resolve<Interceptor>(type).intercept(joinPoint),
        };
    }

    private createAdviceErrorHandler(targetClass: Type, methodName: string): AdviceErrorHandler {
        return (link, error) =>
            this.logger.error(
                `[AspectWeaver] Advice ${link.label} failed on ${targetClass.name}.${methodName}: ${formatError(error)}`,
            );
    }
}
