import { Type } from '../types';
import { INTERCEPTORS_METADATA_KEY } from '../constants';
import { Interceptor } from '../interfaces';

/**
 * Decorator that attaches one or more {@link Interceptor} classes to a class or
 * to a specific method.
 *
 * Interceptors are around advice applied by name instead of by pointcut. They
 * sit closest to the target method — inside every aspect and after all guards —
 * with class-level interceptors wrapping method-level ones.
 *
 * Like guards, every interceptor must be registered as a provider in a module
 * reachable from the root module.
 *
 * @param interceptors One or more interceptor constructors.
 * @returns A decorator usable on classes and methods.
 *
 * @example
 * ```ts
 * // Class-level: wraps every method of the controller
 * @UseInterceptors(LoggingInterceptor)
 * @Controller()
 * export class AccountController {
 *     @UseInterceptors(CacheInterceptor)
 *     @OnClient('account:load')
 *     public onLoad() {}
 * }
 * ```
 * @public
 */
export function UseInterceptors(...interceptors: Type<Interceptor>[]): ClassDecorator & MethodDecorator {
    return (target: any, propertyKey?: string | symbol, descriptor?: PropertyDescriptor) => {
        if (propertyKey && descriptor) {
            const existing: Type<Interceptor>[] =
                Reflect.getMetadata(INTERCEPTORS_METADATA_KEY, target, propertyKey) || [];
            Reflect.defineMetadata(INTERCEPTORS_METADATA_KEY, [...existing, ...interceptors], target, propertyKey);
            return;
        }

        const existing: Type<Interceptor>[] = Reflect.getMetadata(INTERCEPTORS_METADATA_KEY, target) || [];
        Reflect.defineMetadata(INTERCEPTORS_METADATA_KEY, [...existing, ...interceptors], target);
    };
}
