import { AdviceType } from '../enums';
import type { AdviceOptions, JoinPoint } from '../interfaces';
import { Pointcut } from './pointcut.types';

/**
 * Signature of a `@Before` or `@After` advice method.
 *
 * @public
 */
export type AdviceHandler = (joinPoint: JoinPoint) => unknown;

/**
 * Signature of an `@AfterReturning` advice method.
 *
 * @public
 */
export type AfterReturningHandler = (joinPoint: JoinPoint, result: unknown) => unknown;

/**
 * Signature of an `@AfterThrowing` advice method.
 *
 * @public
 */
export type AfterThrowingHandler = (joinPoint: JoinPoint, error: unknown) => unknown;

/**
 * Signature of an `@Around` advice method.
 *
 * @public
 */
export type AroundHandler = (joinPoint: JoinPoint) => unknown;

/**
 * One piece of advice declared on an aspect class, as recorded by the advice
 * decorators and read back by the weaver.
 *
 * @public
 */
export interface AdviceMetadata {
    /**
     * Which advice kind the decorator declared.
     */
    type: AdviceType;

    /**
     * The aspect method implementing the advice.
     */
    methodName: string;

    /**
     * The pointcut selecting the methods this advice applies to.
     */
    pointcut: Pointcut;

    /**
     * Options the decorator was given alongside its pointcut.
     */
    options: AdviceOptions;
}
