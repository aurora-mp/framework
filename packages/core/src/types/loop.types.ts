/**
 * Options shared by `@OnTick` and `@Every`.
 *
 * @public
 */
export interface LoopOptions {
    /**
     * Name the loop is registered under, so it can be started and stopped at
     * runtime. Required when `autoStart` is `false`.
     */
    name?: string;

    /**
     * Whether the loop starts when the controller boots. Defaults to `true`.
     */
    autoStart?: boolean;
}

/**
 * Metadata stored on a controller for a method decorated with `@OnTick`.
 *
 * @public
 */
export interface TickMetadata {
    /** The name of the controller method run on every tick. */
    methodName: string;

    /** Name the loop is registered under, if any. */
    name?: string | undefined;

    /** Whether the loop starts at boot. */
    autoStart: boolean;
}

/**
 * Metadata stored on a controller for a method decorated with `@Every`.
 *
 * @public
 */
export interface IntervalMetadata {
    /** The name of the controller method run on every interval. */
    methodName: string;

    /** Interval between runs, in milliseconds. */
    intervalMs: number;

    /** Name the loop is registered under, if any. */
    name?: string | undefined;

    /** Whether the loop starts at boot. */
    autoStart: boolean;
}

/**
 * Which state bags a state bag decorator listens to: the local player's own
 * or those of any entity.
 *
 * @public
 */
export type StateBagScope = 'own' | 'any';

/**
 * Metadata stored on a controller for a method decorated as a state bag handler.
 *
 * @public
 */
export interface StateBagMetadata {
    /** The name of the controller method invoked when the key changes. */
    methodName: string;

    /** State bag key being watched. */
    key: string;

    /** Which state bags the handler listens to. */
    scope: StateBagScope;
}
