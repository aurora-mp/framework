import { createKeybindDecorator, KeybindOptions } from '@aurora-mp/core';

/**
 * Binds a client controller method to a key press. Aurora registers the
 * binding on the platform driver at boot, so the player can rebind the key
 * from the platform's own settings UI (e.g. FiveM's key bindings page).
 *
 * @param options - Command id, label and default key of the binding.
 * @returns A method decorator that registers the handler as a keybind.
 */
export function Keybind(options: KeybindOptions): MethodDecorator {
    return createKeybindDecorator(options);
}
