import { KeybindMetadata, KeybindOptions } from '../../types';
import { CONTROLLER_KEYBINDS_KEY } from '../../constants';

/**
 * Factory for creating method decorators that bind controller methods to a key press.
 *
 * @param options Command id, label and default key of the binding.
 * @returns A method decorator that registers the decorated method in the controller's keybind metadata.
 *
 * @throws {Error} If the same command is declared twice on the same controller.
 */
export function createKeybindDecorator(options: KeybindOptions): MethodDecorator {
    return (target: object, methodKey: string | symbol) => {
        const existingKeybinds: KeybindMetadata[] =
            Reflect.getOwnMetadata(CONTROLLER_KEYBINDS_KEY, target.constructor) ?? [];

        // Cross-controller collisions can only be caught by the binder at boot.
        if (existingKeybinds.some((keybind) => keybind.command === options.command)) {
            throw new Error(`Keybind command "${options.command}" is declared twice on "${target.constructor.name}".`);
        }

        const updatedKeybinds: KeybindMetadata[] = [
            ...existingKeybinds,
            {
                ...options,
                methodName: methodKey as string,
            },
        ];

        Reflect.defineMetadata(CONTROLLER_KEYBINDS_KEY, updatedKeybinds, target.constructor);
    };
}
