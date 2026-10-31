/**
 * Describes a key binding declared on a controller method.
 *
 * @public
 */
export interface KeybindOptions {
    /**
     * Unique identifier for the binding. Drivers derive the platform-level
     * command name from it, so it must not collide with another keybind.
     */
    command: string;

    /**
     * Human-readable label shown wherever the platform lets players rebind
     * their keys (e.g. FiveM's key bindings settings page).
     */
    description: string;

    /**
     * Default key the binding is attached to, spelled the way the platform
     * expects it (e.g. `'t'`, `'F1'`, `'LEFT'` on FiveM).
     */
    key: string;

    /**
     * Input device the key belongs to. Falls back to the driver's own default
     * when omitted (`'keyboard'` on FiveM).
     */
    mapper?: string;
}

/**
 * Metadata stored on a controller for a method decorated as a keybind handler.
 *
 * @public
 */
export interface KeybindMetadata extends KeybindOptions {
    /**
     * The name of the controller method invoked when the key is pressed.
     */
    methodName: string;
}

/**
 * A resolved binding handed to a platform driver: the declaration plus the
 * callbacks the binder built around the controller method.
 *
 * @public
 */
export interface KeybindRegistration extends KeybindOptions {
    /**
     * Invoked when the player presses the bound key.
     */
    onPressed: () => void;

    /**
     * Invoked when the player releases the bound key, on platforms that report
     * key releases.
     */
    onReleased?: () => void;
}
