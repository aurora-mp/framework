import { Type } from '../types';
import { GUARDS_METADATA_KEY } from '../constants';
import { Guard } from '../interfaces';

/**
 * Decorator that attaches one or more Guard classes to a class or to a specific method.
 *
 * When applied at the class level, every method of the class is protected. The
 * one exception is a `@Controller()`: there, class-level guards cover only the
 * methods a dispatcher can reach (`@On*`, `@Rpc*`, `@Keybind`), not the private
 * helpers a handler calls on itself. Such a call carries no transport context,
 * so a guard would be asked to authorize a caller it cannot see. Method-level
 * guards always apply, wherever they are declared.
 *
 * Decorators defined outside core must call `registerHandlerMetadataKey()` so
 * their methods are recognised as dispatcher-reachable.
 *
 * @param guards - One or more guard constructors implementing the Guard interface.
 * @returns A decorator usable on classes and methods.
 *
 * @example
 * // Class-level guards
 * @UseGuards(AuthGuard, RoleGuard)
 * class MyController { ... }
 *
 * // Event-level guards
 * @UseGuards(AuthGuard, RoleGuard)
 * class MyController {
 *   @UseGuards(MyGuard)
 *   @On()
 *   onMyEvent() { ... }
 * }
 *
 * // Method-level guards
 * class MyService {
 *   @UseGuards(PermissionsGuard)
 *   sensitiveOperation() { ... }
 * }
 */
export function UseGuards(...guards: Type<Guard>[]): ClassDecorator & MethodDecorator {
    return (target: any, propertyKey?: string | symbol, descriptor?: PropertyDescriptor) => {
        if (propertyKey && descriptor) {
            const existing: Type<Guard>[] = Reflect.getMetadata(GUARDS_METADATA_KEY, target, propertyKey) || [];
            Reflect.defineMetadata(GUARDS_METADATA_KEY, [...existing, ...guards], target, propertyKey);
        } else {
            const existing: Type<Guard>[] = Reflect.getMetadata(GUARDS_METADATA_KEY, target) || [];
            Reflect.defineMetadata(GUARDS_METADATA_KEY, [...existing, ...guards], target);
        }
    };
}
