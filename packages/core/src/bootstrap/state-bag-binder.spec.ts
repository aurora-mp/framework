import 'reflect-metadata';
import { StateBagBinder } from './state-bag-binder';
import { createStateBagDecorator } from '../decorators';
import type { IPlatformDriver } from '../interfaces';
import type { Type } from '../types';

type Ctor = new (...args: any[]) => object;
const bind = (ctor: Ctor) => [ctor as Type, new ctor() as Record<string, unknown>] as [Type, Record<string, unknown>];

const OnOwnState = createStateBagDecorator('own');
const OnAnyState = createStateBagDecorator('any');

type StateBagCallback = (bagName: string, key: string, value: unknown) => void;

function createStateBagDriver(supported = true) {
    const remove = jest.fn();
    const onStateBagChange = jest.fn((_key: string, _scope: string, _callback: StateBagCallback) => remove);
    const driver: IPlatformDriver = {
        on: jest.fn(),
        emit: jest.fn(),
        ...(supported ? { onStateBagChange } : {}),
    };

    return { driver, onStateBagChange, remove };
}

describe('StateBagBinder', () => {
    let warn: jest.SpyInstance;
    let error: jest.SpyInstance;

    beforeEach(() => {
        warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
        error = jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        warn.mockRestore();
        error.mockRestore();
    });

    it('registers (key, scope) and forwards (value) for own and (bagName, key, value) for any', () => {
        const own = jest.fn();
        const any = jest.fn();

        class TestController {
            @OnOwnState('isDead')
            public onOwn(value: unknown) {
                own(value);
            }

            @OnAnyState('fuel')
            public onAny(bagName: string, key: string, value: unknown) {
                any(bagName, key, value);
            }
        }

        const { driver, onStateBagChange, remove } = createStateBagDriver();
        const unsubscribers = new StateBagBinder(driver, () => console).bindControllerStateBags([
            bind(TestController),
        ]);

        expect(onStateBagChange).toHaveBeenCalledTimes(2);
        expect(onStateBagChange.mock.calls[0]!.slice(0, 2)).toEqual(['isDead', 'own']);
        expect(onStateBagChange.mock.calls[1]!.slice(0, 2)).toEqual(['fuel', 'any']);

        onStateBagChange.mock.calls[0]![2]('player:1', 'isDead', true);
        onStateBagChange.mock.calls[1]![2]('entity:42', 'fuel', 60);

        expect(own).toHaveBeenCalledWith(true);
        expect(any).toHaveBeenCalledWith('entity:42', 'fuel', 60);

        for (const unsubscribe of unsubscribers) {
            unsubscribe();
        }

        expect(remove).toHaveBeenCalledTimes(2);
    });

    it('logs a throwing handler once until it succeeds', () => {
        class TestController {
            @OnOwnState('isDead')
            public onOwn(value: unknown) {
                if (value) {
                    throw new Error('boom');
                }
            }
        }

        const { driver, onStateBagChange } = createStateBagDriver();
        new StateBagBinder(driver, () => console).bindControllerStateBags([bind(TestController)]);
        const callback = onStateBagChange.mock.calls[0]![2];

        callback('player:1', 'isDead', true);
        callback('player:1', 'isDead', true);
        expect(error).toHaveBeenCalledTimes(1);

        callback('player:1', 'isDead', false);
        callback('player:1', 'isDead', true);
        expect(error).toHaveBeenCalledTimes(2);
    });

    it('warns and returns no unsubscribe when the driver has no onStateBagChange', () => {
        class TestController {
            @OnOwnState('isDead')
            public onOwn() {}
        }

        const { driver } = createStateBagDriver(false);
        const unsubscribers = new StateBagBinder(driver, () => console).bindControllerStateBags([
            bind(TestController),
        ]);

        expect(unsubscribers).toHaveLength(0);
        expect(warn).toHaveBeenCalledTimes(1);
    });
});
