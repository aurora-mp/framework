/**
 * Test suite for ApplicationFactory and Aurora Dependency Injection system.
 * Covers all behaviors: provider lookup, modules, globals, custom tokens, parameter decorators, event binding, error handling.
 */
import {
    Module,
    Controller,
    Injectable,
    Global,
    Inject,
    Aspect,
    Around,
    OnTick,
    Every,
    UseGuards,
    createStateBagDecorator,
} from '../decorators';
import { CONTROLLER_EVENTS_KEY, CONTROLLER_PARAMS_KEY } from '../constants';
import { EventType, MethodParamType, Scope } from '../enums';
import { ExecutionContext, Guard, IPlatformDriver, JoinPoint } from '../interfaces';
import { PlayerRegistry } from '../player';

import type { Type } from '../types';
import { ApplicationFactory } from './application.factory';
import { TickRegistry } from './tick-registry';

// Helpers for Parameter Decorators
const createParamDecoratorMock =
    (type: MethodParamType) =>
    (data?: string): ParameterDecorator =>
    (target, propertyKey, parameterIndex) => {
        if (!propertyKey) return;
        const params = Reflect.getOwnMetadata(CONTROLLER_PARAMS_KEY, target, propertyKey) ?? [];
        params.push({ index: parameterIndex, type, data });
        Reflect.defineMetadata(CONTROLLER_PARAMS_KEY, params, target, propertyKey);
    };
const Player = createParamDecoratorMock(MethodParamType.PLAYER);
const Payload = createParamDecoratorMock(MethodParamType.PAYLOAD);
const Param = createParamDecoratorMock(MethodParamType.PARAM);

// Helpers for Event Decorators
const createEventDecoratorMock =
    (type: EventType) =>
    (eventName?: string): MethodDecorator =>
    (target, propertyKey) => {
        const handlers = Reflect.getMetadata(CONTROLLER_EVENTS_KEY, target.constructor) || [];
        handlers.push({
            name: eventName ?? String(propertyKey),
            methodName: String(propertyKey),
            type,
            params: [],
        });
        Reflect.defineMetadata(CONTROLLER_EVENTS_KEY, handlers, target.constructor);
    };
const OnMock = createEventDecoratorMock(EventType.ON);
const OnClientMock = createEventDecoratorMock(EventType.ON_CLIENT);

describe('ApplicationFactory', () => {
    let mockPlatformDriver: IPlatformDriver;

    beforeEach(() => {
        mockPlatformDriver = {
            on: jest.fn(),
            onClient: jest.fn(),
            emit: jest.fn(),
        };
    });

    // Suite 1: Basic Dependency Injection
    describe('Basic Dependency Injection', () => {
        it('injects a provider into a controller within the same module', async () => {
            @Injectable()
            class TestService {}
            @Controller()
            class TestController {
                constructor(public readonly service: TestService) {}
            }
            @Module({ providers: [TestService], controllers: [TestController] })
            class TestModule {}

            const app = await ApplicationFactory.create(TestModule, mockPlatformDriver);
            const controller = await app.get(TestController);
            const service = await app.get(TestService);

            expect(controller).toBeInstanceOf(TestController);
            expect(service).toBeInstanceOf(TestService);
            expect(controller.service).toBe(service);
        });

        it('injects a provider from an imported and exported module', async () => {
            @Injectable()
            class ExportedService {}
            @Module({ providers: [ExportedService], exports: [ExportedService] })
            class ExportedModule {}
            @Controller()
            class TestController {
                constructor(public readonly service: ExportedService) {}
            }
            @Module({ imports: [ExportedModule], controllers: [TestController] })
            class TestModule {}

            const app = await ApplicationFactory.create(TestModule, mockPlatformDriver);
            const controller = await app.get(TestController);

            expect(controller.service).toBeInstanceOf(ExportedService);
        });

        it('throws when injecting a non-exported provider', async () => {
            @Injectable()
            class PrivateService {}
            @Module({ providers: [PrivateService] })
            class PrivateModule {}
            @Controller()
            class TestController {
                constructor(public readonly service: PrivateService) {}
            }
            @Module({ imports: [PrivateModule], controllers: [TestController] })
            class TestModule {}

            await expect(ApplicationFactory.create(TestModule, mockPlatformDriver)).rejects.toThrow(
                `[AuroraDI] Cannot resolve dependency for token "PrivateService"`,
            );
        });

        it('injects a provider using a symbol token', async () => {
            const TOKEN = Symbol('MY_TOKEN');
            @Injectable()
            class MyService {}
            @Module({ providers: [{ provide: TOKEN, useClass: MyService }], exports: [TOKEN] })
            class ServiceModule {}
            @Controller()
            class TestController {
                constructor(@Inject(TOKEN) public readonly injected: MyService) {}
            }
            @Module({ imports: [ServiceModule], controllers: [TestController] })
            class TestModule {}

            const app = await ApplicationFactory.create(TestModule, mockPlatformDriver);
            const ctrl = await app.get(TestController);
            expect(ctrl.injected).toBeInstanceOf(MyService);
        });

        it('allows overriding a global provider by importing a module that exports a local provider', async () => {
            @Injectable()
            class ServiceA {
                name = 'global';
            }
            @Injectable()
            class ServiceB extends ServiceA {
                override name = 'local';
            }

            @Global()
            @Module({ providers: [ServiceA], exports: [ServiceA] })
            class GlobalModule {}

            @Module({ providers: [{ provide: ServiceA, useClass: ServiceB }], exports: [ServiceA] })
            class LocalModule {}

            @Controller()
            class TestController {
                constructor(public readonly a: ServiceA) {}
            }

            @Module({ imports: [LocalModule], controllers: [TestController] })
            class AppModule {}

            @Module({ imports: [AppModule, GlobalModule] })
            class RootModule {}

            const app = await ApplicationFactory.create(RootModule, mockPlatformDriver);
            const ctrl = await app.get(TestController);
            expect(ctrl.a).toBeInstanceOf(ServiceB);
            expect(ctrl.a.name).toBe('local');
        });
    });

    // Suite 2: Provider Patterns
    describe('Provider Patterns', () => {
        it('injects a value using useValue', async () => {
            const CONFIG_TOKEN = 'CONFIG_OBJECT';
            const configValue = { url: 'http://localhost' };
            @Controller()
            class TestController {
                constructor(@Inject(CONFIG_TOKEN) public readonly config: any) {}
            }
            @Module({ providers: [{ provide: CONFIG_TOKEN, useValue: configValue }], controllers: [TestController] })
            class TestModule {}

            const app = await ApplicationFactory.create(TestModule, mockPlatformDriver);
            const controller = await app.get(TestController);

            expect(controller.config).toEqual(configValue);
        });

        it('injects using useClass with an abstract token (symbol)', async () => {
            // This pattern is required for interfaces/abstracts
            const IFooServiceToken = Symbol('IFooService');

            interface IFooService {
                foo(): string;
            }
            @Injectable()
            class RealFooService implements IFooService {
                foo() {
                    return 'bar';
                }
            }
            @Controller()
            class TestController {
                constructor(@Inject(IFooServiceToken) public readonly foo: IFooService) {}
            }
            @Module({
                providers: [{ provide: IFooServiceToken, useClass: RealFooService }],
                controllers: [TestController],
            })
            class TestModule {}

            const app = await ApplicationFactory.create(TestModule, mockPlatformDriver);
            const ctrl = await app.get(TestController);

            expect(ctrl.foo).toBeInstanceOf(RealFooService);
            expect(ctrl.foo.foo()).toBe('bar');
        });

        it('resolves transient providers with new instance each time', async () => {
            @Injectable({ scope: Scope.TRANSIENT })
            class MyService {}

            @Controller()
            class TestController {
                constructor(
                    public readonly a: MyService,
                    public readonly b: MyService,
                ) {}
            }
            @Module({ providers: [MyService], controllers: [TestController] })
            class TestModule {}

            const app = await ApplicationFactory.create(TestModule, mockPlatformDriver);
            const ctrl = await app.get(TestController);
            expect(ctrl.a).toBeInstanceOf(MyService);
            expect(ctrl.b).toBeInstanceOf(MyService);
            expect(ctrl.a).not.toBe(ctrl.b);
        });

        it('injects via useFactory with a dependency', async () => {
            const FACT_TOKEN = Symbol('FACT_TOKEN');

            @Injectable()
            class DepService {
                public count = 1;
            }

            @Controller()
            class TestController {
                constructor(@Inject(FACT_TOKEN) public readonly result: DepService) {}
            }

            @Module({
                providers: [
                    DepService,
                    {
                        provide: FACT_TOKEN,
                        useFactory: (dep: DepService) => {
                            dep.count *= 2;
                            return dep;
                        },
                        inject: [{ token: DepService }],
                    },
                ],
                controllers: [TestController],
            })
            class TestModule {}

            const app = await ApplicationFactory.create(TestModule, mockPlatformDriver);
            const ctrl = await app.get(TestController);

            expect(ctrl.result).toBeInstanceOf(DepService);
            expect(ctrl.result.count).toBe(2);
        });

        it('useFactory returns a singleton by default', async () => {
            const TOKEN = Symbol('SINGLETON_FACTORY');

            @Controller()
            class FirstController {
                constructor(@Inject(TOKEN) public readonly x: object) {}
            }
            @Controller()
            class SecondController {
                constructor(@Inject(TOKEN) public readonly y: object) {}
            }

            @Module({
                providers: [
                    {
                        provide: TOKEN,
                        useFactory: () => ({}),
                    },
                ],
                controllers: [FirstController, SecondController],
            })
            class TestModule {}

            const app = await ApplicationFactory.create(TestModule, mockPlatformDriver);
            const first = await app.get(FirstController);
            const second = await app.get(SecondController);

            expect(first.x).toBe(second.y); // même instance
        });

        it('factory supports optional dependencies', async () => {
            const MAIN = Symbol('MAIN');
            const OPTIONAL = Symbol('OPTIONAL');

            @Controller()
            class TestController {
                constructor(@Inject(MAIN) public readonly data: { opt?: number }) {}
            }

            @Module({
                providers: [
                    {
                        provide: MAIN,
                        useFactory: (opt?: number) => ({ opt }),
                        inject: [{ token: OPTIONAL, optional: true }],
                    },
                    // NOTE: on ne déclare pas OPTIONAL, donc ce token est introuvable
                ],
                controllers: [TestController],
            })
            class TestModule {}

            const app = await ApplicationFactory.create(TestModule, mockPlatformDriver);
            const ctrl = await app.get(TestController);

            expect(ctrl.data).toEqual({ opt: undefined });
        });
    });

    // Suite 3: Module Graphs and Cycles
    describe('Module graph and cycles', () => {
        it('throws on circular module dependencies', async () => {
            class ModuleA {}
            class ModuleB {}
            Module({ imports: [ModuleB] })(ModuleA);
            Module({ imports: [ModuleA] })(ModuleB);

            await expect(ApplicationFactory.create(ModuleA, mockPlatformDriver)).rejects.toThrow(
                'Circular dependency detected',
            );
        });

        it('supports diamond dependency (imported by two modules, but only resolved once)', async () => {
            @Injectable()
            class SharedService {}

            @Module({ providers: [SharedService], exports: [SharedService] })
            class SharedModule {}

            @Controller()
            class CtrlA {
                constructor(public readonly s: SharedService) {}
            }
            @Controller()
            class CtrlB {
                constructor(public readonly s: SharedService) {}
            }

            @Module({ imports: [SharedModule], controllers: [CtrlA] })
            class ModA {}
            @Module({ imports: [SharedModule], controllers: [CtrlB] })
            class ModB {}

            @Module({ imports: [ModA, ModB] })
            class Root {}

            const app = await ApplicationFactory.create(Root, mockPlatformDriver);
            const ctrlA = await app.get(CtrlA);
            const ctrlB = await app.get(CtrlB);
            expect(ctrlA.s).toBeInstanceOf(SharedService);
            expect(ctrlB.s).toBe(ctrlA.s);
        });
    });

    // Suite 4: Global Module Behavior
    describe('Global Module Behavior', () => {
        it('injects from a @Global module without explicit import', async () => {
            @Injectable()
            class GlobalService {}
            @Global()
            @Module({ providers: [GlobalService], exports: [GlobalService] })
            class GlobalAppModule {}
            @Controller()
            class TestController {
                constructor(public readonly service: GlobalService) {}
            }
            @Module({ controllers: [TestController] })
            class TestModule {}
            @Module({ imports: [GlobalAppModule, TestModule] })
            class RootModule {}

            const app = await ApplicationFactory.create(RootModule, mockPlatformDriver);
            const controller = await app.get(TestController);

            expect(controller.service).toBeInstanceOf(GlobalService);
        });
    });

    // Suite 5: Error Handling
    describe('Error handling', () => {
        it('throws when getting a provider that does not exist', async () => {
            @Module({})
            class EmptyModule {}
            const app = await ApplicationFactory.create(EmptyModule, mockPlatformDriver);
            await expect(app.get('UNKNOWN_TOKEN')).rejects.toThrow(/could not be found/);
        });
    });

    // Suite 6: Application Lifecycle and Events
    describe('Application Lifecycle & Events', () => {
        it('calls platform driver "on" when start() is called', async () => {
            @Controller()
            class EventsController {
                @OnMock('playerConnect') onConnect() {}
            }
            @Module({ controllers: [EventsController] })
            class TestModule {}

            const app = await ApplicationFactory.create(TestModule, mockPlatformDriver);
            expect(mockPlatformDriver.on).not.toHaveBeenCalled();
            await app.start();
            expect(mockPlatformDriver.on).toHaveBeenCalledTimes(1);
            expect(mockPlatformDriver.on).toHaveBeenCalledWith('playerConnect', expect.any(Function));
        });

        it('adopts players already connected when start() is called', async () => {
            @Module({})
            class TestModule {}

            mockPlatformDriver.onPlayerJoin = jest.fn();
            mockPlatformDriver.getConnectedPlayers = jest.fn(() => [3, 7]);

            const app = await ApplicationFactory.create(TestModule, mockPlatformDriver);
            await app.start();

            const registry = await app.get(PlayerRegistry);
            expect(registry.list().map((player) => player.source)).toEqual([3, 7]);
        });
    });

    // Suite 7: Event Parameter Injection
    describe('Event Parameter Injection', () => {
        async function startWithPlayer(module: Type): Promise<{ dispatcher: jest.Mock; player: unknown }> {
            mockPlatformDriver.onPlayerJoin = jest.fn();
            mockPlatformDriver.getConnectedPlayers = jest.fn(() => [1]);
            mockPlatformDriver.getInvocationSource = jest.fn(() => 1);

            const app = await ApplicationFactory.create(module, mockPlatformDriver);
            await app.start();

            const registry = await app.get(PlayerRegistry);

            return {
                dispatcher: (mockPlatformDriver.onClient as jest.Mock).mock.calls[0][1],
                player: registry.get(1),
            };
        }

        it('injects @Player decorated param (full object)', async () => {
            const handlerSpy = jest.fn();
            @Controller()
            class TestController {
                @OnClientMock('test:event')
                onTest(@Player() player: any) {
                    handlerSpy(player);
                }
            }
            @Module({ controllers: [TestController] })
            class TestModule {}

            const { dispatcher, player } = await startWithPlayer(TestModule);
            await dispatcher(1, 'unused');
            expect(player).toBeDefined();
            expect(handlerSpy).toHaveBeenCalledWith(player);
        });

        it('injects @Player("key") property', async () => {
            const handlerSpy = jest.fn();
            @Controller()
            class TestController {
                @OnClientMock('test:event')
                onTest(@Player('source') playerSource: number) {
                    handlerSpy(playerSource);
                }
            }
            @Module({ controllers: [TestController] })
            class TestModule {}

            const { dispatcher } = await startWithPlayer(TestModule);
            await dispatcher(1);
            expect(handlerSpy).toHaveBeenCalledWith(1);
        });

        it('injects multiple decorated parameters in the correct order', async () => {
            const mockPayload = { reason: 'testing', duration: 10 };
            const handlerSpy = jest.fn();
            @Controller()
            class TestController {
                @OnClientMock('test:event')
                testEvent(
                    @Payload('reason') reason: string,
                    @Player() player: any,
                    @Param('duration') duration: number,
                ) {
                    handlerSpy(reason, player, duration);
                }
            }
            @Module({ controllers: [TestController] })
            class TestModule {}

            const { dispatcher, player } = await startWithPlayer(TestModule);
            await dispatcher(1, mockPayload);
            expect(handlerSpy).toHaveBeenCalledWith('testing', player, 10);
        });
    });

    // Suite 8: Provider Injection (not only in controller)
    describe('Provider-to-provider injection', () => {
        it('injects a provider inside another provider', async () => {
            @Injectable()
            class ServiceA {}
            @Injectable()
            class ServiceB {
                constructor(public readonly a: ServiceA) {}
            }
            @Controller()
            class TestController {
                constructor(public readonly b: ServiceB) {}
            }
            @Module({ providers: [ServiceA, ServiceB], controllers: [TestController] })
            class TestModule {}

            const app = await ApplicationFactory.create(TestModule, mockPlatformDriver);
            const ctrl = await app.get(TestController);
            expect(ctrl.b).toBeInstanceOf(ServiceB);
            expect(ctrl.b.a).toBeInstanceOf(ServiceA);
        });
    });

    describe('Cycle detection', () => {
        it('detects a real constructor-injection cycle instead of overflowing the stack', async () => {
            @Injectable()
            class A {
                constructor(public readonly b: any) {}
            }
            @Injectable()
            class B {
                constructor(public readonly a: A) {}
            }
            Reflect.defineMetadata('design:paramtypes', [B], A);
            Reflect.defineMetadata('design:paramtypes', [A], B);

            @Module({ providers: [A, B] })
            class TestModule {}

            await expect(ApplicationFactory.create(TestModule, mockPlatformDriver)).rejects.toThrow(
                /Circular dependency detected/,
            );
        });

        it('does not mistake a shared dependency for a cycle', async () => {
            @Injectable()
            class Shared {}
            @Injectable()
            class Left {
                constructor(public readonly shared: Shared) {}
            }
            @Injectable()
            class Right {
                constructor(public readonly shared: Shared) {}
            }
            @Controller()
            class DiamondController {
                constructor(
                    public readonly left: Left,
                    public readonly right: Right,
                ) {}
            }

            @Module({ providers: [Left, Right, Shared], controllers: [DiamondController] })
            class TestModule {}

            const app = await ApplicationFactory.create(TestModule, mockPlatformDriver);
            const ctrl = await app.get(DiamondController);

            expect(ctrl.left.shared).toBe(ctrl.right.shared);
        });

        it('does not mistake a useFactory diamond for a cycle', async () => {
            const LEAF = Symbol('LEAF');
            const LEFT = Symbol('LEFT');
            const RIGHT = Symbol('RIGHT');
            const ROOT = Symbol('ROOT');

            @Module({
                providers: [
                    {
                        provide: ROOT,
                        useFactory: (l: unknown, r: unknown) => ({ l, r }),
                        inject: [{ token: LEFT }, { token: RIGHT }],
                    },
                    { provide: LEFT, useFactory: (leaf: unknown) => ({ leaf }), inject: [{ token: LEAF }] },
                    { provide: RIGHT, useFactory: (leaf: unknown) => ({ leaf }), inject: [{ token: LEAF }] },
                    { provide: LEAF, useFactory: () => ({ id: 'leaf' }) },
                ],
            })
            class TestModule {}

            const app = await ApplicationFactory.create(TestModule, mockPlatformDriver);
            const root = (await app.get<any>(ROOT)) as { l: { leaf: unknown }; r: { leaf: unknown } };

            expect(root.l.leaf).toBe(root.r.leaf);
        });
    });

    describe('Aspects', () => {
        it('weaves an aspect declared as a provider into matching providers and controllers', async () => {
            const calls: string[] = [];

            @Injectable()
            class GreetingService {
                public greet(name: string): string {
                    return `hello ${name}`;
                }
            }

            @Controller()
            class GreetingController {
                constructor(public readonly greeting: GreetingService) {}

                public handle(): string {
                    return this.greeting.greet('world');
                }
            }

            @Aspect()
            @Injectable()
            class ShoutingAspect {
                @Around({ classes: 'GreetingService', methods: 'greet' })
                public shout(joinPoint: JoinPoint): unknown {
                    calls.push(`${joinPoint.className}.${joinPoint.methodName}`);

                    return String(joinPoint.proceed()).toUpperCase();
                }
            }

            @Module({
                providers: [GreetingService, ShoutingAspect],
                controllers: [GreetingController],
            })
            class TestModule {}

            const app = await ApplicationFactory.create(TestModule, mockPlatformDriver);
            const ctrl = await app.get(GreetingController);

            expect(ctrl.handle()).toBe('HELLO WORLD');
            expect(calls).toEqual(['GreetingService.greet']);
        });

        it('does not weave anything when no aspect matches', async () => {
            @Injectable()
            class PlainService {
                public value(): number {
                    return 1;
                }
            }

            @Module({ providers: [PlainService] })
            class TestModule {}

            const app = await ApplicationFactory.create(TestModule, mockPlatformDriver);
            const service = await app.get(PlainService);

            expect(Object.getOwnPropertyNames(service)).not.toContain('value');
            expect(service.value()).toBe(1);
        });
    });

    describe('Ticks, intervals and state bags', () => {
        const OnOwnState = createStateBagDecorator('own');

        class DenyGuard implements Guard {
            public canActivate(_context: ExecutionContext): boolean {
                return false;
            }
        }

        function createLoopDriver(kind: 'client' | 'server' = 'client') {
            const callbacks = new Set<() => void>();
            const clearTick = jest.fn();
            const removeStateBag = jest.fn();
            const driver: IPlatformDriver = {
                on: jest.fn(),
                emit: jest.fn(),
                ...(kind === 'client' ? { onServer: jest.fn(), emitServer: jest.fn() } : { onClient: jest.fn() }),
                onTick: jest.fn((callback: () => void) => {
                    callbacks.add(callback);

                    return () => {
                        clearTick();
                        callbacks.delete(callback);
                    };
                }),
                ...(kind === 'client' ? { onStateBagChange: jest.fn(() => removeStateBag) } : {}),
            };
            const runTick = () => {
                for (const callback of [...callbacks]) {
                    callback();
                }
            };

            return { driver, clearTick, removeStateBag, runTick };
        }

        let warn: jest.SpyInstance;
        let info: jest.SpyInstance;
        let error: jest.SpyInstance;

        beforeEach(() => {
            warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
            info = jest.spyOn(console, 'info').mockImplementation(() => {});
            error = jest.spyOn(console, 'error').mockImplementation(() => {});
        });

        afterEach(() => {
            warn.mockRestore();
            info.mockRestore();
            error.mockRestore();
            jest.useRealTimers();
        });

        it('runs the tick, interval and state bag unsubscribes on close before onAppShutdown', async () => {
            const order: string[] = [];
            const realClearInterval = global.clearInterval;
            const clearInterval = jest.spyOn(global, 'clearInterval');

            @Controller()
            class LoopController {
                @OnTick()
                public onTick() {}

                @Every(1000)
                public onInterval() {}

                @OnOwnState('isDead')
                public onDead() {}

                public onAppShutdown() {
                    order.push('shutdown');
                }
            }

            @Module({ controllers: [LoopController] })
            class TestModule {}

            const { driver, clearTick, removeStateBag } = createLoopDriver();
            clearTick.mockImplementation(() => order.push('tick'));
            removeStateBag.mockImplementation(() => order.push('stateBag'));
            clearInterval.mockImplementation((handle) => {
                order.push('interval');
                realClearInterval(handle);
            });

            const app = await ApplicationFactory.create(TestModule, driver);
            await app.start();
            await app.close();
            clearInterval.mockRestore();

            expect(order).toEqual(['tick', 'interval', 'stateBag', 'shutdown']);
        });

        it('runs the tick of a controller with a class-level denying guard', async () => {
            const ticked = jest.fn();

            @UseGuards(DenyGuard)
            @Controller()
            class GuardedController {
                @OnTick()
                public onTick() {
                    ticked();
                }
            }

            @Module({ providers: [DenyGuard], controllers: [GuardedController] })
            class TestModule {}

            const { driver, runTick } = createLoopDriver();
            const app = await ApplicationFactory.create(TestModule, driver);
            await app.start();

            runTick();

            expect(ticked).toHaveBeenCalledTimes(1);
        });

        it('throws on start when two controllers declare the same loop name', async () => {
            @Controller()
            class FirstController {
                @OnTick({ name: 'shared' })
                public onTick() {}
            }

            @Controller()
            class SecondController {
                @OnTick({ name: 'shared' })
                public onTick() {}
            }

            @Module({ controllers: [FirstController, SecondController] })
            class TestModule {}

            const { driver } = createLoopDriver();
            const app = await ApplicationFactory.create(TestModule, driver);

            await expect(app.start()).rejects.toThrow(/FirstController.*SecondController/);
        });

        it('stops running named loops on close and leaves stopped ones untouched', async () => {
            @Controller()
            class LoopController {
                @OnTick({ name: 'running' })
                public onRunning() {}

                @OnTick({ name: 'stopped' })
                public onStopped() {}
            }

            @Module({ controllers: [LoopController] })
            class TestModule {}

            const { driver, clearTick } = createLoopDriver();
            const app = await ApplicationFactory.create(TestModule, driver);
            await app.start();

            const registry = await app.get(TickRegistry);
            registry.stop('stopped');
            expect(clearTick).toHaveBeenCalledTimes(1);

            await app.close();

            expect(clearTick).toHaveBeenCalledTimes(2);
        });

        it('injects the TickRegistry the binder filled', async () => {
            @Controller()
            class LoopController {
                constructor(public readonly ticks: TickRegistry) {}

                @OnTick({ name: 'visuals', autoStart: false })
                public onVisuals() {}
            }

            @Module({ controllers: [LoopController] })
            class TestModule {}

            const { driver } = createLoopDriver();
            const app = await ApplicationFactory.create(TestModule, driver);
            await app.start();

            const controller = await app.get(LoopController);

            expect(controller.ticks).toBe(await app.get(TickRegistry));
            expect(controller.ticks.start('visuals')).toBe(true);
            expect(controller.ticks.isRunning('visuals')).toBe(true);
        });

        it.each(['client', 'server'] as const)(
            'starts and stops a named tick and interval with a %s-like driver',
            async (kind) => {
                jest.useFakeTimers();
                const ticked = jest.fn();
                const fired = jest.fn();

                @Controller()
                class LoopController {
                    @OnTick({ name: 'tick', autoStart: false })
                    public onTick() {
                        ticked();
                    }

                    @Every(1000, { name: 'every', autoStart: false })
                    public onEvery() {
                        fired();
                    }
                }

                @Module({ controllers: [LoopController] })
                class TestModule {}

                const { driver, runTick } = createLoopDriver(kind);
                const app = await ApplicationFactory.create(TestModule, driver);
                await app.start();

                const registry = await app.get(TickRegistry);

                runTick();
                jest.advanceTimersByTime(1000);
                expect(ticked).not.toHaveBeenCalled();
                expect(fired).not.toHaveBeenCalled();

                expect(registry.start('tick')).toBe(true);
                expect(registry.start('every')).toBe(true);
                runTick();
                jest.advanceTimersByTime(1000);
                expect(ticked).toHaveBeenCalledTimes(1);
                expect(fired).toHaveBeenCalledTimes(1);

                expect(registry.stop('tick')).toBe(true);
                expect(registry.stop('every')).toBe(true);
                runTick();
                jest.advanceTimersByTime(1000);
                expect(ticked).toHaveBeenCalledTimes(1);
                expect(fired).toHaveBeenCalledTimes(1);
            },
        );
    });
});
