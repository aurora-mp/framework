import 'reflect-metadata';
import { KeybindBinder } from './keybind-binder';
import { ControllerFlowHandler } from './controller-flow.handler';
import { Container } from '../di';
import { createKeybindDecorator as Keybind } from '../decorators';
import type { IPlatformDriver } from '../interfaces';
import type { KeybindRegistration, Type } from '../types';

type Ctor = new (...args: any[]) => object;
const bind = (ctor: Ctor) => [ctor as Type, new ctor() as Record<string, unknown>] as [Type, Record<string, unknown>];

const flush = () => new Promise((resolve) => setImmediate(resolve));

function createMockDriver(supported = true) {
    const registerKeybind = jest.fn();
    const driver: IPlatformDriver = {
        on: jest.fn(),
        emit: jest.fn(),
        ...(supported ? { registerKeybind } : {}),
    };
    return { driver, registerKeybind };
}

function createBinder(driver: IPlatformDriver) {
    const flowHandler = new ControllerFlowHandler(new Container());
    return new KeybindBinder(driver, flowHandler);
}

describe('KeybindBinder', () => {
    let warn: jest.SpyInstance;

    beforeEach(() => {
        warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    });

    afterEach(() => {
        warn.mockRestore();
    });

    it('registers every decorated method on the driver', () => {
        class TestController {
            @Keybind({ command: 'test:openChat', description: 'Open chat', key: 't' })
            public onOpenChat() {}

            @Keybind({ command: 'test:togglePhone', description: 'Toggle phone', key: 'F1', mapper: 'keyboard' })
            public onTogglePhone() {}
        }

        const { driver, registerKeybind } = createMockDriver();
        createBinder(driver).bindControllerKeybinds([bind(TestController)]);

        expect(registerKeybind).toHaveBeenCalledTimes(2);

        const [first] = registerKeybind.mock.calls[0]! as [KeybindRegistration];
        expect(first.command).toBe('test:openChat');
        expect(first.description).toBe('Open chat');
        expect(first.key).toBe('t');
        expect(first.mapper).toBeUndefined();
        expect(typeof first.onPressed).toBe('function');

        const [second] = registerKeybind.mock.calls[1]! as [KeybindRegistration];
        expect(second.mapper).toBe('keyboard');
    });

    it('invokes the underlying method when the press handler runs', async () => {
        const pressed = jest.fn();

        class TestController {
            @Keybind({ command: 'test:press', description: 'Press', key: 'e' })
            public onPress() {
                pressed();
            }
        }

        const { driver, registerKeybind } = createMockDriver();
        createBinder(driver).bindControllerKeybinds([bind(TestController)]);

        const [registration] = registerKeybind.mock.calls[0]! as [KeybindRegistration];
        registration.onPressed();
        await flush();

        expect(pressed).toHaveBeenCalledTimes(1);
    });

    it('skips a command already registered by another controller', () => {
        class FirstController {
            @Keybind({ command: 'test:duplicate', description: 'First', key: 'y' })
            public onFirst() {}
        }

        class SecondController {
            @Keybind({ command: 'test:duplicate', description: 'Second', key: 'u' })
            public onSecond() {}
        }

        const { driver, registerKeybind } = createMockDriver();
        createBinder(driver).bindControllerKeybinds([bind(FirstController), bind(SecondController)]);

        expect(registerKeybind).toHaveBeenCalledTimes(1);
        expect(warn).toHaveBeenCalledTimes(1);
    });

    it('warns instead of throwing when the driver does not support keybinds', () => {
        class TestController {
            @Keybind({ command: 'test:unsupported', description: 'Unsupported', key: 'k' })
            public onUnsupported() {}
        }

        const { driver, registerKeybind } = createMockDriver(false);

        expect(() => createBinder(driver).bindControllerKeybinds([bind(TestController)])).not.toThrow();
        expect(registerKeybind).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledTimes(1);
    });

    it('throws at decoration time when the same command is declared twice on one controller', () => {
        expect(() => {
            class TestController {
                @Keybind({ command: 'test:same', description: 'First', key: 'y' })
                public onFirst() {}

                @Keybind({ command: 'test:same', description: 'Second', key: 'u' })
                public onSecond() {}
            }

            return TestController;
        }).toThrow('declared twice');
    });
});
