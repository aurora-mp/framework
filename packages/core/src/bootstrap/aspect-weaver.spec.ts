import 'reflect-metadata';
import { AspectWeaver } from './aspect-weaver';
import { ControllerFlowHandler } from './controller-flow.handler';
import { Container } from '../di';
import { After, AfterReturning, AfterThrowing, Around, Aspect, Before, UseInterceptors } from '../decorators';
import { GUARDS_METADATA_KEY, LOGGER_SERVICE } from '../constants';
import type { ExecutionContext, Guard, ILogger, Interceptor, JoinPoint } from '../interfaces';
import { runWithInvocation } from '../aspect';
import { Type } from '../types';

const trace: string[] = [];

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
