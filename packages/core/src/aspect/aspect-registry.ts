import { ASPECT_ADVICE_KEY, ASPECT_OPTIONS_KEY, DEFAULT_ASPECT_ORDER } from '../constants';
import { AspectOptions } from '../interfaces';
import { AdviceMetadata, PointcutTarget, Type } from '../types';
import { isAsyncFunction } from '../utils';
import { AdviceLink } from './advice-chain';
import { matchesPointcut } from './pointcut-matcher';

interface RegisteredAspect {
    readonly type: Type;
    readonly instance: object;
    readonly advice: readonly AdviceMetadata[];
    readonly order: number;
    readonly index: number;
}

interface RankedLink {
    readonly order: number;
    readonly aspectIndex: number;
    readonly declarationIndex: number;
    readonly link: AdviceLink;
}

function collectDeclaredAdvice(type: Type): AdviceMetadata[] {
    const declared: AdviceMetadata[] = [];
    let current: object | null = type;

    while (current && current !== Function.prototype) {
        const own = Reflect.getOwnMetadata(ASPECT_ADVICE_KEY, current) as AdviceMetadata[] | undefined;

        if (own?.length) {
            declared.unshift(...own);
        }

        current = Object.getPrototypeOf(current) as object | null;
    }

    return declared;
}

/**
 * Holds every registered aspect and resolves which of their advice applies to a
 * given method.
 *
 * @category Core
 * @public
 */
export class AspectRegistry {
    private readonly aspects: RegisteredAspect[] = [];

    /**
     * Number of registered aspects.
     */
    public get size(): number {
        return this.aspects.length;
    }

    /**
     * Registers an instantiated aspect and indexes the advice it declares,
     * including advice inherited from a base aspect class.
     *
     * @param type The aspect class.
     * @param instance The resolved aspect instance whose advice methods are called.
     */
    public register(type: Type, instance: object): void {
        const options = (Reflect.getMetadata(ASPECT_OPTIONS_KEY, type) as AspectOptions | undefined) ?? {};

        this.aspects.push({
            type,
            instance,
            advice: collectDeclaredAdvice(type),
            order: options.order ?? DEFAULT_ASPECT_ORDER,
            index: this.aspects.length,
        });
    }

    /**
     * Resolves the advice that matches a candidate method, ordered outermost
     * first: by aspect order, then by registration order, then by the order the
     * advice was declared within its aspect.
     *
     * @param target The class/method pair being woven.
     * @returns The matching advice as ready-to-fold chain links.
     */
    public collect(target: PointcutTarget): AdviceLink[] {
        const ranked: RankedLink[] = [];

        for (const aspect of this.aspects) {
            aspect.advice.forEach((advice, declarationIndex) => {
                if (!matchesPointcut(advice.pointcut, target)) {
                    return;
                }

                ranked.push({
                    order: aspect.order,
                    aspectIndex: aspect.index,
                    declarationIndex,
                    link: this.createLink(aspect, advice),
                });
            });
        }

        ranked.sort(
            (a, b) => a.order - b.order || a.aspectIndex - b.aspectIndex || a.declarationIndex - b.declarationIndex,
        );

        return ranked.map((entry) => entry.link);
    }

    private createLink(aspect: RegisteredAspect, advice: AdviceMetadata): AdviceLink {
        const handler = (aspect.instance as Record<string, unknown>)[advice.methodName];

        if (typeof handler !== 'function') {
            throw new Error(
                `[Aurora] Aspect ${aspect.type.name} declares @${advice.type} advice on "${advice.methodName}", which is not a method.`,
            );
        }

        return {
            type: advice.type,
            label: `${aspect.type.name}.${advice.methodName}`,
            detached: advice.options.detached === true,
            isAsync: isAsyncFunction(handler as Function),
            invoke: (joinPoint, extra) => (handler as Function).call(aspect.instance, joinPoint, extra),
        };
    }
}
