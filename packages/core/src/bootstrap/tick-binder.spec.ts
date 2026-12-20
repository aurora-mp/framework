import 'reflect-metadata';
import { TickBinder } from './tick-binder';
import { TickRegistry } from './tick-registry';
import { Every, OnTick } from '../decorators';
import type { IPlatformDriver } from '../interfaces';
import type { Type } from '../types';

type Ctor = new (...args: any[]) => object;
const bind = (ctor: Ctor) => [ctor as Type, new ctor() as Record<string, unknown>] as [Type, Record<string, unknown>];

const flush = () => new Promise((resolve) => setImmediate(resolve));

function createTickDriver(supported = true) {
    const callbacks = new Set<() => void>();
    const clear = jest.fn();
    const onTick = jest.fn((callback: () => void) => {
        callbacks.add(callback);

        return () => {
            clear();
            callbacks.delete(callback);
        };
    });
    const driver: IPlatformDriver = {
        on: jest.fn(),
        emit: jest.fn(),
        ...(supported ? { onTick } : {}),
    };
    const runTick = () => {
        for (const callback of [...callbacks]) {
            callback();
        }
    };

    return { driver, onTick, clear, runTick, callbacks };
}

function createBinder(driver: IPlatformDriver, registry = new TickRegistry()) {
    return { binder: new TickBinder(driver, () => console, registry), registry };
}

describe('TickBinder', () => {
    let warn: jest.SpyInstance;
    let error: jest.SpyInstance;

    beforeEach(() => {
        warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
        error = jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        warn.mockRestore();
        error.mockRestore();
        jest.useRealTimers();
    });

    it('passes a tick method to driver.onTick and invokes it on the instance', () => {
        const seen: unknown[] = [];

        class TestController {
            @OnTick()
            public onTick() {
                seen.push(this);
            }
        }

        const { driver, onTick, runTick } = createTickDriver();
        const pair = bind(TestController);
        const unsubscribers = createBinder(driver).binder.bindControllerTicks([pair]);

        expect(onTick).toHaveBeenCalledTimes(1);
        expect(unsubscribers).toHaveLength(1);

        runTick();

        expect(seen).toEqual([pair[1]]);
    });

    it('fires an @Every method on its interval and stops after unsubscribe', () => {
        jest.useFakeTimers();
        const fired = jest.fn();

        class TestController {
            @Every(1000)
            public onInterval() {
                fired();
            }
        }

        const { driver } = createTickDriver();
        const [unsubscribe] = createBinder(driver).binder.bindControllerTicks([bind(TestController)]);

        jest.advanceTimersByTime(1000);
        expect(fired).toHaveBeenCalledTimes(1);

        unsubscribe!();
        jest.advanceTimersByTime(3000);
        expect(fired).toHaveBeenCalledTimes(1);
    });

    it('logs a throwing tick once until it succeeds, then re-arms', () => {
        let shouldThrow = true;

        class TestController {
            @OnTick()
            public onTick() {
                if (shouldThrow) {
                    throw new Error('boom');
                }
            }
        }

        const { driver, runTick } = createTickDriver();
        createBinder(driver).binder.bindControllerTicks([bind(TestController)]);

        runTick();
        runTick();
        runTick();
        expect(error).toHaveBeenCalledTimes(1);
        expect(String(error.mock.calls[0]![0])).toContain('Tick "TestController.onTick" failed');

        shouldThrow = false;
        runTick();
        shouldThrow = true;
        runTick();
        expect(error).toHaveBeenCalledTimes(2);
    });

    it('catches and logs a rejecting async tick once', async () => {
        class TestController {
            @OnTick()
            public async onTick() {
                throw new Error('async boom');
            }
        }

        const { driver, runTick } = createTickDriver();
        createBinder(driver).binder.bindControllerTicks([bind(TestController)]);

        runTick();
        runTick();
        await flush();

        expect(error).toHaveBeenCalledTimes(1);
        expect(String(error.mock.calls[0]![0])).toContain('async boom');
    });

    it('warns and returns no unsubscribe when the driver has no onTick', () => {
        class TestController {
            @OnTick()
            public onTick() {}
        }

        const { driver } = createTickDriver(false);
        const unsubscribers = createBinder(driver).binder.bindControllerTicks([bind(TestController)]);

        expect(unsubscribers).toHaveLength(0);
        expect(warn).toHaveBeenCalledTimes(1);
    });

    describe('named loops', () => {
        it('does not pass an autoStart: false tick to onTick until registry.start', () => {
            class TestController {
                @OnTick({ name: 'visuals', autoStart: false })
                public onTick() {}
            }

            const { driver, onTick } = createTickDriver();
            const { binder, registry } = createBinder(driver);
            binder.bindControllerTicks([bind(TestController)]);

            expect(onTick).not.toHaveBeenCalled();
            expect(registry.isRunning('visuals')).toBe(false);

            expect(registry.start('visuals')).toBe(true);
            expect(onTick).toHaveBeenCalledTimes(1);
            expect(registry.isRunning('visuals')).toBe(true);
        });

        it('starts an autoStart named loop at bind time', () => {
            class TestController {
                @OnTick({ name: 'auto' })
                public onTick() {}
            }

            const { driver, onTick } = createTickDriver();
            const { binder, registry } = createBinder(driver);
            binder.bindControllerTicks([bind(TestController)]);

            expect(onTick).toHaveBeenCalledTimes(1);
            expect(registry.isRunning('auto')).toBe(true);
        });

        it('throws on a duplicate name, naming both controllers', () => {
            class FirstController {
                @OnTick({ name: 'shared' })
                public onTick() {}
            }

            class SecondController {
                @Every(500, { name: 'shared' })
                public onInterval() {}
            }

            const { driver, onTick } = createTickDriver();
            const { binder } = createBinder(driver);

            expect(() => binder.bindControllerTicks([bind(FirstController), bind(SecondController)])).toThrow(
                /FirstController.*SecondController/,
            );
            expect(onTick).not.toHaveBeenCalled();
        });

        it('stops a running named loop on unsubscribe and leaves a stopped one untouched', () => {
            class TestController {
                @OnTick({ name: 'running' })
                public onRunning() {}

                @OnTick({ name: 'stopped' })
                public onStopped() {}
            }

            const { driver, clear } = createTickDriver();
            const { binder, registry } = createBinder(driver);
            const unsubscribers = binder.bindControllerTicks([bind(TestController)]);

            registry.stop('stopped');
            expect(clear).toHaveBeenCalledTimes(1);

            for (const unsubscribe of unsubscribers) {
                unsubscribe();
            }

            expect(clear).toHaveBeenCalledTimes(2);
            expect(registry.isRunning('running')).toBe(false);
        });

        it('starts and stops a named @Every loop through the registry', () => {
            jest.useFakeTimers();
            const fired = jest.fn();

            class TestController {
                @Every(1000, { name: 'save', autoStart: false })
                public onSave() {
                    fired();
                }
            }

            const { driver } = createTickDriver();
            const { binder, registry } = createBinder(driver);
            binder.bindControllerTicks([bind(TestController)]);

            jest.advanceTimersByTime(2000);
            expect(fired).not.toHaveBeenCalled();

            registry.start('save');
            jest.advanceTimersByTime(2000);
            expect(fired).toHaveBeenCalledTimes(2);

            registry.stop('save');
            jest.advanceTimersByTime(2000);
            expect(fired).toHaveBeenCalledTimes(2);
        });
    });
});
