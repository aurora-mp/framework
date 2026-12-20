import {
    IApplication,
    type ILogger,
    IPlatformDriver,
    OnAppInit,
    OnAppStarted,
    OnAppShutdown,
    IConfigService,
    AuroraPlugin,
} from '../interfaces';
import {
    MODULE_METADATA_KEY,
    GLOBAL_MODULE_KEY,
    INJECT_TOKEN_KEY,
    PLATFORM_DRIVER,
    LOGGER_SERVICE,
    INJECT_PROPERTY_KEY,
    CONFIG_SERVICE,
    ASPECT_METADATA_KEY,
    INJECTABLE_METADATA_KEY,
} from '../constants';
import { ModuleWrapper, Container } from '../di';
import {
    PlayerComponentRegistry,
    PlayerExtenderRegistry,
    PlayerRegistry,
    isPlayerComponent,
    type PlayerExtender,
} from '../player';
import { ModuleMetadata, Provider, Token, Type, Unsubscribe } from '../types';
import { Scope } from '../enums';
import { formatError, getProviderScope, getTokenName, normalizeProvider, tokenToString } from '../utils';
import { AspectWeaver } from './aspect-weaver';
import { ControllerFlowHandler } from './controller-flow.handler';
import { EventBinder } from './event-binder';
import { KeybindBinder } from './keybind-binder';
import { RpcBinder } from './rpc-binder';
import { StateBagBinder } from './state-bag-binder';
import { TickBinder } from './tick-binder';
import { TickRegistry } from './tick-registry';

/**
 * Providers the weaver must never touch. Advising the logger re-enters any
 * aspect that logs, and the driver and config service are framework plumbing
 * rather than user code.
 */
const UNWEAVABLE_TOKENS: ReadonlySet<Token> = new Set<Token>([LOGGER_SERVICE, PLATFORM_DRIVER, CONFIG_SERVICE]);

/**
 * Bootstraps and manages the full Aurora application lifecycle:
 * - Scans modules and builds the DI graph
 * - Instantiates controllers up front (to support lifecycle hooks)
 * - Binds controller events to the platform driver via EventBinder
 *
 * Use {@link ApplicationFactory.create} to initialize and obtain the application instance.
 * @category Core
 * @public
 */
export class ApplicationFactory {
    private readonly applicationRef: IApplication;
    private readonly moduleWrappers = new Map<Type, ModuleWrapper>();
    private readonly globalModules = new Set<ModuleWrapper>();
    private readonly instanceContainer = new Container();
    private readonly pendingResolutions = new Map<Token, Promise<unknown>>();
    private readonly flowHandler: ControllerFlowHandler;
    private readonly weaver: AspectWeaver;
    private readonly eventBinder: EventBinder;
    private readonly rpcBinder: RpcBinder;
    private readonly keybindBinder: KeybindBinder;
    private readonly tickBinder: TickBinder;
    private readonly stateBagBinder: StateBagBinder;
    private readonly plugins: AuroraPlugin[] = [];
    private readonly playerRegistry: PlayerRegistry;
    private readonly componentRegistry = new PlayerComponentRegistry();
    private readonly extenderRegistry = new PlayerExtenderRegistry();
    private readonly componentToModule = new Map<Type, ModuleWrapper>();
    private rootModuleWrapper?: ModuleWrapper;
    private lifecycleUnsubscribers: Array<() => void> = [];
    private readonly bindingUnsubscribers: Unsubscribe[] = [];

    private logger: ILogger = console;
    private config?: IConfigService;

    private started = false;
    private closed = false;

    private debug: boolean = false;

    /**
     * @param platformDriver The platform driver for event binding/runtime APIs.
     * @internal
     */
    private constructor(private readonly platformDriver: IPlatformDriver) {
        this.instanceContainer.register(PLATFORM_DRIVER, this.platformDriver);
        this.instanceContainer.register(LOGGER_SERVICE, console);
        this.playerRegistry = new PlayerRegistry();
        this.instanceContainer.register(PlayerRegistry, this.playerRegistry);
        this.instanceContainer.register(PlayerComponentRegistry, this.componentRegistry);
        this.instanceContainer.register(PlayerExtenderRegistry, this.extenderRegistry);
        const logger = (): ILogger => this.logger;
        const tickRegistry = new TickRegistry(logger);
        this.instanceContainer.register(TickRegistry, tickRegistry);
        this.flowHandler = new ControllerFlowHandler(this.instanceContainer);
        this.weaver = new AspectWeaver(this.instanceContainer, this.flowHandler);
        this.eventBinder = new EventBinder(platformDriver, this.flowHandler, this.playerRegistry);
        this.rpcBinder = new RpcBinder(platformDriver, this.flowHandler, this.playerRegistry);
        this.keybindBinder = new KeybindBinder(platformDriver, this.flowHandler);
        this.tickBinder = new TickBinder(platformDriver, logger, tickRegistry);
        this.stateBagBinder = new StateBagBinder(platformDriver, logger);
        this.applicationRef = {
            start: this.start.bind(this),
            get: this.get.bind(this),
            close: this.close.bind(this),
            usePlugins: this.usePlugins.bind(this),
            extendPlayer: this.extendPlayer.bind(this),
        };
    }

    public extendPlayer(extender: PlayerExtender): this {
        this.extenderRegistry.register(extender);
        return this;
    }

    /**
     * Bootstraps an Aurora application and returns its public interface.
     * @param rootModule The application's root module (entry point)
     * @param platformDriver The platform driver for this runtime
     * @returns A Promise resolving to the IApplication instance
     */
    public static async create(
        rootModule: Type,
        platformDriver: IPlatformDriver,
        plugins: AuroraPlugin[] = [],
    ): Promise<IApplication> {
        const factory = new ApplicationFactory(platformDriver);
        factory.usePlugins(...plugins);
        await factory.initialize(rootModule);
        return factory.applicationRef;
    }

    public usePlugins(...plugins: AuroraPlugin[]): this {
        this.plugins.push(...plugins);
        return this;
    }

    /**
     * Starts the application and binds all controller event handlers.
     */
    public async start(): Promise<void> {
        if (this.started) {
            this.logger.warn('[Aurora] Application already started.');
            return;
        }

        this.started = true;
        this.logger.info('[Aurora] Starting application, binding events and rpcs.');

        this.wirePlayerLifecycle();
        await this.adoptConnectedPlayers();

        this.bindControllerEvents();
        this.bindControllerRpcs();
        this.bindControllerKeybinds();
        this.bindControllerTicks();
        this.bindControllerStateBags();

        for (const plugin of this.plugins) {
            if (plugin.onBootstrap) {
                await plugin.onBootstrap(this.applicationRef);
            }
        }

        await this.callLifecycle('onAppStarted');

        this.logger.info('[Aurora] Application started, listening for events and rpcs.');
    }

    /**
     * Shuts down the application and calls shutdown hooks.
     */
    public async close(signal?: string): Promise<void> {
        if (this.closed) {
            this.logger.warn('[Aurora] Application already closed.');
            return;
        }

        this.closed = true;
        this.logger.info(`[Aurora] Closing application (signal: ${signal})`);

        for (const unsub of this.lifecycleUnsubscribers.splice(0)) {
            try {
                unsub();
            } catch {}
        }

        // Unbind every handler the binders registered, so a resource restart
        // does not leave the previous generation of dispatchers listening.
        for (const unsub of this.bindingUnsubscribers.splice(0)) {
            try {
                unsub();
            } catch (error) {
                this.logger.debug(`[Aurora] Failed to unbind a handler during close: ${formatError(error)}`);
            }
        }

        await this.callLifecycle('onAppShutdown', signal as unknown);

        // After onAppShutdown, which still needs to see the connected players.
        await this.detachAllPlayers();

        this.logger.info('[Aurora] Application closed');
    }

    /**
     * Detaches every connected player on shutdown so each component's
     * `onDetach` runs. Without this the hook only ever fires on a voluntary
     * disconnect, and a resource stop silently discards whatever those hooks
     * were meant to persist.
     *
     * Issued in parallel rather than one player at a time: a host that stops
     * the resource does not wait for this, so the goal is to start every hook
     * before the runtime goes away rather than to finish them in order. Async
     * work in `onDetach` is still best-effort on FiveM — persist on
     * `playerDropped` if it has to be durable.
     */
    private async detachAllPlayers(): Promise<void> {
        const players = this.playerRegistry.list();
        if (!players.length) {
            return;
        }

        const results = await Promise.allSettled(
            players.map((player) => this.playerRegistry.destroy(player.source)),
        );

        results.forEach((result, index) => {
            if (result.status !== 'rejected') {
                return;
            }

            this.logger.error(
                `[Aurora] Failed to detach player ${players[index]!.source} during shutdown: ${formatError(result.reason)}`,
            );
        });
    }

    /**
     * Resolves an instance from the DI container.
     * @param token The provider token or class
     */
    public async get<T>(token: Token<T>): Promise<T> {
        if (!this.instanceContainer.has(token)) {
            throw new Error(
                `[Aurora] Provider for token "${getTokenName(token)}" could not be found in the application context.`,
            );
        }
        return this.instanceContainer.resolve(token);
    }

    /**
     * Binds all controller events (decorated handlers) to the platform driver via EventBinder.
     */
    private bindControllerEvents(): void {
        this.bindingUnsubscribers.push(...this.eventBinder.bindControllerEvents(this.collectControllers()));
    }

    private bindControllerRpcs(): void {
        this.bindingUnsubscribers.push(...this.rpcBinder.bindControllerRpcs(this.collectControllers()));
    }

    private bindControllerKeybinds(): void {
        this.bindingUnsubscribers.push(...this.keybindBinder.bindControllerKeybinds(this.collectControllers()));
    }

    private bindControllerTicks(): void {
        this.bindingUnsubscribers.push(...this.tickBinder.bindControllerTicks(this.collectControllers()));
    }

    private bindControllerStateBags(): void {
        this.bindingUnsubscribers.push(...this.stateBagBinder.bindControllerStateBags(this.collectControllers()));
    }

    /**
     * Resolves every registered controller, paired with its class, for the binders.
     */
    private collectControllers(): [Type, Record<string, unknown>][] {
        const controllersWithInstances: [Type, Record<string, unknown>][] = [];

        for (const module of this.moduleWrappers.values()) {
            for (const controllerType of module.controllers) {
                controllersWithInstances.push([
                    controllerType,
                    this.instanceContainer.resolve(controllerType) as Record<string, unknown>,
                ]);
            }
        }

        return controllersWithInstances;
    }

    /**
     * Internal bootstrap: scans modules, builds the graph, and triggers instantiation.
     * @param rootModuleType The root module class
     */
    private async initialize(rootModuleType: Type): Promise<void> {
        await this.scanModules(rootModuleType);

        const rootModule = this.moduleWrappers.get(rootModuleType)!;
        this.rootModuleWrapper = rootModule;
        await this.initializeCoreServices(rootModule);

        this.scanPlayerComponents();
        this.configurePlayerRegistries();

        for (const plugin of this.plugins) {
            if (plugin.onInit) {
                await plugin.onInit(this.applicationRef);
            }
        }

        if (this.debug) {
            this.logModulesTree();
        }

        await this.instantiateModules();
        this.weaveAspects();
        await this.callLifecycle('onAppInit');

        this.logger.info('[Aurora] Application initialized successfully.');
    }


    /**
     * Recursively scans all modules, handles imports/exports and registers global modules.
     */
    private async scanModules(moduleType: Type, seen: Set<Type> = new Set()): Promise<ModuleWrapper> {
        if (seen.has(moduleType)) {
            throw new Error(
                `[Aurora] Circular dependency detected in module imports: ${moduleType.name} is part of a cycle.`,
            );
        }

        seen.add(moduleType);

        if (this.moduleWrappers.has(moduleType)) {
            return this.moduleWrappers.get(moduleType)!;
        }

        const metadata: ModuleMetadata = Reflect.getMetadata(MODULE_METADATA_KEY, moduleType);
        if (!metadata)
            throw new Error(`[Aurora] Class ${moduleType.name} is not a valid module. Did you forget @Module()?`);

        const moduleWrapper = new ModuleWrapper(moduleType, metadata);
        this.moduleWrappers.set(moduleType, moduleWrapper);

        // Register @Global modules
        if (Reflect.getMetadata(GLOBAL_MODULE_KEY, moduleType)) {
            this.globalModules.add(moduleWrapper);
        }

        // Recursively scan all imports
        for (const importedType of metadata.imports ?? []) {
            const importedModuleWrapper = await this.scanModules(importedType, new Set(seen));
            moduleWrapper.addImport(importedModuleWrapper);
        }
        return moduleWrapper;
    }

    /**
     * Eagerly instantiates and assigns core services like Logger and Config.
     */
    private async initializeCoreServices(rootModule: ModuleWrapper): Promise<void> {
        if (this.findModuleByProvider(CONFIG_SERVICE, rootModule)) {
            try {
                this.config = (await this.resolveDependency(CONFIG_SERVICE, rootModule)) as IConfigService;
                this.debug = this.config.get<boolean>('DEBUG', false);
            } catch {
                this.logger.warn(
                    `[Aurora] CONFIG_SERVICE not found or failed to load. Debug logging will be disabled.`,
                );
            }
        }

        // The constructor pre-registers LOGGER_SERVICE with a raw console
        // placeholder (see below) so early collaborators like
        // ControllerFlowHandler have something usable. resolveDependency
        // caches by token and would just hand that placeholder back, so
        // discard it here to force a real resolution against the module
        // providers (e.g. the platform module's winston-backed LoggerService).
        this.instanceContainer.delete(LOGGER_SERVICE);
        try {
            this.logger = (await this.resolveDependency(LOGGER_SERVICE, rootModule)) as ILogger;
        } catch {
            this.instanceContainer.register(LOGGER_SERVICE, console);
            this.logger.warn(`[Aurora] LOGGER_SERVICE not found. Falling back to console logging.`);
        }
    }

    /**
     * Prints the module graph in a tree format (debug/dev only).
     */
    private logModulesTree(): void {
        this.logger.debug('[Aurora] Modules tree');

        for (const [type, wrapper] of this.moduleWrappers.entries()) {
            const meta = wrapper.metadata;

            this.logger.debug(`- ${type.name}${this.globalModules.has(wrapper) ? ' [GLOBAL]' : ''}`);

            if (meta.imports?.length) this.logger.debug(`    imports: ${meta.imports.map((x) => x.name).join(', ')}`);
            if (meta.exports?.length)
                this.logger.debug(`    exports: ${meta.exports.map((x) => tokenToString(x)).join(', ')}`);
            if (meta.providers?.length)
                this.logger.debug(`    providers: ${meta.providers.map((x) => tokenToString(x)).join(', ')}`);
            if (meta.controllers?.length)
                this.logger.debug(`    controllers: ${meta.controllers.map((x) => x.name).join(', ')}`);
        }

        this.logger.debug('[Aurora] End tree\n');
    }

    private async callLifecycle<K extends keyof OnAppInit | keyof OnAppStarted | keyof OnAppShutdown>(
        hook: K,
        ...args: unknown[]
    ): Promise<void> {
        const called = new Set<unknown>();
        // Imported modules first, so a service is initialised before the module
        // that consumes it. Shutdown unwinds in the opposite direction.
        const order = this.orderModulesByDependency();
        const wrappers = hook === 'onAppShutdown' ? [...order].reverse() : order;

        for (const wrapper of wrappers) {
            for (const target of this.lifecycleTargets(wrapper)) {
                const { instance, label } = target;
                if (called.has(instance)) continue;
                called.add(instance);

                const fn = (instance as Record<string, unknown>)[hook] as Function | undefined;
                if (typeof fn !== 'function') continue;

                this.logger.debug(`[Aurora] Calling ${hook} on ${label}.`);

                // Isolated per instance: one failing hook must not stop the rest,
                // or a single bad onAppShutdown would skip every remaining save.
                try {
                    await fn.apply(instance, args);
                } catch (error) {
                    this.logger.error(`[Aurora] ${hook} on ${label} failed: ${formatError(error)}`);
                }
            }
        }
    }

    /**
     * Every controller and provider instance of a module, paired with a label
     * for logging.
     */
    private *lifecycleTargets(wrapper: ModuleWrapper): Generator<{ instance: object; label: string }> {
        for (const ctrlType of wrapper.controllers) {
            if (!this.instanceContainer.has(ctrlType)) continue;
            yield { instance: this.instanceContainer.resolve(ctrlType) as object, label: ctrlType.name };
        }

        for (const providerDef of wrapper.metadata.providers ?? []) {
            const { provide } = normalizeProvider(providerDef);
            if (!this.instanceContainer.has(provide)) continue;

            const instance = this.instanceContainer.resolve(provide);
            if (instance === null || typeof instance !== 'object') continue;

            yield { instance, label: getTokenName(provide) };
        }
    }

    /**
     * Module wrappers ordered so that every module appears after the modules it
     * imports. Cycles are impossible here because {@link scanModules} rejects them.
     */
    private orderModulesByDependency(): ModuleWrapper[] {
        const ordered: ModuleWrapper[] = [];
        const visited = new Set<ModuleWrapper>();

        const visit = (wrapper: ModuleWrapper): void => {
            if (visited.has(wrapper)) return;
            visited.add(wrapper);

            for (const imported of wrapper.imports) {
                visit(imported);
            }

            ordered.push(wrapper);
        };

        for (const wrapper of this.moduleWrappers.values()) {
            visit(wrapper);
        }

        return ordered;
    }

    /**
     * Instantiate all providers first, then all controllers.
     */
    private async instantiateModules(): Promise<void> {
        for (const moduleWrapper of this.moduleWrappers.values()) {
            for (const providerDef of moduleWrapper.metadata.providers ?? []) {
                const { provide } = normalizeProvider(providerDef);
                if (typeof provide === 'function' && isPlayerComponent(provide as Type)) continue;
                await this.resolveDependency(provide, moduleWrapper);
            }

            for (const controller of moduleWrapper.controllers) {
                await this.resolveDependency(controller, moduleWrapper);
            }
        }
    }

    /**
     * Registers every `@Aspect()` provider and then arms the weaver, which
     * weaves guards, advice and interceptors into the instances built so far.
     *
     * This runs after all providers exist so an aspect can advise a class that
     * was instantiated before it, and so aspects can depend on ordinary
     * services without those services escaping the weave.
     */
    private weaveAspects(): void {
        for (const moduleWrapper of this.moduleWrappers.values()) {
            for (const providerDef of moduleWrapper.metadata.providers ?? []) {
                const aspectClass = this.findAspectClass(providerDef);
                if (!aspectClass) continue;

                const { provide } = normalizeProvider(providerDef);
                if (!this.instanceContainer.has(provide)) continue;

                this.weaver.registerAspect(aspectClass, this.instanceContainer.resolve(provide) as object);
                this.logger.debug(`[Aurora] Registered aspect ${aspectClass.name}.`);
            }
        }

        this.weaver.arm();
    }

    /**
     * Returns the `@Aspect()`-marked class behind a provider definition, whether
     * it was declared as a bare class or through `useClass`.
     */
    private findAspectClass(providerDef: Provider): Type | undefined {
        const normalized = normalizeProvider(providerDef);
        const candidates = ['useClass' in normalized ? normalized.useClass : undefined, normalized.provide];

        for (const candidate of candidates) {
            if (typeof candidate !== 'function') continue;
            if (!Reflect.getMetadata(ASPECT_METADATA_KEY, candidate)) continue;

            return candidate as Type;
        }

        return undefined;
    }

    /**
     * Walk every module's provider list and register any class marked with
     * {@link PlayerComponent} into {@link PlayerComponentRegistry}. The
     * module wrapper is remembered so per-player resolves have the right
     * context for `@Inject()` chain resolution.
     */
    private scanPlayerComponents(): void {
        for (const moduleWrapper of this.moduleWrappers.values()) {
            for (const providerDef of moduleWrapper.metadata.providers ?? []) {
                const { provide } = normalizeProvider(providerDef);
                if (typeof provide !== 'function') continue;
                if (!isPlayerComponent(provide as Type)) continue;
                this.componentRegistry.register(provide as Type);
                this.componentToModule.set(provide as Type, moduleWrapper);
            }
        }
    }

    /**
     * Once logger and modules are ready, hand the registries the
     * dependencies they need to build wrappers and instantiate components
     * on demand.
     */
    private configurePlayerRegistries(): void {
        const componentFactory = <T>(ctor: Type<T>): Promise<T> => {
            const contextModule = this.componentToModule.get(ctor as Type) ?? this.rootModuleWrapper!;
            return this.resolveDependency(ctor, contextModule) as Promise<T>;
        };

        const cancelPlayerRpcs = this.platformDriver.cancelPlayerRpcs?.bind(this.platformDriver);

        this.playerRegistry.configure({
            driver: this.platformDriver,
            componentRegistry: this.componentRegistry,
            componentFactory,
            extenderRegistry: this.extenderRegistry,
            logger: this.logger,
            ...(cancelPlayerRpcs ? { cancelPlayerRpcs } : {}),
        });

        this.extenderRegistry.configure({
            container: this.instanceContainer,
            logger: this.logger,
        });
    }

    /**
     * Subscribes to the driver's normalised join/drop events and routes
     * them into the {@link PlayerRegistry}. No-ops when the driver does not
     * expose the optional lifecycle hooks — old drivers still work but
     * lose per-player component attach/detach.
     */
    private wirePlayerLifecycle(): void {
        if (this.platformDriver.onPlayerJoin) {
            const unsub = this.platformDriver.onPlayerJoin((source) => {
                void this.playerRegistry
                    .create(source)
                    .catch((error) =>
                        this.logger.error(
                            `[Aurora] Failed to create player wrapper for source ${source}: ${formatError(error)}`,
                        ),
                    );
            });
            if (typeof unsub === 'function') this.lifecycleUnsubscribers.push(unsub);
        }
        if (this.platformDriver.onPlayerDrop) {
            const unsub = this.platformDriver.onPlayerDrop((source) => {
                void this.playerRegistry
                    .destroy(source)
                    .catch((error) =>
                        this.logger.error(
                            `[Aurora] Failed to destroy player wrapper for source ${source}: ${formatError(error)}`,
                        ),
                    );
            });
            if (typeof unsub === 'function') this.lifecycleUnsubscribers.push(unsub);
        }
    }

    /**
     * Attaches players who were connected before the application started.
     * Their join event fired for the previous generation of the resource, so
     * without this a restart leaves them with no wrapper at all.
     */
    private async adoptConnectedPlayers(): Promise<void> {
        const sources = this.platformDriver.getConnectedPlayers?.() ?? [];
        if (!sources.length) {
            return;
        }

        const results = await Promise.allSettled(sources.map((source) => this.playerRegistry.create(source)));

        results.forEach((result, index) => {
            if (result.status !== 'rejected') {
                return;
            }

            this.logger.error(
                `[Aurora] Failed to adopt connected player ${sources[index]}: ${formatError(result.reason)}`,
            );
        });

        this.logger.info(`[Aurora] Adopted ${sources.length} already-connected player(s).`);
    }

    /**
     * Create an instance of the given class, resolving and injecting both
     * constructor-parameter tokens and decorated property tokens.
     *
     * @param targetClass The class to instantiate.
     * @param contextModule The module wrapper providing the DI context.
     * @returns A Promise resolving to a new instance with all dependencies injected.
     */
    private async instantiateClass(
        targetClass: Type,
        contextModule: ModuleWrapper,
        token?: Token,
        seen: Set<Token> = new Set(),
    ): Promise<unknown> {
        // Resolve constructor-parameter dependencies
        const paramTypes: (Type | undefined)[] = Reflect.getMetadata('design:paramtypes', targetClass) || [];

        // `design:paramtypes` is only emitted for decorated classes. A class with
        // constructor arguments and no decorator would otherwise be built with
        // zero arguments and fail later, far from the cause.
        if (!paramTypes.length && targetClass.length > 0 && !Reflect.getMetadata(INJECTABLE_METADATA_KEY, targetClass)) {
            throw new Error(
                `[Aurora] ${targetClass.name} expects ${targetClass.length} constructor argument(s) but is not decorated. Add @Injectable() (or @Controller()) so its dependencies can be resolved.`,
            );
        }
        const customTokens: (Token | undefined)[] = Reflect.getOwnMetadata(INJECT_TOKEN_KEY, targetClass) || [];

        const dependencies = await Promise.all(
            paramTypes.map(async (paramType, index) => {
                // Use custom token if provided, else fall back to the reflected type
                const token = customTokens[index] || paramType;
                if (!token) {
                    throw new Error(
                        `[Aurora] Could not resolve dependency for ${targetClass.name} at constructor index ${index}.`,
                    );
                }
                return this.resolveDependency(token, contextModule, new Set(seen));
            }),
        );

        // Instantiate the class with resolved constructor args
        const instance = new (targetClass as any)(...dependencies);

        // Walk up the prototype chain to collect @Inject-decorated properties
        const propsToInject: { key: string | symbol; token: Token }[] = [];
        let ctor: any = targetClass;

        while (ctor && ctor !== Function.prototype) {
            const ownProps = Reflect.getOwnMetadata(INJECT_PROPERTY_KEY, ctor) as
                | Array<{ key: string | symbol; token: Token }>
                | undefined;

            if (ownProps) {
                propsToInject.push(...ownProps);
            }
            ctor = Object.getPrototypeOf(ctor);
        }

        // Resolve and assign each property dependency
        for (const { key, token } of propsToInject) {
            (instance as any)[key] = await this.resolveDependency(token, contextModule, new Set(seen));
        }

        if (token !== undefined && UNWEAVABLE_TOKENS.has(token)) {
            return instance;
        }

        return this.weaver.weave(instance as object, targetClass);
    }

    /**
     * Weaves a provider that the container did not construct itself.
     *
     * `useFactory` and `useValue` hand back an object the weaver never saw, so
     * without this a `@UseGuards` on such a provider would be stored, matched by
     * `collectGuards`, and never run.
     */
    private weaveResolved<T>(value: T, token: Token): T {
        if (value === null || typeof value !== 'object') {
            return value;
        }

        if (UNWEAVABLE_TOKENS.has(token)) {
            return value;
        }

        const ctor = (value as { constructor?: unknown }).constructor;
        if (typeof ctor !== 'function' || ctor === Object) {
            return value;
        }

        return this.weaver.weave(value as object, ctor as Type) as T;
    }

    /**
     * Resolves a provider (controller/service) in the DI graph, including global modules.
     * @param token The token/class to resolve
     * @param contextModule The module to start searching from
     * @param seen Tokens on the current resolution path. Sibling dependencies
     *             each get their own copy, so a diamond is not mistaken for a cycle.
     */
    private async resolveDependency(
        token: Token,
        contextModule: ModuleWrapper,
        seen: Set<Token> = new Set(),
    ): Promise<unknown> {
        if (this.instanceContainer.has(token)) {
            return this.instanceContainer.resolve(token);
        }

        // Looking the provider up is side-effect free, and the in-flight cache
        // check below needs the scope. It has to happen before the cycle guard:
        // `seen` is shared across a factory's inject branches, so a diamond
        // would otherwise trip the guard instead of joining the pending build.
        const destinationModule = this.findModuleByProvider(token, contextModule);
        if (!destinationModule) {
            throw new Error(`[AuroraDI] Cannot resolve dependency for token "${getTokenName(token)}"`);
        }
        const providerDef = this.findProviderDefinition(token, destinationModule);
        if (!providerDef) {
            throw new Error(`[AuroraDI] Cannot resolve dependency for token "${getTokenName(token)}"`);
        }

        const normalized = normalizeProvider(providerDef);
        const scope = getProviderScope(providerDef);

        // The in-flight cache exists to stop one singleton being built twice by
        // concurrent resolutions. A transient must never share it: two players
        // joining in the same tick would otherwise receive the same component.
        if (scope === Scope.SINGLETON && this.pendingResolutions.has(token)) {
            return this.pendingResolutions.get(token)!;
        }

        if (seen.has(token)) {
            throw new Error(`[Aurora] Circular dependency detected for token "${getTokenName(token)}".`);
        }
        seen.add(token);

        // useValue is synchronous — no async race possible
        if ('useValue' in normalized) {
            const value = this.weaveResolved(normalized.useValue, token);
            this.instanceContainer.register(token, value);
            return value;
        }

        // For async providers, store the promise before the first await so concurrent
        // resolutions of the same token await the same promise instead of each
        // creating a separate instance.
        const promise = (async () => {
            if ('useFactory' in normalized && normalized.useFactory) {
                const args = await Promise.all(
                    (normalized.inject ?? []).map(async ({ token: inj, optional }) => {
                        try {
                            return await this.resolveDependency(inj, destinationModule, new Set(seen));
                        } catch (err) {
                            if (optional) {
                                return undefined;
                            }
                            throw err;
                        }
                    }),
                );
                const result = this.weaveResolved(await normalized.useFactory(...args), token);
                if (scope === Scope.SINGLETON) {
                    this.instanceContainer.register(token, result);
                }
                return result;
            }

            if ('useClass' in normalized && normalized.useClass) {
                const instance = await this.instantiateClass(normalized.useClass, destinationModule, token, seen);
                if (scope === Scope.SINGLETON) {
                    this.instanceContainer.register(token, instance);
                }
                return instance;
            }

            throw new Error(`[AuroraDI] Cannot resolve dependency for token "${getTokenName(token)}"`);
        })();

        if (scope !== Scope.SINGLETON) {
            return promise;
        }

        this.pendingResolutions.set(token, promise);
        try {
            return await promise;
        } finally {
            this.pendingResolutions.delete(token);
        }
    }

    /**
     * Finds the module able to provide the given token.
     * 1. Current module (providers/controllers)
     * 2. Imported modules (recursive, if they export the token)
     * 3. All global modules (@Global)
     */
    private findModuleByProvider(token: Token, contextModule: ModuleWrapper): ModuleWrapper | undefined {
        // Current module
        if (this.findProviderDefinition(token, contextModule)) {
            return contextModule;
        }

        // Deep search in imports that export the token
        for (const imported of contextModule.imports) {
            if (imported.exports.has(token)) {
                const found = this.findModuleByProvider(token, imported);
                if (found) {
                    return found;
                }
            }
        }

        // Global modules
        for (const globalMod of this.globalModules) {
            if (globalMod.exports.has(token) && this.findProviderDefinition(token, globalMod)) {
                return globalMod;
            }
        }

        return undefined;
    }

    /**
     * Finds a provider definition for a token in a given module, including controllers.
     */
    private findProviderDefinition(token: Token, moduleWrapper: ModuleWrapper): Provider | Type | undefined {
        if (moduleWrapper.controllers.has(token as Type)) {
            return token as Type;
        }

        return moduleWrapper.metadata.providers?.find((provider) => {
            const normalized = normalizeProvider(provider);
            return normalized.provide === token;
        });
    }
}
