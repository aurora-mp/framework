import 'reflect-metadata';
import { AspectWeaver } from './aspect-weaver';
import { ControllerFlowHandler } from './controller-flow.handler';
import { Container } from '../di';
import {
    After,
    AfterReturning,
    Controller,
    AfterThrowing,
    Around,
    Aspect,
    Before,
    SetMetadata,
    UseInterceptors,
} from '../decorators';
import { CONTROLLER_EVENTS_KEY, GUARDS_METADATA_KEY, LOGGER_SERVICE } from '../constants';
import type { ExecutionContext, Guard, ILogger, Interceptor, JoinPoint } from '../interfaces';
import { runWithInvocation } from '../aspect/invocation-context';
import { registerHandlerMetadataKey } from './handler-metadata';
import { Type } from '../types';

const trace: string[] = [];

function isThenable(value: unknown): boolean {
    return typeof (value as PromiseLike<unknown> | undefined)?.then === 'function';
}

class SyncService {
    public double(value: number): number {
        return value * 2;
    }

    public untouched(value: number): number {
        return value + 1;
    }

    public boom(): number {
        throw new Error('boom');
    }
}

class AsyncService {
    public async load(id: string): Promise<string> {
        return `loaded:${id}`;
    }
}

class RejectingService {
    public async load(): Promise<string> {
        throw new Error('async boom');
    }
}

@Aspect()
class TracingAspect {
    @Before({ classes: 'SyncService', methods: 'double' })
    public before(joinPoint: JoinPoint): void {
        trace.push(`before:${joinPoint.methodName}:${String(joinPoint.args[0])}`);
    }

    @AfterReturning({ classes: 'SyncService', methods: 'double' })
    public afterReturning(_joinPoint: JoinPoint, result: unknown): void {
        trace.push(`afterReturning:${String(result)}`);
    }

    @AfterThrowing({ classes: 'SyncService', methods: 'boom' })
    public afterThrowing(_joinPoint: JoinPoint, error: unknown): void {
        trace.push(`afterThrowing:${(error as Error).message}`);
    }

    @After({ classes: 'SyncService', methods: 'boom' })
    public after(joinPoint: JoinPoint): void {
        trace.push(`after:${joinPoint.methodName}`);
    }
}

@Aspect({ order: 1 })
class OuterAspect {
    @Around({ classes: 'SyncService', methods: 'double' })
    public around(joinPoint: JoinPoint): unknown {
        trace.push('outer:in');
        const result = joinPoint.proceed();
        trace.push('outer:out');

        return result;
    }
}

@Aspect({ order: 2 })
class InnerAspect {
    @Around({ classes: 'SyncService', methods: 'double' })
    public around(joinPoint: JoinPoint): unknown {
        trace.push('inner:in');
        const result = joinPoint.proceed();
        trace.push('inner:out');

        return result;
    }
}

@Aspect()
class DoublingAspect {
    @Around({ classes: 'AsyncService', methods: 'load' })
    public async around(joinPoint: JoinPoint): Promise<unknown> {
        const result = await joinPoint.proceed();

        return `${String(result)}!`;
    }
}

@Aspect()
class ArgumentRewritingAspect {
    @Around({ classes: 'SyncService', methods: 'double' })
    public around(joinPoint: JoinPoint): unknown {
        return joinPoint.proceed(10);
    }
}

@Aspect()
class DetachedAuditAspect {
    @AfterReturning({ classes: 'SyncService', methods: 'double' }, { detached: true })
    public async audit(_joinPoint: JoinPoint, result: unknown): Promise<void> {
        trace.push(`detached:${String(result)}`);
    }
}

@Aspect()
class DetachedFailingAspect {
    @AfterReturning({ classes: 'SyncService', methods: 'double' }, { detached: true })
    public async boom(): Promise<void> {
        throw new Error('detached exploded');
    }
}

@Aspect()
class AsyncTracingAspect {
    @Before({ classes: 'SyncService', methods: 'double' })
    public async before(): Promise<void> {
        trace.push('async-before');
    }
}

@Aspect()
class FailingAspect {
    @AfterReturning({ classes: 'SyncService', methods: 'double' })
    public afterReturning(): void {
        throw new Error('advice exploded');
    }
}

class CountingInterceptor implements Interceptor {
    public intercept(joinPoint: JoinPoint): unknown {
        trace.push('interceptor:in');
        const result = joinPoint.proceed();
        trace.push('interceptor:out');

        return result;
    }
}

@UseInterceptors(CountingInterceptor)
class InterceptedService {
    public run(): string {
        trace.push('target');

        return 'ok';
    }
}

class DenyGuard implements Guard {
    public canActivate(_context: ExecutionContext): boolean {
        return false;
    }
}

class GuardedService {
    public run(): string {
        return 'ran';
    }
}

class GuardedAsyncService {
    public async run(): Promise<string> {
        return 'ran';
    }
}

@Aspect()
class PromiseDroppingAspect {
    @Around({ classes: ['AsyncService', 'RejectingService'], methods: 'load' })
    public around(joinPoint: JoinPoint): unknown {
        joinPoint.proceed();

        return 'dropped';
    }
}

describe('AspectWeaver', () => {
    let container: Container;
    let flowHandler: ControllerFlowHandler;
    let logged: string[];

    beforeEach(() => {
        trace.length = 0;
        logged = [];

        const logger: ILogger = {
            debug: () => {},
            info: () => {},
            warn: (message) => logged.push(message),
            error: (message) => logged.push(String(message)),
        };

        container = new Container();
        container.register(LOGGER_SERVICE, logger);
        container.register(CountingInterceptor, new CountingInterceptor());
        container.register(DenyGuard, new DenyGuard());
        flowHandler = new ControllerFlowHandler(container);
    });

    function createWeaver(aspects: Type[] = []): AspectWeaver {
        const weaver = new AspectWeaver(container, flowHandler);

        for (const aspect of aspects) {
            weaver.registerAspect(aspect, new (aspect as new () => object)());
        }

        weaver.arm();

        return weaver;
    }

    it('leaves methods no pointcut matches untouched', () => {
        const instance = new SyncService();
        createWeaver([TracingAspect]).weave(instance, SyncService);

        expect(Object.getOwnPropertyNames(instance)).not.toContain('untouched');
        expect(Object.getOwnPropertyNames(instance)).toContain('double');
    });

    it('keeps a synchronous method synchronous when its advice is synchronous', () => {
        const instance = new SyncService();
        createWeaver([TracingAspect]).weave(instance, SyncService);

        expect(instance.double(2)).toBe(4);
        expect(trace).toEqual(['before:double:2', 'afterReturning:4']);
    });

    it('nests around advice by aspect order, lowest order outermost', () => {
        const instance = new SyncService();
        createWeaver([InnerAspect, OuterAspect]).weave(instance, SyncService);

        instance.double(1);

        expect(trace).toEqual(['outer:in', 'inner:in', 'inner:out', 'outer:out']);
    });

    it('lets around advice replace the arguments through proceed', () => {
        const instance = new SyncService();
        createWeaver([ArgumentRewritingAspect]).weave(instance, SyncService);

        expect(instance.double(1)).toBe(20);
    });

    it('lets around advice transform an asynchronous result', async () => {
        const instance = new AsyncService();
        createWeaver([DoublingAspect]).weave(instance, AsyncService);

        await expect(instance.load('a')).resolves.toBe('loaded:a!');
    });

    it('runs after-throwing and after advice, then rethrows the original error', () => {
        const instance = new SyncService();
        createWeaver([TracingAspect]).weave(instance, SyncService);

        expect(() => instance.boom()).toThrow('boom');
        // @After is declared after @AfterThrowing, so it nests inside it and unwinds first.
        expect(trace).toEqual(['after:boom', 'afterThrowing:boom']);
    });

    it('logs and swallows an error thrown by observational advice', () => {
        const instance = new SyncService();
        createWeaver([FailingAspect]).weave(instance, SyncService);

        expect(instance.double(3)).toBe(6);
        expect(logged.join('\n')).toContain('FailingAspect.afterReturning');
    });

    it('runs interceptors around the target method', () => {
        const instance = new InterceptedService();
        createWeaver().weave(instance, InterceptedService);

        expect(instance.run()).toBe('ok');
        expect(trace).toEqual(['interceptor:in', 'target', 'interceptor:out']);
    });

    it('blocks a call denied by a guard', () => {
        Reflect.defineMetadata(GUARDS_METADATA_KEY, [DenyGuard], GuardedService);

        const instance = new GuardedService();
        createWeaver().weave(instance, GuardedService);

        expect(instance.run()).toBeUndefined();

        Reflect.deleteMetadata(GUARDS_METADATA_KEY, GuardedService);
    });

    it('skips guards the dispatcher already ran', () => {
        Reflect.defineMetadata(GUARDS_METADATA_KEY, [DenyGuard], GuardedService);

        const instance = new GuardedService();
        createWeaver().weave(instance, GuardedService);

        const context = {
            name: 'GuardedService.run',
            args: [],
            getClass: () => GuardedService,
            getHandler: () => instance.run,
            getPlayer: () => undefined,
        } as ExecutionContext;

        expect(
            runWithInvocation(
                { target: instance, methodName: 'run', context, guardsChecked: true },
                () => instance.run(),
            ),
        ).toBe('ran');

        Reflect.deleteMetadata(GUARDS_METADATA_KEY, GuardedService);
    });

    it('does not leak guardsChecked to a method the dispatcher did not target', () => {
        Reflect.defineMetadata(GUARDS_METADATA_KEY, [DenyGuard], GuardedService);

        const guarded = new GuardedService();
        const weaver = createWeaver();
        weaver.weave(guarded, GuardedService);

        const caller = { call: () => guarded.run() };

        const context = {
            name: 'some:event',
            args: [],
            getClass: () => GuardedService,
            getHandler: () => caller.call,
            getPlayer: () => undefined,
        } as ExecutionContext;

        // The dispatcher targets `caller.call`, which is unwoven. The guarded
        // method it calls must still run its own guards.
        const result = runWithInvocation(
            { target: caller, methodName: 'call', context, guardsChecked: true },
            () => caller.call(),
        );

        expect(result).toBeUndefined();

        Reflect.deleteMetadata(GUARDS_METADATA_KEY, GuardedService);
    });

    it('does not re-enter advice when advice calls a woven dependency', () => {
        class Logger {
            public write(message: string): string {
                trace.push(`log:${message}`);
                return message;
            }
        }

        const logger = new Logger();

        @Aspect()
        class LoggingAspect {
            @Around({ classes: '*' })
            public around(joinPoint: JoinPoint): unknown {
                logger.write(joinPoint.methodName);
                return joinPoint.proceed();
            }
        }

        const weaver = createWeaver([LoggingAspect]);
        weaver.weave(logger, Logger);
        const instance = new SyncService();
        weaver.weave(instance, SyncService);

        expect(instance.double(2)).toBe(4);
        expect(trace).toEqual(['log:double']);
    });

    it('does not weave guards onto framework lifecycle hooks', () => {
        class HookedService {
            public onAppInit(): string {
                return 'init';
            }

            public onDetach(): string {
                return 'detach';
            }

            public work(): string {
                return 'work';
            }
        }

        Reflect.defineMetadata(GUARDS_METADATA_KEY, [DenyGuard], HookedService);

        const instance = new HookedService();
        createWeaver().weave(instance, HookedService);

        expect(instance.onAppInit()).toBe('init');
        expect(instance.onDetach()).toBe('detach');
        expect(instance.work()).toBeUndefined();

        Reflect.deleteMetadata(GUARDS_METADATA_KEY, HookedService);
    });

    describe('class-level guards on a controller', () => {
        @Controller()
        class GuardedController {
            public onEvent(): string {
                return this.helper();
            }

            public helper(): string {
                return 'helped';
            }
        }

        Reflect.defineMetadata(CONTROLLER_EVENTS_KEY, [{ methodName: 'onEvent' }], GuardedController);

        beforeEach(() => {
            Reflect.defineMetadata(GUARDS_METADATA_KEY, [DenyGuard], GuardedController);
        });

        afterEach(() => {
            Reflect.deleteMetadata(GUARDS_METADATA_KEY, GuardedController);
            Reflect.deleteMetadata(GUARDS_METADATA_KEY, GuardedController.prototype, 'helper');
        });

        it('still protects a dispatcher-reachable handler', () => {
            const instance = new GuardedController();
            createWeaver().weave(instance, GuardedController);

            expect(instance.onEvent()).toBeUndefined();
        });

        it('leaves a non-handler helper callable from inside a handler', () => {
            const instance = new GuardedController();
            createWeaver().weave(instance, GuardedController);

            expect(instance.helper()).toBe('helped');
        });

        it('still honours a method-level guard on a non-handler helper', () => {
            Reflect.defineMetadata(GUARDS_METADATA_KEY, [DenyGuard], GuardedController.prototype, 'helper');

            const instance = new GuardedController();
            createWeaver().weave(instance, GuardedController);

            expect(instance.helper()).toBeUndefined();
        });

        it('protects a handler registered under an externally registered key', () => {
            const EXTERNAL_KEY = 'spec:external:handler';
            registerHandlerMetadataKey(EXTERNAL_KEY);

            @Controller()
            class ExternalController {
                public run(): string {
                    return 'ran';
                }

                public helper(): string {
                    return 'helped';
                }
            }

            Reflect.defineMetadata(EXTERNAL_KEY, { methodName: 'run' }, ExternalController.prototype, 'run');
            Reflect.defineMetadata(GUARDS_METADATA_KEY, [DenyGuard], ExternalController);

            const instance = new ExternalController();
            createWeaver().weave(instance, ExternalController);

            expect(instance.run()).toBeUndefined();
            expect(instance.helper()).toBe('helped');

            Reflect.deleteMetadata(GUARDS_METADATA_KEY, ExternalController);
        });
    });

    it('still protects every method of a non-controller class', () => {
        class GuardedPlainService {
            public anything(): string {
                return 'ran';
            }
        }

        Reflect.defineMetadata(GUARDS_METADATA_KEY, [DenyGuard], GuardedPlainService);

        const instance = new GuardedPlainService();
        createWeaver().weave(instance, GuardedPlainService);

        expect(instance.anything()).toBeUndefined();

        Reflect.deleteMetadata(GUARDS_METADATA_KEY, GuardedPlainService);
    });

    it('gives guards a synthetic context with no player on a non-dispatcher call', () => {
        let seen: ExecutionContext | undefined;

        class RecordingGuard implements Guard {
            public canActivate(context: ExecutionContext): boolean {
                seen = context;
                return true;
            }
        }

        container.register(RecordingGuard, new RecordingGuard());
        Reflect.defineMetadata(GUARDS_METADATA_KEY, [RecordingGuard], GuardedService);

        const instance = new GuardedService();
        createWeaver().weave(instance, GuardedService);
        instance.run();

        expect(seen?.synthetic).toBe(true);
        expect(seen?.getPlayer()).toBeUndefined();
        expect(seen?.player).toBeUndefined();

        Reflect.deleteMetadata(GUARDS_METADATA_KEY, GuardedService);
    });

    it('settles a denied call as a promise once the method is observed returning one', async () => {
        let allow = true;

        class ToggleGuard implements Guard {
            public canActivate(): boolean {
                return allow;
            }
        }

        // Deliberately not declared `async`, so the weaver cannot tell up front.
        class LazyAsyncService {
            public load(): Promise<string> {
                return Promise.resolve('loaded');
            }
        }

        container.register(ToggleGuard, new ToggleGuard());
        Reflect.defineMetadata(GUARDS_METADATA_KEY, [ToggleGuard], LazyAsyncService);

        const instance = new LazyAsyncService();
        createWeaver().weave(instance, LazyAsyncService);

        // First call is allowed, so the weaver sees a thenable come back.
        await expect(instance.load()).resolves.toBe('loaded');

        allow = false;
        const denied = instance.load() as unknown;

        expect(isThenable(denied)).toBe(true);
        await expect(denied as Promise<unknown>).resolves.toBeUndefined();

        Reflect.deleteMetadata(GUARDS_METADATA_KEY, LazyAsyncService);
    });

    it('still returns undefined when a promise-returning method is denied before it ever ran', () => {
        class NeverRunService {
            public load(): Promise<string> {
                return Promise.resolve('loaded');
            }
        }

        Reflect.defineMetadata(GUARDS_METADATA_KEY, [DenyGuard], NeverRunService);

        const instance = new NeverRunService();
        createWeaver().weave(instance, NeverRunService);

        // Documented limitation: nothing has taught the weaver yet.
        expect(instance.load() as unknown).toBeUndefined();

        Reflect.deleteMetadata(GUARDS_METADATA_KEY, NeverRunService);
    });

    it('never advises an aspect itself', () => {
        const instance = new TracingAspect();
        createWeaver([TracingAspect]).weave(instance, TracingAspect);

        expect(Object.getOwnPropertyNames(instance)).toHaveLength(0);
    });

    it('weaves an instance only once', () => {
        const instance = new SyncService();
        const weaver = createWeaver([OuterAspect]);

        weaver.weave(instance, SyncService);
        weaver.weave(instance, SyncService);

        instance.double(1);

        expect(trace).toEqual(['outer:in', 'outer:out']);
    });

    it('defers weaving until armed', () => {
        const instance = new SyncService();
        const weaver = new AspectWeaver(container, flowHandler);

        weaver.weave(instance, SyncService);
        expect(Object.getOwnPropertyNames(instance)).not.toContain('double');

        weaver.registerAspect(OuterAspect, new OuterAspect());
        weaver.arm();

        expect(Object.getOwnPropertyNames(instance)).toContain('double');
    });

    it('exposes the dispatcher context to advice', () => {
        let seen: ExecutionContext | undefined;

        @Aspect()
        class ContextAspect {
            @Before({ classes: 'SyncService', methods: 'double' })
            public before(joinPoint: JoinPoint): void {
                seen = joinPoint.context;
            }
        }

        const instance = new SyncService();
        createWeaver([ContextAspect]).weave(instance, SyncService);

        const context = {
            name: 'some:event',
            args: [2],
            getClass: () => SyncService,
            getHandler: () => instance.double,
            getPlayer: () => undefined,
        } as ExecutionContext;

        runWithInvocation({ target: instance, methodName: 'double', context, guardsChecked: true }, () =>
            instance.double(2),
        );

        expect(seen?.name).toBe('some:event');
    });

    it('settles a denied async method as a promise rather than undefined', async () => {
        Reflect.defineMetadata(GUARDS_METADATA_KEY, [DenyGuard], GuardedAsyncService);

        const instance = new GuardedAsyncService();
        createWeaver().weave(instance, GuardedAsyncService);

        // Chained rather than awaited: `.then` on a bare undefined would throw.
        await expect(instance.run().then((value) => value)).resolves.toBeUndefined();

        Reflect.deleteMetadata(GUARDS_METADATA_KEY, GuardedAsyncService);
    });

    it('reports around advice that discards the promise returned by proceed', () => {
        const instance = new AsyncService();
        createWeaver([PromiseDroppingAspect]).weave(instance, AsyncService);

        expect(instance.load('a') as unknown).toBe('dropped');
        expect(logged.join(' ')).toContain('discarded the promise returned by proceed()');
    });

    it('reports the rejection of a promise that around advice discarded', async () => {
        const instance = new RejectingService();
        createWeaver([PromiseDroppingAspect]).weave(instance, RejectingService);

        expect(instance.load() as unknown).toBe('dropped');

        await Promise.resolve();
        await Promise.resolve();

        expect(logged.join(' ')).toContain('async boom');
    });

    it('keeps a sync method sync when async advice is detached', () => {
        const instance = new SyncService();
        createWeaver([DetachedAuditAspect]).weave(instance, SyncService);

        expect(instance.double(2)).toBe(4);
        expect(logged).toEqual([]);
    });

    it('reports a detached advice rejection without disturbing the call', async () => {
        const instance = new SyncService();
        createWeaver([DetachedFailingAspect]).weave(instance, SyncService);

        expect(instance.double(3)).toBe(6);

        await Promise.resolve();
        await Promise.resolve();

        expect(logged.join(' ')).toContain('detached exploded');
    });

    it('warns when async advice is woven into a synchronous method', () => {
        const instance = new SyncService();
        createWeaver([AsyncTracingAspect]).weave(instance, SyncService);

        expect(logged.join(' ')).toContain('is synchronous, but async advice');
        expect(logged.join(' ')).toContain('AsyncTracingAspect.before');
    });

    it('does not warn when async advice is woven into an async method', () => {
        const instance = new AsyncService();
        createWeaver([DoublingAspect]).weave(instance, AsyncService);

        expect(logged).toEqual([]);
    });

    it('rejects detached around advice at declaration time', () => {
        expect(() => {
            @Aspect()
            class BadDetachedAspect {
                @Around({ classes: 'SyncService' }, { detached: true })
                public around(joinPoint: JoinPoint): unknown {
                    return joinPoint.proceed();
                }
            }

            return BadDetachedAspect;
        }).toThrow('cannot be detached');
    });

    it('gives metadata-selected advice the marker and the unwoven signature', () => {
        const KEY = 'spec:audit';
        let marker: unknown;
        let source = '';

        class MarkedService {
            @SetMetadata(KEY, { action: 'spawn' })
            public run(alpha: number, beta: string): string {
                return `${alpha}:${beta}`;
            }
        }

        @Aspect()
        class MarkerAspect {
            @Around({ metadata: KEY })
            public around(joinPoint: JoinPoint): unknown {
                marker = Reflect.getMetadata(KEY, joinPoint.targetClass.prototype, joinPoint.methodName);
                source = String((joinPoint.targetClass.prototype as Record<string, unknown>)[joinPoint.methodName]);

                return joinPoint.proceed();
            }
        }

        const instance = new MarkedService();
        createWeaver([MarkerAspect]).weave(instance, MarkedService);

        expect(instance.run(1, 'a')).toBe('1:a');
        expect(marker).toEqual({ action: 'spawn' });
        // The weaver replaces the method on the instance, so the prototype still
        // carries the real signature for parameter-name recovery.
        expect(source).toContain('alpha');
        expect(source).toContain('beta');
    });

    it('shares state between advice applied to the same call', () => {
        @Aspect()
        class StatefulAspect {
            @Before({ classes: 'SyncService', methods: 'double' })
            public before(joinPoint: JoinPoint): void {
                joinPoint.state['seen'] = joinPoint.args[0];
            }

            @AfterReturning({ classes: 'SyncService', methods: 'double' })
            public after(joinPoint: JoinPoint): void {
                trace.push(`state:${String(joinPoint.state['seen'])}`);
            }
        }

        const instance = new SyncService();
        createWeaver([StatefulAspect]).weave(instance, SyncService);

        instance.double(7);

        expect(trace).toEqual(['state:7']);
    });

    it('gives two concurrent calls their own state', async () => {
        class SlowService {
            public async work(id: number): Promise<number> {
                await new Promise((resolve) => setTimeout(resolve, id === 1 ? 20 : 1));

                return id;
            }
        }

        @Aspect()
        class ConcurrentAspect {
            @Before({ classes: 'SlowService' })
            public before(joinPoint: JoinPoint): void {
                joinPoint.state['id'] = joinPoint.args[0];
            }

            @AfterReturning({ classes: 'SlowService' })
            public after(joinPoint: JoinPoint): void {
                trace.push(`done:${String(joinPoint.state['id'])}`);
            }
        }

        const instance = new SlowService();
        createWeaver([ConcurrentAspect]).weave(instance, SlowService);

        await Promise.all([instance.work(1), instance.work(2)]);

        // Interleaved on purpose: a field on the aspect would report the same
        // id twice, per-invocation state reports each call's own.
        expect(trace).toEqual(['done:2', 'done:1']);
    });

    it('keeps a sync method sync while detached async advice writes later', async () => {
        @Aspect()
        class DetachedPairAspect {
            @Before({ classes: 'SyncService', methods: 'double' }, { detached: true })
            public capture(joinPoint: JoinPoint): void {
                joinPoint.state['input'] = joinPoint.args[0];
            }

            @AfterReturning({ classes: 'SyncService', methods: 'double' }, { detached: true })
            public async write(joinPoint: JoinPoint, result: unknown): Promise<void> {
                await Promise.resolve();
                trace.push(`wrote:${String(joinPoint.state['input'])}:${String(result)}`);
            }
        }

        const instance = new SyncService();
        createWeaver([DetachedPairAspect]).weave(instance, SyncService);

        expect(instance.double(4)).toBe(8);
        expect(trace).toEqual([]);
        expect(logged).toEqual([]);

        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();

        expect(trace).toEqual(['wrote:4:8']);
    });

    it('rejects proceed() from advice that is not around advice', () => {
        @Aspect()
        class BadAspect {
            @Before({ classes: 'SyncService', methods: 'double' })
            public before(joinPoint: JoinPoint): void {
                joinPoint.proceed();
            }
        }

        const instance = new SyncService();
        createWeaver([BadAspect]).weave(instance, SyncService);

        expect(() => instance.double(1)).toThrow('proceed() is only available to @Around advice and interceptors.');
    });
});
