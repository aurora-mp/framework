import { CONTROLLER_EVENTS_KEY, CONTROLLER_KEYBINDS_KEY, CONTROLLER_RPCS_KEY } from '../constants';
import { Type } from '../types';

/**
 * Collects handler metadata declared on a class and everything it extends.
 *
 * `Reflect.getMetadata` walks the prototype chain and returns the *base class's*
 * array, which the binders then mutate when they stamp resolved params onto each
 * entry. Two controllers extending one base would corrupt each other's
 * parameter metadata that way, so entries are cloned before they escape.
 *
 * @param targetClass The controller class being bound.
 * @param key The metadata key holding the handler list.
 * @returns Fresh copies, base-class handlers first.
 * @internal
 */
export function collectHandlerMetadata<T extends object>(targetClass: Type, key: symbol | string): T[] {
    const collected: T[] = [];
    let ctor: object | null = targetClass;

    while (ctor && ctor !== Function.prototype) {
        const own = Reflect.getOwnMetadata(key, ctor) as T[] | undefined;

        if (own?.length) {
            collected.unshift(...own);
        }

        ctor = Object.getPrototypeOf(ctor) as object | null;
    }

    return collected.map((entry) => ({ ...entry }));
}


const HANDLER_METADATA_KEYS = new Set<symbol | string>([
    CONTROLLER_EVENTS_KEY,
    CONTROLLER_RPCS_KEY,
    CONTROLLER_KEYBINDS_KEY,
]);

/**
 * Registers a metadata key under which a decorator records dispatcher-reachable
 * handlers.
 *
 * Decorators declared outside core must register their key, or their methods
 * look like internal helpers to {@link isDispatcherHandler} and a class-level
 * `@UseGuards` on the controller stops protecting them.
 *
 * @param key The metadata key the decorator writes its handler record under.
 * @public
 */
export function registerHandlerMetadataKey(key: symbol | string): void {
    HANDLER_METADATA_KEYS.add(key);

    // Anything already cached was derived without this key.
    dispatcherHandlerNames = new WeakMap();
}

/**
 * Names of every dispatcher-reachable method on a class, under any registered
 * handler key.
 *
 * Built once per class and cached: {@link isDispatcherHandler} is asked about
 * every method the weaver considers, and re-deriving this each time would clone
 * the whole handler list per question.
 */
let dispatcherHandlerNames = new WeakMap<Type, ReadonlySet<string>>();

function collectDispatcherHandlerNames(targetClass: Type): ReadonlySet<string> {
    const names = new Set<string>();

    for (const key of HANDLER_METADATA_KEYS) {
        let ctor: object | null = targetClass;

        while (ctor && ctor !== Function.prototype) {
            const entries = Reflect.getOwnMetadata(key, ctor) as Array<{ methodName?: string }> | undefined;

            for (const entry of entries ?? []) {
                if (entry.methodName) {
                    names.add(entry.methodName);
                }
            }

            ctor = Object.getPrototypeOf(ctor) as object | null;
        }
    }

    return names;
}

/**
 * Whether a method is reachable through a dispatcher, under any registered
 * handler key.
 *
 * Both shapes decorators use are probed: a list of handler entries held on the
 * constructor, and a record stamped per method on the prototype.
 *
 * @param targetClass The class declaring the method.
 * @param methodName The method to look up.
 * @public
 */
export function isDispatcherHandler(targetClass: Type, methodName: string): boolean {
    let names = dispatcherHandlerNames.get(targetClass);

    if (!names) {
        names = collectDispatcherHandlerNames(targetClass);
        dispatcherHandlerNames.set(targetClass, names);
    }

    if (names.has(methodName)) {
        return true;
    }

    const proto = targetClass.prototype as object | undefined;
    if (!proto) {
        return false;
    }

    for (const key of HANDLER_METADATA_KEYS) {
        if (Reflect.getMetadata(key, proto, methodName) !== undefined) {
            return true;
        }
    }

    return false;
}
