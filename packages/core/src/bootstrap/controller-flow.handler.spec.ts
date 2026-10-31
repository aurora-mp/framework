import 'reflect-metadata';
import { AspectWeaver } from './aspect-weaver';
import { ControllerFlowHandler } from './controller-flow.handler';
import { Container } from '../di';
import type { ExecutionContext, Guard } from '../interfaces';
import { MethodParamType, EventType, RpcType } from '../enums';
import type { EventMetadata } from '../types';
import { GUARDS_METADATA_KEY } from '../constants';

class TestGuard implements Guard {
    canActivate(_context: ExecutionContext): boolean {
        return true;
    }
}

class DenyGuard implements Guard {
    canActivate(_context: ExecutionContext): boolean {
        return false;
    }
}

class DummyController {
    handle(player: unknown, payload: unknown) {
        return { player, payload };
    }
}

describe('ControllerFlowHandler – Guards', () => {
    let handler: ControllerFlowHandler;
    let container: Container;

    beforeEach(() => {
        container = new Container();
        container.register(TestGuard, new TestGuard());
        container.register(DenyGuard, new DenyGuard());
        handler = new ControllerFlowHandler(container);
    });

    function createMockHandler(guards: Array<new (...args: any[]) => Guard> = []): EventMetadata {
        Reflect.deleteMetadata(GUARDS_METADATA_KEY, DummyController.prototype, 'handle');
        if (guards.length) {
            Reflect.defineMetadata(GUARDS_METADATA_KEY, guards, DummyController.prototype, 'handle');
        }
        return {
            type: EventType.ON_CLIENT,
            name: 'test:event',
            methodName: 'handle',
            guards,
            params: [
                { index: 0, type: MethodParamType.PLAYER, data: undefined },
                { index: 1, type: MethodParamType.PAYLOAD, data: undefined },
            ],
            target: DummyController,
            method: DummyController.prototype.handle,
        } as unknown as EventMetadata;
    }

    function createContext(args: unknown[], methodName: string): ExecutionContext {
        return {
            name: 'test:event',
            args,
            payload: args[1],
            player: args[0],
            getClass: () => DummyController,
            getHandler: () => (DummyController.prototype as any)[methodName],
            getPlayer: () => args[0],
        };
    }

    it('should allow when no guards defined', async () => {
        const meta = createMockHandler();
        const ctx = createContext(['p', 'd'], meta.methodName);

        const ok = await handler.canActivate(ctx);
        expect(ok).toBe(true);
    });

    it('should resolve args and pass when guard returns true', async () => {
        const meta = createMockHandler([TestGuard]);
        const args = ['player1', { data: 42 }];
        const ctx = createContext(args, meta.methodName);

        const resolved = handler.createArgs(ctx, meta);
        expect(resolved).toEqual(args);

        const ok = await handler.canActivate(ctx);
        expect(ok).toBe(true);
    });

    it('should deny when guard returns false', async () => {
        const meta = createMockHandler([DenyGuard]);
        const ctx = createContext(['player1', { data: 42 }], meta.methodName);

        const ok = await handler.canActivate(ctx);
        expect(ok).toBe(false);
    });

    it('should deny if any of multiple guards returns false', async () => {
        const meta = createMockHandler([TestGuard, DenyGuard, TestGuard]);
        const ctx = createContext(['p', 'd'], meta.methodName);

        expect(await handler.canActivate(ctx)).toBe(false);
    });

    it('should allow if all multiple guards return true', async () => {
        const meta = createMockHandler([TestGuard, TestGuard]);
        const ctx = createContext(['p', 'd'], meta.methodName);

        expect(await handler.canActivate(ctx)).toBe(true);
    });

    it('should deny when class-level guard denies', async () => {
        Reflect.defineMetadata(GUARDS_METADATA_KEY, [DenyGuard], DummyController);
        const meta = createMockHandler();
        const ctx = createContext(['p', 'd'], meta.methodName);

        expect(await handler.canActivate(ctx)).toBe(false);

        Reflect.deleteMetadata(GUARDS_METADATA_KEY, DummyController);
    });

    it('should combine class-level and method-level guards (all pass)', async () => {
        Reflect.defineMetadata(GUARDS_METADATA_KEY, [TestGuard], DummyController);
        const meta = createMockHandler([TestGuard]);
        const ctx = createContext(['p', 'd'], meta.methodName);

        expect(await handler.canActivate(ctx)).toBe(true);

        Reflect.deleteMetadata(GUARDS_METADATA_KEY, DummyController);
    });

    describe('createArgs transport layouts', () => {
        const PAYLOAD = (index: number, data?: string) => ({ index, type: MethodParamType.PAYLOAD, data });
        const PLAYER = (index: number) => ({ index, type: MethodParamType.PLAYER, data: undefined });
        const PARAM = (index: number, data: string) => ({ index, type: MethodParamType.PARAM, data });
        const SOURCE = (index: number) => ({ index, type: MethodParamType.SOURCE, data: undefined });

        function resolve(type: unknown, args: unknown[], params: unknown[], player?: unknown, source?: number) {
            const ctx = {
                name: 'test:event',
                args,
                payload: args,
                player,
                source,
                getClass: () => DummyController,
                getHandler: () => DummyController.prototype.handle,
                getPlayer: () => player,
            } as unknown as ExecutionContext;

            return handler.createArgs(ctx, {
                type,
                name: 'test:event',
                methodName: 'handle',
                params,
            } as unknown as EventMetadata);
        }

        it('reads the payload from slot 0 on transports that prepend nothing', () => {
            expect(resolve(EventType.ON_SERVER, [{ health: 100 }], [PAYLOAD(0)])).toEqual([{ health: 100 }]);
            expect(resolve(EventType.ON_NUI, [{ amount: 10 }], [PAYLOAD(0)])).toEqual([{ amount: 10 }]);
            expect(resolve(EventType.ON, [{ a: 1 }], [PAYLOAD(0)])).toEqual([{ a: 1 }]);
            expect(resolve(RpcType.ON_SERVER, [{ q: 1 }], [PAYLOAD(0)])).toEqual([{ q: 1 }]);
        });

        it('reads the payload from slot 1 on transports that prepend the player', () => {
            expect(resolve(EventType.ON_CLIENT, ['p', { health: 100 }], [PLAYER(0), PAYLOAD(1)], 'p')).toEqual([
                'p',
                { health: 100 },
            ]);
            expect(resolve(RpcType.ON_CLIENT, ['p', { q: 1 }], [PLAYER(0), PAYLOAD(1)], 'p')).toEqual(['p', { q: 1 }]);
        });

        it('does not hand the prepended player to an undecorated parameter', () => {
            expect(resolve(EventType.ON_CLIENT, ['p', 'x'], [PLAYER(0)], 'p')).toEqual(['p', 'x']);
            expect(resolve(EventType.ON_CLIENT, ['p', 'a'], [SOURCE(0)], 'p', 7)).toEqual([7, 'a']);
        });

        it('resolves @Param and keyed @Payload off the payload object', () => {
            expect(resolve(EventType.ON_SERVER, [{ x: 42 }], [PARAM(0, 'x')])).toEqual([42]);
            expect(resolve(EventType.ON_NUI, [{ x: 42 }], [PAYLOAD(0, 'x')])).toEqual([42]);
        });

        it('yields undefined rather than an unrelated argument when the payload is not an object', () => {
            expect(resolve(EventType.ON_SERVER, [5], [PARAM(0, 'x')])).toEqual([undefined]);
        });

        it('passes primitive payloads through and parses stringified ones', () => {
            expect(resolve(EventType.ON_SERVER, ['hello'], [PAYLOAD(0)])).toEqual(['hello']);
            expect(resolve(EventType.ON_NUI, ['{"a":1}'], [PAYLOAD(0)])).toEqual([{ a: 1 }]);
        });

        it('passes raw args through untouched when nothing is decorated', () => {
            expect(resolve(EventType.ON_CLIENT, ['p', { a: 1 }], [])).toEqual(['p', { a: 1 }]);
        });
    });

    describe('guard weaving', () => {
        function weave(instance: object): void {
            const weaver = new AspectWeaver(container, handler);
            weaver.arm();
            weaver.weave(instance, DummyController);
        }

        afterEach(() => {
            Reflect.deleteMetadata(GUARDS_METADATA_KEY, DummyController.prototype, 'handle');
        });

        it('should call the real method when guard allows', async () => {
            Reflect.defineMetadata(GUARDS_METADATA_KEY, [TestGuard], DummyController.prototype, 'handle');

            const instance = new DummyController();
            weave(instance);

            expect(await (instance as any).handle('p', 'd')).toEqual({ player: 'p', payload: 'd' });
        });

        it('should block method call when guard denies', async () => {
            Reflect.defineMetadata(GUARDS_METADATA_KEY, [DenyGuard], DummyController.prototype, 'handle');

            const spy = jest.spyOn(DummyController.prototype, 'handle');
            const instance = new DummyController();
            weave(instance);

            expect(await (instance as any).handle('p', 'd')).toBeUndefined();
            expect(spy).not.toHaveBeenCalled();
            spy.mockRestore();
        });

        it('should keep a synchronous call synchronous', () => {
            Reflect.defineMetadata(GUARDS_METADATA_KEY, [TestGuard], DummyController.prototype, 'handle');

            const instance = new DummyController();
            weave(instance);

            expect((instance as any).handle('p', 'd')).toEqual({ player: 'p', payload: 'd' });
        });
    });
});
