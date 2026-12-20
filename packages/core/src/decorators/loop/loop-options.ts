import { LoopOptions } from '../../types';

/**
 * Validates the options of a loop decorator.
 *
 * @throws {Error} If `autoStart` is `false` without a `name`, since the loop could never be started.
 */
export function assertLoopOptions(decorator: string, options: LoopOptions | undefined): void {
    if (options?.autoStart === false && !options.name) {
        throw new Error(`@${decorator} with autoStart: false requires a name.`);
    }
}
