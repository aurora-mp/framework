import 'reflect-metadata';
import { CONTROLLER_INTERVALS_KEY, CONTROLLER_STATE_BAGS_KEY, CONTROLLER_TICKS_KEY } from '../../constants';
import { createStateBagDecorator } from './create-state-bag-decorator';
import { Every } from './every.decorator';
import { OnTick } from './on-tick.decorator';

describe('loop decorators', () => {
    it('OnTick records the method name with default options', () => {
        class C {
            @OnTick()
            run() {}
        }

        expect(Reflect.getOwnMetadata(CONTROLLER_TICKS_KEY, C)).toEqual([
            { methodName: 'run', name: undefined, autoStart: true },
        ]);
    });

    it('OnTick records name and autoStart', () => {
        class C {
            @OnTick({ name: 'a', autoStart: false })
            run() {}
        }

        expect(Reflect.getOwnMetadata(CONTROLLER_TICKS_KEY, C)).toEqual([
            { methodName: 'run', name: 'a', autoStart: false },
        ]);
    });

    it('OnTick throws when autoStart is false without a name', () => {
        expect(() => OnTick({ autoStart: false })).toThrow();
    });

    it('Every records the interval', () => {
        class C {
            @Every(500)
            run() {}
        }

        expect(Reflect.getOwnMetadata(CONTROLLER_INTERVALS_KEY, C)).toEqual([
            { methodName: 'run', intervalMs: 500, name: undefined, autoStart: true },
        ]);
    });

    it('Every throws on invalid intervals', () => {
        expect(() => Every(0)).toThrow();
        expect(() => Every(NaN)).toThrow();
        expect(() => Every(-5)).toThrow();
    });

    it('Every throws when autoStart is false without a name', () => {
        expect(() => Every(500, { autoStart: false })).toThrow();
    });

    it('createStateBagDecorator records key and scope', () => {
        const OnOwn = createStateBagDecorator('own');

        class C {
            @OnOwn('k')
            run() {}
        }

        expect(Reflect.getOwnMetadata(CONTROLLER_STATE_BAGS_KEY, C)).toEqual([
            { methodName: 'run', key: 'k', scope: 'own' },
        ]);
    });
});
