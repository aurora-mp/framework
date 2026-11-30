import 'reflect-metadata';
import { EventBinder } from './event-binder';
import { ControllerFlowHandler } from './controller-flow.handler';
import { Container } from '../di';
import { createEventDecorator, Payload, Player } from '../decorators';
import { EventType } from '../enums';
import { LOGGER_SERVICE } from '../constants';
import type { ILogger, IPlatformDriver } from '../interfaces';
import type { PlayerRegistry } from '../player/player-registry';
import type { Type } from '../types';

type Ctor = new (...args: any[]) => object;
const bind = (ctor: Ctor) => [ctor as Type, new ctor() as Record<string, unknown>] as [Type, Record<string, unknown>];

const OnClient = (name: string) => createEventDecorator(EventType.ON_CLIENT, name);

const entity = { source: 7 };
const registry = { get: (source: number) => (source === 7 ? entity : undefined) } as unknown as PlayerRegistry;

function setup(ctor: Ctor, options: { source?: number; withInvocationSource?: boolean } = {}) {
    const onClient = jest.fn();
    const driver: IPlatformDriver = { on: jest.fn(), emit: jest.fn(), onClient };

    if (options.withInvocationSource !== false) {
        driver.getInvocationSource = () => options.source;
    }

    const logger = { log: jest.fn(), debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const container = new Container();
    container.register(LOGGER_SERVICE, logger as unknown as ILogger);

    new EventBinder(driver, new ControllerFlowHandler(container), registry).bindControllerEvents([bind(ctor)]);

    const listener = onClient.mock.calls[0]![1] as (...args: unknown[]) => Promise<void>;

    return { listener, logger };
}

describe('EventBinder @OnClient', () => {
    it('hands the registered PlayerEntity to an undecorated first parameter', async () => {
        const spy = jest.fn();

        class C {
            @OnClient('e')
            public h(player: unknown, message: string) {
                spy(player, message);
            }
        }

        const { listener } = setup(C, { source: 7 });
        await listener(7, 'hi');

        expect(spy).toHaveBeenCalledWith(entity, 'hi');
    });

    it('binds @Player() and @Payload() to the entity and the payload', async () => {
        const spy = jest.fn();

        class C {
            @OnClient('e')
            public h(@Player() player: unknown, @Payload() message: string) {
                spy(player, message);
            }
        }

        const { listener } = setup(C, { source: 7 });
        await listener(7, 'hi');

        expect(spy).toHaveBeenCalledWith(entity, 'hi');
    });

    it('drops a call from an unregistered source before the handler runs', async () => {
        const spy = jest.fn();

        class C {
            @OnClient('e')
            public h(player: unknown) {
                spy(player);
            }
        }

        const { listener, logger } = setup(C, { source: 99 });
        await listener(99, 'hi');

        expect(spy).not.toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('unregistered source 99'));
    });

    it('resolves the entity from the leading argument when the driver reports no invocation source', async () => {
        const spy = jest.fn();

        class C {
            @OnClient('e')
            public h(player: unknown, message: string) {
                spy(player, message);
            }
        }

        const { listener } = setup(C, { withInvocationSource: false });
        await listener(7, 'hi');

        expect(spy).toHaveBeenCalledWith(entity, 'hi');
    });
});
