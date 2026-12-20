import { TickRegistry } from './tick-registry';

function createLoop() {
    const stop = jest.fn();
    const start = jest.fn(() => stop);

    return { start, stop };
}

describe('TickRegistry', () => {
    let warn: jest.SpyInstance;

    beforeEach(() => {
        warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    });

    afterEach(() => {
        warn.mockRestore();
    });

    it('starts once and returns false when already running', () => {
        const registry = new TickRegistry();
        const loop = createLoop();
        registry.register('loop', loop.start);

        expect(registry.start('loop')).toBe(true);
        expect(registry.start('loop')).toBe(false);
        expect(loop.start).toHaveBeenCalledTimes(1);
        expect(registry.isRunning('loop')).toBe(true);
    });

    it('stops once and returns false when already stopped', () => {
        const registry = new TickRegistry();
        const loop = createLoop();
        registry.register('loop', loop.start);
        registry.start('loop');

        expect(registry.stop('loop')).toBe(true);
        expect(registry.stop('loop')).toBe(false);
        expect(loop.stop).toHaveBeenCalledTimes(1);
        expect(registry.isRunning('loop')).toBe(false);
    });

    it('starts again after a stop', () => {
        const registry = new TickRegistry();
        const loop = createLoop();
        registry.register('loop', loop.start);

        registry.start('loop');
        registry.stop('loop');

        expect(registry.start('loop')).toBe(true);
        expect(loop.start).toHaveBeenCalledTimes(2);
        expect(registry.isRunning('loop')).toBe(true);
    });

    it('warns and returns false for an unknown name', () => {
        const registry = new TickRegistry();

        expect(registry.start('missing')).toBe(false);
        expect(registry.stop('missing')).toBe(false);
        expect(registry.isRunning('missing')).toBe(false);
        expect(warn).toHaveBeenCalledTimes(2);
    });

    it('release stops a running loop and leaves a stopped one untouched', () => {
        const registry = new TickRegistry();
        const running = createLoop();
        const stopped = createLoop();
        registry.register('running', running.start);
        registry.register('stopped', stopped.start);
        registry.start('running');
        registry.start('stopped');
        registry.stop('stopped');

        registry.release('running');
        registry.release('stopped');

        expect(running.stop).toHaveBeenCalledTimes(1);
        expect(stopped.stop).toHaveBeenCalledTimes(1);
        expect(registry.isRunning('running')).toBe(false);
    });

    it('rejects registering the same name twice', () => {
        const registry = new TickRegistry();
        registry.register('loop', createLoop().start);

        expect(() => registry.register('loop', createLoop().start)).toThrow('loop');
    });
});
