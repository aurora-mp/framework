import { AdviceType } from '../../enums';
import { createAdviceDecorator } from './create-advice-decorator';

/**
 * Declares advice that runs before every method the pointcut matches.
 *
 * The advice receives the {@link JoinPoint} but cannot call `proceed()`; throwing
 * from it aborts the call.
 *
 * @param pointcut The methods to advise.
 *
 * @example
 * ```ts
 * @Before({ classes: '*Controller', methods: 'on*' })
 * public trace(joinPoint: JoinPoint): void {
 *     this.logger.debug(`[TraceAspect] ${joinPoint.className}.${joinPoint.methodName}`);
 * }
 * ```
 * @public
 */
export const Before = createAdviceDecorator(AdviceType.BEFORE);

/**
 * Declares advice that surrounds every method the pointcut matches.
 *
 * The advice must call `joinPoint.proceed()` to let the call through, and its
 * return value becomes the result of the call — so it can short-circuit, retry,
 * or transform the result.
 *
 * @param pointcut The methods to advise.
 *
 * @example
 * ```ts
 * @Around({ metadata: RETRY_KEY })
 * public async retry(joinPoint: JoinPoint): Promise<unknown> {
 *     try {
 *         return await joinPoint.proceed();
 *     } catch {
 *         return await joinPoint.proceed();
 *     }
 * }
 * ```
 * @public
 */
export const Around = createAdviceDecorator(AdviceType.AROUND);

/**
 * Declares advice that runs after a matched method returns normally, receiving
 * the returned value.
 *
 * Observational only: the advice's own return value is discarded, and an error
 * it throws is logged without disturbing the call. Use `@Around` to change the
 * result.
 *
 * @param pointcut The methods to advise.
 * @public
 */
export const AfterReturning = createAdviceDecorator(AdviceType.AFTER_RETURNING);

/**
 * Declares advice that runs when a matched method throws, receiving the error.
 *
 * The original error is always rethrown afterwards; an error thrown by the
 * advice itself is logged and discarded so it cannot mask the real failure.
 *
 * @param pointcut The methods to advise.
 * @public
 */
export const AfterThrowing = createAdviceDecorator(AdviceType.AFTER_THROWING);

/**
 * Declares advice that runs after a matched method settles, whether it returned
 * or threw — the equivalent of a `finally` block around the call.
 *
 * @param pointcut The methods to advise.
 * @public
 */
export const After = createAdviceDecorator(AdviceType.AFTER);
