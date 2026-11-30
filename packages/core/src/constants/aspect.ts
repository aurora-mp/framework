/**
 * Weaving order applied to an aspect that does not declare one. Lower values
 * sit further from the target method.
 */
export const DEFAULT_ASPECT_ORDER = 0;

/**
 * Prototype-chain walk stops here, so inherited framework/object plumbing is
 * never considered for weaving.
 */
export const PROTOTYPE_CHAIN_ROOT = Object.prototype;

/**
 * Framework lifecycle hooks. These are called directly by the bootstrapper and
 * the player registry, never through a dispatcher, so guards are not woven onto
 * them — a class-level guard would otherwise deny every hook on the class.
 */
export const LIFECYCLE_HOOK_NAMES: ReadonlySet<string> = new Set([
    'onAppInit',
    'onAppStarted',
    'onAppShutdown',
    'onAttach',
    'onDetach',
]);
