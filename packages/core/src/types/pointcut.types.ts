import { Type } from './common.types';

/**
 * A pattern matched against a class or method name. Strings support `*` as a
 * wildcard (`'*Service'`, `'save*'`, `'*'`) and are matched in full; regular
 * expressions are used as-is.
 *
 * @public
 */
export type PointcutPattern = string | RegExp;

/**
 * A metadata key a pointcut can require, as attached by {@link SetMetadata}.
 *
 * @public
 */
export type PointcutMetadataKey = string | symbol;

/**
 * The candidate a pointcut is evaluated against: one method of one class.
 *
 * @public
 */
export interface PointcutTarget {
    /**
     * The class declaring the method.
     */
    targetClass: Type;

    /**
     * Convenience alias for `targetClass.name`.
     */
    className: string;

    /**
     * The name of the method being considered.
     */
    methodName: string;

    /**
     * The method function itself, as found on the prototype.
     */
    method: Function;
}

/**
 * Describes which methods a piece of advice applies to.
 *
 * Every criterion that is present must match (they are combined with AND), and
 * at least one criterion is required — a pointcut with no criteria is rejected
 * at decoration time rather than silently advising the whole application. To
 * deliberately match everything, use `{ classes: '*' }`.
 *
 * @example
 * ```ts
 * // Every method of every class whose name ends in "Service"
 * { classes: '*Service' }
 *
 * // Only persistence methods, on any class
 * { methods: ['save*', 'delete*'] }
 *
 * // Only handlers carrying @SetMetadata(AUDIT_KEY, true)
 * { metadata: AUDIT_KEY }
 *
 * // Anything the predicate accepts
 * { matches: (target) => target.methodName.startsWith('on') }
 * ```
 * @public
 */
export interface Pointcut {
    /**
     * Class-name patterns the declaring class must match.
     */
    classes?: PointcutPattern | PointcutPattern[];

    /**
     * Method-name patterns the method must match.
     */
    methods?: PointcutPattern | PointcutPattern[];

    /**
     * Metadata keys that must be present on the class, on the method, or on the
     * method function itself.
     */
    metadata?: PointcutMetadataKey | PointcutMetadataKey[];

    /**
     * Arbitrary predicate, evaluated last and only when every other criterion
     * already matched.
     */
    matches?: (target: PointcutTarget) => boolean;
}
