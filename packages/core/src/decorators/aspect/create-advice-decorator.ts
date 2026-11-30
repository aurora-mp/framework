import { ASPECT_ADVICE_KEY } from '../../constants';
import { AdviceType } from '../../enums';
import type { AdviceOptions } from '../../interfaces';
import { AdviceMetadata, Pointcut } from '../../types';

function isEmptyPointcut(pointcut: Pointcut): boolean {
    return (
        pointcut.classes === undefined &&
        pointcut.methods === undefined &&
        pointcut.metadata === undefined &&
        pointcut.matches === undefined
    );
}

/**
 * Builds an advice decorator for the given {@link AdviceType}.
 *
 * Used to define the built-in advice decorators and available to plugins that
 * want to publish their own named advice.
 *
 * @param type The advice kind the decorator declares.
 * @returns A method decorator factory taking the pointcut to match.
 * @public
 */
export function createAdviceDecorator(type: AdviceType) {
    return (pointcut: Pointcut, options: AdviceOptions = {}): MethodDecorator => {
        return (target: Object, propertyKey: string | symbol) => {
            const aspectClass = target.constructor;

            if (options.detached && type === AdviceType.AROUND) {
                throw new Error(
                    `[Aurora] @${type} on ${aspectClass.name}.${String(propertyKey)} cannot be detached: ` +
                        `around advice decides the result of the call, so it has to be awaited. ` +
                        `Use @Before or one of the @After kinds for advice that only observes.`,
                );
            }

            if (isEmptyPointcut(pointcut)) {
                throw new Error(
                    `[Aurora] @${type} on ${aspectClass.name}.${String(propertyKey)} declares an empty pointcut. ` +
                        `Specify at least one of classes, methods, metadata or matches — use { classes: '*' } to advise everything.`,
                );
            }

            const existing: AdviceMetadata[] = Reflect.getOwnMetadata(ASPECT_ADVICE_KEY, aspectClass) ?? [];

            Reflect.defineMetadata(
                ASPECT_ADVICE_KEY,
                [...existing, { type, methodName: propertyKey as string, pointcut, options }],
                aspectClass,
            );
        };
    };
}
