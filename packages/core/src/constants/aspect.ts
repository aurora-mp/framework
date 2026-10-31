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
