import { ASPECT_METADATA_KEY, ASPECT_OPTIONS_KEY, DEFAULT_ASPECT_ORDER } from '../../constants';
import { AspectOptions } from '../../interfaces';

/**
 * Marks a class as an aspect: a provider whose advice methods are woven into
 * every method their pointcuts match.
 *
 * An aspect must also be `@Injectable()` and listed in a module's `providers`,
 * exactly like a guard. Aspects are never advised themselves, so an aspect that
 * matches its own class will not recurse.
 *
 * @param options Weaving options, notably the {@link AspectOptions.order}.
 *
 * @example
 * ```ts
 * @Aspect({ order: 10 })
 * @Injectable()
 * export class TimingAspect {
 *     constructor(@Inject(LOGGER_SERVICE) private readonly logger: ILogger) {}
 *
 *     @Around({ classes: '*Service', methods: 'load*' })
 *     public async measure(joinPoint: JoinPoint): Promise<unknown> {
 *         const startedAt = Date.now();
 *         try {
 *             return await joinPoint.proceed();
 *         } finally {
 *             this.logger.debug(`[TimingAspect] ${joinPoint.className}.${joinPoint.methodName} took ${Date.now() - startedAt}ms`);
 *         }
 *     }
 * }
 * ```
 * @public
 */
export function Aspect(options?: AspectOptions): ClassDecorator {
    return (target) => {
        Reflect.defineMetadata(ASPECT_METADATA_KEY, true, target);
        Reflect.defineMetadata(ASPECT_OPTIONS_KEY, { order: options?.order ?? DEFAULT_ASPECT_ORDER }, target);
    };
}
