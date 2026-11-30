import {
    ASPECT_METADATA_KEY,
    CONTROLLER_METADATA_KEY,
    GUARDS_METADATA_KEY,
    INTERCEPTORS_METADATA_KEY,
    LIFECYCLE_HOOK_NAMES,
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
    isExecutingAdvice,
} from '../aspect';
import { consumePendingInvocation } from '../aspect/invocation-context';
import { AdviceType } from '../enums';
import { Container } from '../di';
import type { ExecutionContext, Guard, ILogger, Interceptor } from '../interfaces';
import { PointcutTarget, Type } from '../types';
import { formatError, isAsyncFunction, isPromiseLike } from '../utils';
import { ControllerFlowHandler } from './controller-flow.handler';
import { isDispatcherHandler } from './handler-metadata';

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

/**
 * Context for a guarded method reached outside any dispatcher.
 *
 * It deliberately carries no player and no payload. The arguments of an
 * internal call are not transport-validated, so presenting `args[0]` as "the
 * player" would have guards make an authorization decision on data the
 * framework never checked. `synthetic` lets a guard recognise this case and
 * fail closed on purpose.
 */
function createSyntheticContext(invocation: Invocation): ExecutionContext {
    const { args, targetClass, methodName } = invocation;

    return {
        name: `${targetClass.name}.${methodName}`,
        args,
        synthetic: true,
        getClass: () => targetClass,
        getHandler: () => (targetClass.prototype as Record<string, Function>)[methodName]!,
        getPlayer: () => undefined,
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

        // Lifecycle hooks are invoked by the framework with no dispatcher
        // context, so a class-level guard would deny every one of them.
        const guards = LIFECYCLE_HOOK_NAMES.has(methodName)
            ? []
            : this.collectWovenGuards(targetClass, methodName);
        const interceptors = collectInterceptors(targetClass, methodName);
        const advice = this.registry.collect(pointcutTarget);

        if (!guards.length && !interceptors.length && !advice.length) {
            return undefined;
        }

        this.warnAsyncAdviceOnSyncMethod(advice, targetClass, methodName, method);

        const links: AdviceLink[] = [...advice, ...interceptors.map((type) => this.createInterceptorLink(type))];

        // A denied call has to settle the way the real method would. `async` is
        // visible up front; a plain function that returns a promise is not, so
        // the first successful call teaches us.
        let returnsPromise = isAsyncFunction(method);

        const invokeTarget: AdviceStage = (invocation) => {
            const result = method.apply(instance, invocation.args);

            if (!returnsPromise && isPromiseLike(result)) {
                returnsPromise = true;
            }

            return result;
        };

        let stage = buildAdviceChain(links, invokeTarget, this.createAdviceErrorHandler(targetClass, methodName));

        if (guards.length) {
            stage = this.wrapWithGuards(guards, stage, () => returnsPromise);
        }

        return (...args: unknown[]) => {
            if (isExecutingAdvice()) {
                return method.apply(instance, args);
            }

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

    /**
     * Resolves the guards to weave into one method.
     *
     * A class-level guard on a controller protects that controller's transport
     * surface, not the helpers a handler calls on itself. Such a call reaches
     * the weaver with no dispatcher context, so the guard would be handed a
     * synthetic context carrying no caller and would deny work the handler was
     * already authorized to do.
     *
     * Only controllers are narrowed, and only for their non-handler methods.
     * Anywhere else a class-level `@UseGuards` still protects every method,
     * which is what it is documented to do.
     */
    private collectWovenGuards(targetClass: Type, methodName: string): Type<Guard>[] {
        const isController = Reflect.getMetadata(CONTROLLER_METADATA_KEY, targetClass) === true;

        if (isController && !isDispatcherHandler(targetClass, methodName)) {
            const methodGuards: Type<Guard>[] =
                Reflect.getMetadata(GUARDS_METADATA_KEY, targetClass.prototype, methodName) || [];

            return methodGuards;
        }

        return this.flowHandler.collectGuards(targetClass, methodName);
    }

    private wrapWithGuards(
        guards: readonly Type<Guard>[],
        next: AdviceStage,
        returnsPromise: () => boolean,
    ): AdviceStage {
        return (invocation) => {
            if (invocation.guardsChecked) {
                return next(invocation);
            }

            const context = invocation.context ?? createSyntheticContext(invocation);
            const allowed = this.flowHandler.runGuards(guards, context);

            // An async guard already made the call a promise, so denial is a
            // promise too regardless of what the target would have returned.
            if (isPromiseLike(allowed)) {
                return allowed.then((value) => (value ? next(invocation) : this.denied(context)));
            }

            return allowed ? next(invocation) : this.denied(context, returnsPromise());
        };
    }

    /**
     * A denied asynchronous method still has to settle as a promise like the
     * method it stands in for, or a caller that chains off the call instead of
     * awaiting it throws on `undefined`.
     *
     * `async` methods are known at weave time. A plain function that returns a
     * promise is only recognised once it has returned one, so a denial that
     * happens before any successful call still yields `undefined`.
     */
    private denied(context: ExecutionContext, isAsync = false): undefined | Promise<undefined> {
        this.logger.warn(`[AspectWeaver] Access denied to ${context.name}`);

        return isAsync ? Promise.resolve(undefined) : undefined;
    }

    /**
     * Async advice makes a synchronous target return a promise to every caller,
     * which fails silently rather than loudly: a boolean-returning method used
     * in an `if` is suddenly always truthy. Detached advice is exempt, because
     * the chain never waits for it.
     *
     * Interceptors are not checked. They are resolved on first call, so their
     * `intercept` is not available at weave time.
     */
    private warnAsyncAdviceOnSyncMethod(
        advice: readonly AdviceLink[],
        targetClass: Type,
        methodName: string,
        method: Function,
    ): void {
        if (isAsyncFunction(method)) {
            return;
        }

        const offenders = advice.filter((link) => link.isAsync && !link.detached).map((link) => link.label);

        if (!offenders.length) {
            return;
        }

        this.logger.warn(
            `[AspectWeaver] ${targetClass.name}.${methodName} is synchronous, but async advice ` +
                `(${offenders.join(', ')}) is woven into it, so every caller now receives a promise. ` +
                `Make the advice synchronous, or declare it with { detached: true } if it only observes.`,
        );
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
