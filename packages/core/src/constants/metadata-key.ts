/**
 * @internal
 * Symbol key for storing module-level metadata (e.g., imports, providers, controllers)
 */
export const MODULE_METADATA_KEY = Symbol.for('aurora:module');

/**
 * @internal
 * Symbol key for marking a module as globally available throughout the application
 */
export const GLOBAL_MODULE_KEY = Symbol.for('aurora:global:module');

/** @internal Symbol key for identifying controller classes within modules */
export const CONTROLLER_METADATA_KEY = Symbol.for('aurora:controller');

/**
 * @internal
 * Symbol key for storing event-handler metadata on controller classes.
 * Each entry maps a method name to its associated event metadata.
 */
export const CONTROLLER_EVENTS_KEY = Symbol.for('aurora:controller:events');

/**
 * @internal
 * Symbol key for storing parameter metadata for controller event handlers.
 * Used to resolve and inject method arguments when an event is invoked.
 */
export const CONTROLLER_PARAMS_KEY = Symbol.for('aurora:controller:params');

/**
 * @internal
 * Symbol key for storing parameter metadata for controller rpc handlers.
 * Used to resolve and inject method arguments when an event is invoked.
 */
export const CONTROLLER_RPCS_KEY = Symbol.for('aurora:controller:rpcs');

/**
 * @internal
 * Symbol key for storing keybind metadata on controller classes.
 * Each entry maps a method name to the key binding it is registered under.
 */
export const CONTROLLER_KEYBINDS_KEY = Symbol.for('aurora:controller:keybinds');

/**
 * @internal
 * Symbol key for storing `@OnTick` metadata on controller classes.
 */
export const CONTROLLER_TICKS_KEY = Symbol.for('aurora:controller:ticks');

/**
 * @internal
 * Symbol key for storing `@Every` metadata on controller classes.
 */
export const CONTROLLER_INTERVALS_KEY = Symbol.for('aurora:controller:intervals');

/**
 * @internal
 * Symbol key for storing state bag handler metadata on controller classes.
 */
export const CONTROLLER_STATE_BAGS_KEY = Symbol.for('aurora:controller:statebags');

/**
 * @internal
 * Unique symbol used as the Reflect metadata key for storing guard classes
 * applied by the `@UseGuard` decorator on a target (class or method).
 */
export const GUARDS_METADATA_KEY = Symbol.for('aurora:guards');

/**
 * @internal
 * Symbol key for storing custom injection tokens assigned to constructor parameters.
 */
export const INJECT_TOKEN_KEY = Symbol.for('aurora:inject');

/**
 * @internal
 * Symbol key for storing metadata about class properties decorated for injection.
 */
export const INJECT_PROPERTY_KEY = Symbol.for('aurora:inject:property');

/**
 * @internal
 * Symbol key for marking classes as injectable services or providers.
 */
export const INJECTABLE_METADATA_KEY = Symbol.for('aurora:injectable');

/**
 * @internal
 * Symbol key for storing scope configuration on injectable classes.
 */
export const INJECTABLE_SCOPE_OPTIONS = Symbol.for('aurora:injectable:scope:options');

/**
 * @internal
 * Symbol key for metadata on individual event handler methods.
 */
export const EVENT_HANDLER_KEY = Symbol.for('aurora:event:handler');

/**
 * @internal
 * Symbol key marking a class as an aspect, i.e. a provider that contributes
 * advice to be woven into other classes.
 */
export const ASPECT_METADATA_KEY = Symbol.for('aurora:aspect');

/**
 * @internal
 * Symbol key storing the {@link AspectOptions} declared by the `@Aspect()` decorator.
 */
export const ASPECT_OPTIONS_KEY = Symbol.for('aurora:aspect:options');

/**
 * @internal
 * Symbol key storing the advice declared on an aspect class. Each entry pairs an
 * advice kind with the aspect method implementing it and the pointcut it matches.
 */
export const ASPECT_ADVICE_KEY = Symbol.for('aurora:aspect:advice');

/**
 * @internal
 * Symbol key storing interceptor classes applied by the `@UseInterceptors()`
 * decorator on a target (class or method).
 */
export const INTERCEPTORS_METADATA_KEY = Symbol.for('aurora:interceptors');

/**
 * @internal
 * Symbol stamped on an instance once the weaver has processed it, so repeated
 * weave passes stay idempotent.
 */
export const WOVEN_INSTANCE_KEY = Symbol.for('aurora:aspect:woven');
