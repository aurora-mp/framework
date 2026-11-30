import { createRpcDecorator, RpcType } from '@aurora-mp/core';

/**
 * Binds a client controller method to an RPC invoked by a WebView page.
 *
 * On FiveM this is the single-NUI RPC channel. `webviewId` is accepted for
 * forward compatibility but is **not** routed on yet.
 */
export function OnWebViewRpc<E extends string>(webviewId: string | number, rpcName?: E): MethodDecorator {
    return createRpcDecorator(RpcType.ON_NUI, rpcName, webviewId);
}
