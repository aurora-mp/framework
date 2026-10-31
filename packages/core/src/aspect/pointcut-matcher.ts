import { Pointcut, PointcutMetadataKey, PointcutPattern, PointcutTarget } from '../types';

const compiledPatterns = new Map<string, RegExp>();

function toArray<T>(value: T | T[] | undefined): T[] {
    if (value === undefined) {
        return [];
    }

    return Array.isArray(value) ? value : [value];
}

function toRegExp(pattern: PointcutPattern): RegExp {
    if (pattern instanceof RegExp) {
        return pattern;
    }

    const cached = compiledPatterns.get(pattern);
    if (cached) {
        return cached;
    }

    const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    const compiled = new RegExp(`^${escaped}$`);
    compiledPatterns.set(pattern, compiled);

    return compiled;
}

function matchesAny(patterns: PointcutPattern[], value: string): boolean {
    return patterns.some((pattern) => toRegExp(pattern).test(value));
}

function hasMetadata(key: PointcutMetadataKey, target: PointcutTarget): boolean {
    if (Reflect.hasMetadata(key, target.targetClass)) {
        return true;
    }

    if (Reflect.hasMetadata(key, target.targetClass.prototype, target.methodName)) {
        return true;
    }

    return Reflect.hasMetadata(key, target.method);
}

/**
 * Evaluates a pointcut against one candidate method.
 *
 * Every criterion present on the pointcut must match. The `matches` predicate is
 * evaluated last so it only sees candidates the cheaper criteria already accepted.
 *
 * @param pointcut The pointcut to evaluate.
 * @param target The class/method pair being considered.
 * @returns `true` when the advice should be woven into this method.
 * @public
 */
export function matchesPointcut(pointcut: Pointcut, target: PointcutTarget): boolean {
    const classPatterns = toArray(pointcut.classes);
    if (classPatterns.length && !matchesAny(classPatterns, target.className)) {
        return false;
    }

    const methodPatterns = toArray(pointcut.methods);
    if (methodPatterns.length && !matchesAny(methodPatterns, target.methodName)) {
        return false;
    }

    const metadataKeys = toArray(pointcut.metadata);
    if (metadataKeys.length && !metadataKeys.every((key) => hasMetadata(key, target))) {
        return false;
    }

    if (pointcut.matches && !pointcut.matches(target)) {
        return false;
    }

    return true;
}
