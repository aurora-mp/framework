import { PlayerEntity } from './player';
import type { PlayerRegistry } from './player-registry';

const PLAYER_ENTITY_REF_KIND = '@@aurora/player-entity-ref';

/**
 * Wire-safe stand-in for a `PlayerEntity` crossing a transport that
 * serializes its arguments — FiveM's `emit`/`on` msgpack-encode payloads even
 * for same-resource, same-process events, which drops a class instance's
 * prototype methods. `encodePlayerRefs`/`decodePlayerRefs` swap a
 * `PlayerEntity` for this plain shape on the way out and rehydrate it via
 * {@link PlayerRegistry} on the way back in.
 */
export interface PlayerEntityRef {
    readonly kind: typeof PLAYER_ENTITY_REF_KIND;
    readonly source: number;
}

export function isPlayerEntityRef(value: unknown): value is PlayerEntityRef {
    return (
        typeof value === 'object' &&
        value !== null &&
        (value as { kind?: unknown }).kind === PLAYER_ENTITY_REF_KIND
    );
}

/** Replaces any `PlayerEntity` in `args` with a serializable {@link PlayerEntityRef}. */
export function encodePlayerRefs(args: readonly unknown[]): unknown[] {
    return args.map((arg) =>
        arg instanceof PlayerEntity ? ({ kind: PLAYER_ENTITY_REF_KIND, source: arg.source } satisfies PlayerEntityRef) : arg,
    );
}

/**
 * Resolves any {@link PlayerEntityRef} in `args` back into a live
 * `PlayerEntity` via `registry`. A ref for a player no longer connected
 * decodes to `undefined`, same as `PlayerRegistry.get` would return.
 */
export function decodePlayerRefs(args: readonly unknown[], registry: PlayerRegistry | undefined): unknown[] {
    if (!registry) return args as unknown[];
    return args.map((arg) => (isPlayerEntityRef(arg) ? registry.get(arg.source) : arg));
}

/**
 * Resolves refs that a remote peer sent, binding them to that peer.
 *
 * A ref is a plain `{ kind, source }` object, so anything that can emit an event
 * can mint one. When the invocation has a known sender, only a ref naming that
 * sender is resolved; every other ref is replaced with `undefined` rather than
 * passed through, so a forgery cannot reach a handler as a look-alike object.
 *
 * @param args The raw arguments as they arrived.
 * @param registry Registry used to resolve a ref into a live entity.
 * @param source The sender's platform id, if the transport reported one.
 */
export function decodeRemotePlayerRefs(
    args: readonly unknown[],
    registry: PlayerRegistry | undefined,
    source: number | undefined,
): unknown[] {
    return args.map((arg) => {
        if (!isPlayerEntityRef(arg)) return arg;
        if (!registry || source === undefined || arg.source !== source) return undefined;
        return registry.get(arg.source);
    });
}
