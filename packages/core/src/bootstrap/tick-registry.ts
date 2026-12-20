import type { ILogger } from '../interfaces';
import type { Unsubscribe } from '../types';
import { formatError } from '../utils';

interface NamedLoop {
    start: () => Unsubscribe;
    stop?: Unsubscribe | undefined;
}

/**
 * Holds every named `@OnTick` and `@Every` loop so it can be started and
 * stopped at runtime. Inject it into any controller or provider.
 *
 * @example
 * constructor(private readonly ticks: TickRegistry) {}
 *
 * public onAiming(): void {
 *     this.ticks.start('nozzle-aim');
 * }
 *
 * @category Core
 * @public
 */
export class TickRegistry {
    private readonly loops = new Map<string, NamedLoop>();

    /**
     * @param logger Resolves the logger used for warnings and failures.
     */
    constructor(private readonly logger: () => ILogger = () => console) {}

    /**
     * Starts a named loop. Loops are registered when the application starts, so call this from `onAppStarted` or later, not from `onAppInit`.
     *
     * @param name The loop name given to `@OnTick` or `@Every`.
     * @returns `true` if the loop was started; `false` if it was already running, failed to start or is unknown.
     */
    public start(name: string): boolean {
        const loop = this.find(name);
        if (!loop || loop.stop) {
            return false;
        }

        try {
            loop.stop = loop.start();
        } catch (error) {
            this.logger().error(`[Aurora] Failed to start loop "${name}": ${formatError(error)}`);

            return false;
        }

        return true;
    }

    /**
     * Stops a named loop.
     *
     * @param name The loop name given to `@OnTick` or `@Every`.
     * @returns `true` if the loop was stopped; `false` if it was not running or is unknown.
     */
    public stop(name: string): boolean {
        const loop = this.find(name);
        if (!loop || !loop.stop) {
            return false;
        }

        this.halt(name, loop);

        return true;
    }

    /**
     * Whether a named loop is currently running. Unknown names are not running.
     *
     * @param name The loop name given to `@OnTick` or `@Every`.
     */
    public isRunning(name: string): boolean {
        return this.loops.get(name)?.stop !== undefined;
    }

    /**
     * Registers a named loop, stopped.
     *
     * @param name Unique loop name.
     * @param start Starts the loop and returns the handle that stops it.
     * @throws {Error} If the name is already registered.
     * @internal
     */
    public register(name: string, start: () => Unsubscribe): void {
        if (this.loops.has(name)) {
            throw new Error(`[Aurora] Loop "${name}" is already registered.`);
        }

        this.loops.set(name, { start });
    }

    /**
     * Stops a loop if it is running and forgets it, so nothing can start it
     * again once the application is closed.
     *
     * @param name The loop name.
     * @internal
     */
    public release(name: string): void {
        const loop = this.loops.get(name);
        if (!loop) {
            return;
        }

        this.loops.delete(name);

        if (loop.stop) {
            this.halt(name, loop);
        }
    }

    private find(name: string): NamedLoop | undefined {
        const loop = this.loops.get(name);
        if (!loop) {
            this.logger().warn(`[Aurora] Unknown loop "${name}".`);
        }

        return loop;
    }

    private halt(name: string, loop: NamedLoop): void {
        const stop = loop.stop!;
        loop.stop = undefined;

        try {
            stop();
        } catch (error) {
            this.logger().error(`[Aurora] Failed to stop loop "${name}": ${formatError(error)}`);
        }
    }
}
