/**
 * Configuration options for the {@link Aspect} decorator.
 *
 * @public
 */
export interface AspectOptions {
    /**
     * Weaving order relative to other aspects. Lower values sit further from
     * the target method, so they run earlier on the way in and later on the way
     * out. Aspects sharing an order keep the order their modules were scanned
     * in. Defaults to `0`.
     */
    order?: number;
}
