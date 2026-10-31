/**
 * FiveM turns a command into a key binding only when its name is prefixed
 * with `+` (key down) and, optionally, `-` (key up).
 */
export const KEYBIND_PRESS_PREFIX = '+';
export const KEYBIND_RELEASE_PREFIX = '-';

/** Input device used when a keybind does not declare its own mapper. */
export const DEFAULT_KEYBIND_MAPPER = 'keyboard';
