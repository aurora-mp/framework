import { createEventDecorator, EventType } from '@aurora-mp/core';

/**
 * Binds a client controller method to an event emitted by a WebView page.
 *
 * On FiveM this is the single-NUI channel: `webviewId` is accepted for forward
 * compatibility but is **not** routed on yet, so every WebView reaches every
 * handler. See the WebViews guide.
 */
export function OnWebView(webviewId: string | number, eventName?: string): MethodDecorator {
    return createEventDecorator(EventType.ON_NUI, eventName, webviewId);
}
