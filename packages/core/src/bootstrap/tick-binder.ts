import { CONTROLLER_INTERVALS_KEY, CONTROLLER_TICKS_KEY } from '../constants';
import type { ILogger, IPlatformDriver } from '../interfaces';
import { IntervalMetadata, TickMetadata, Type, Unsubscribe } from '../types';
import { formatError } from '../utils';
import { collectHandlerMetadata } from './handler-metadata';
import { createLoopDispatcher } from './loop-dispatcher';
import { TickRegistry } from './tick-registry';

interface PendingLoop {
    label: string;
    name?: string | undefined;
    autoStart: boolean;
    start: () => Unsubscribe;
}

/**
 * TickBinder runs decorated `@OnTick` methods through the driver's `onTick`
 * and `@Every` methods through `setInterval`. Named loops are registered in
 * the {@link TickRegistry} and only started at boot when `autoStart` is set.
 *
 * @category Core
 * @public
 */
export class TickBinder {
    private readonly names = new Map<string, string>();

    constructor(
        private readonly platformDriver: IPlatformDriver,
        private readonly logger: () => ILogger,
        private readonly registry: TickRegistry,
    ) {}

    /**
     * Binds all decorated ticks and intervals for a given set of controllers.
     *
     * Every loop is collected and its name checked before any starts, so a
     * duplicate name aborts the boot without leaving loops running.
     *
     * @param controllers Array of [ControllerClass, controllerInstance]
     * @returns The handles that release every bound loop.
     * @throws {Error} If two loops share a name.
     */
    public bindControllerTicks(controllers: [Type, Record<string, unknown>][]): Unsubscribe[] {
        const pending: PendingLoop[] = [];

        for (const [controllerType, controllerInstance] of controllers) {
            pending.push(...this.collectTicks(controllerType, controllerInstance));
            pending.push(...this.collectIntervals(controllerType, controllerInstance));
        }

        this.claimNames(pending);

        const unsubscribers: Unsubscribe[] = [];
        for (const loop of pending) {
            const handle = this.bind(loop);
            if (handle) {
                unsubscribers.push(handle);
            }
        }

        return unsubscribers;
    }

    private collectTicks(controllerType: Type, instance: Record<string, unknown>): PendingLoop[] {
        const ticks = collectHandlerMetadata<TickMetadata>(controllerType, CONTROLLER_TICKS_KEY);
        if (!ticks.length) {
            return [];
        }

        const onTick = this.platformDriver.onTick?.bind(this.platformDriver);
        if (!onTick) {
            this.logger().warn(
                `[Aurora] Driver ${this.platformDriver.constructor.name} does not support ticks, skipping ${ticks.length} tick(s) on ${controllerType.name}.`,
            );

            return [];
        }

        return ticks.map((tick) => {
            const label = `Tick "${controllerType.name}.${tick.methodName}"`;
            const dispatch = createLoopDispatcher(instance, tick.methodName, label, this.logger);

            return {
                label,
                name: tick.name,
                autoStart: tick.autoStart,
                start: () => onTick(dispatch),
            };
        });
    }

    private collectIntervals(controllerType: Type, instance: Record<string, unknown>): PendingLoop[] {
        const intervals = collectHandlerMetadata<IntervalMetadata>(controllerType, CONTROLLER_INTERVALS_KEY);

        return intervals.map((interval) => {
            const label = `Interval "${controllerType.name}.${interval.methodName}"`;
            const dispatch = createLoopDispatcher(instance, interval.methodName, label, this.logger);

            return {
                label,
                name: interval.name,
                autoStart: interval.autoStart,
                start: () => {
                    const handle = setInterval(dispatch, interval.intervalMs);

                    return () => clearInterval(handle);
                },
            };
        });
    }

    private claimNames(pending: PendingLoop[]): void {
        const claimed = new Map(this.names);

        for (const loop of pending) {
            if (loop.name === undefined) {
                continue;
            }

            const owner = claimed.get(loop.name);
            if (owner) {
                throw new Error(`[Aurora] Loop name "${loop.name}" is declared by both ${owner} and ${loop.label}.`);
            }

            claimed.set(loop.name, loop.label);
        }

        for (const [name, owner] of claimed) {
            this.names.set(name, owner);
        }
    }

    private bind(loop: PendingLoop): Unsubscribe | undefined {
        if (loop.name !== undefined) {
            const name = loop.name;
            this.registry.register(name, loop.start);

            if (loop.autoStart) {
                this.registry.start(name);
            }

            return () => this.registry.release(name);
        }

        try {
            return loop.start();
        } catch (error) {
            this.logger().error(`[Aurora] Failed to bind ${loop.label}: ${formatError(error)}`);

            return undefined;
        }
    }
}
