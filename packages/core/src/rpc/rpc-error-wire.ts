import { RpcError } from '../errors/rpc-error';
import { RpcErrorCode } from './rpc-codes';
import type { RpcWireError } from './rpc-facade';

/**
 * Reconstructs an {@link RpcError} from a wire error, tolerating malformed and
 * legacy (bare string) payloads.
 *
 * Every driver and the NUI bridge need this on their inbound response path, so
 * it lives in its own module: browser bundles can take it without pulling in
 * {@link RpcFacade}. The `RpcWireError` import is type-only and erases.
 *
 * @param error The `error` field as it arrived from the peer.
 * @param fallbackMessage Message to use when the payload carries none.
 * @public
 */
export function toRpcError(error: unknown, fallbackMessage: string): RpcError {
    if (error && typeof error === 'object' && typeof (error as Partial<RpcWireError>).message === 'string') {
        const wire = error as Partial<RpcWireError>;

        return new RpcError(wire.message as string, typeof wire.code === 'string' ? wire.code : RpcErrorCode.UNKNOWN);
    }

    if (typeof error === 'string') {
        return new RpcError(error, RpcErrorCode.UNKNOWN);
    }

    return new RpcError(fallbackMessage, RpcErrorCode.UNKNOWN);
}
