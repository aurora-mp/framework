---
title: Aspects & Interceptors
sidebar_label: Aspects & Interceptors
---

Guards answer "may this call happen?". Aspects answer "what else should happen around it?" — logging, timing, retries, caching, auditing. They are Aurora Framework's aspect-oriented layer: cross-cutting behaviour that lives in one class instead of being copy-pasted into every method that needs it.

There are two ways in, and they compile down to the same advice chain:

- **Aspects** match methods with a **pointcut**, so you add behaviour without touching the classes it applies to.
- **Interceptors** are attached by name with `@UseInterceptors()`, like `@UseGuards()`, when you want the wiring to be visible at the call site.

## Writing an aspect

Mark the class with `@Aspect()`, make it `@Injectable()`, and declare one or more advice methods.

```ts title="src/common/timing.aspect.ts"
import { Aspect, Around, Inject, Injectable, LOGGER_SERVICE, type ILogger, type JoinPoint } from '@aurora-mp/core';

@Aspect()
@Injectable()
export class TimingAspect {
    constructor(@Inject(LOGGER_SERVICE) private readonly logger: ILogger) {}

    @Around({ classes: '*Service', methods: 'load*' })
    public async measure(joinPoint: JoinPoint): Promise<unknown> {
        const startedAt = Date.now();

        try {
            return await joinPoint.proceed();
        } finally {
            this.logger.debug(
                `[TimingAspect] ${joinPoint.className}.${joinPoint.methodName} took ${Date.now() - startedAt}ms`,
            );
        }
    }
}
```

Register it like any other provider:

```ts
@Module({
    providers: [TimingAspect, AccountService],
    controllers: [AccountController],
})
export class AccountModule {}
```

That is all. Every `load*` method on every `*Service` in the application is now timed, including calls one service makes to another.

## Advice kinds

| Decorator          | Runs                                  | Signature                              |
| ------------------ | ------------------------------------- | -------------------------------------- |
| `@Before`          | before the method                     | `(joinPoint)`                          |
| `@Around`          | around the method                     | `(joinPoint)` — must call `proceed()`  |
| `@AfterReturning`  | after it returns normally             | `(joinPoint, result)`                  |
| `@AfterThrowing`   | after it throws                       | `(joinPoint, error)`                   |
| `@After`           | after it settles, either way          | `(joinPoint)`                          |

`@Around` is the only kind that can change the outcome: whatever it returns becomes the result of the call, and it can skip the method entirely by not calling `proceed()`. `proceed(...)` also accepts replacement arguments.

The three `After*` kinds are **observational**. Their return value is discarded, and if one of them throws, Aurora logs the failure and keeps the original outcome, so a broken audit hook can never mask a real error.

## Pointcuts

A pointcut selects the methods advice applies to. Every criterion you provide must match.

```ts
// All methods of classes whose name ends in "Service"
{ classes: '*Service' }

// Persistence methods, on any class
{ methods: ['save*', 'delete*'] }

// Regular expressions work too
{ classes: /^(Account|Vehicle)Controller$/ }

// Only methods carrying a metadata marker
{ metadata: AUDIT_KEY }

// Anything a predicate accepts
{ matches: (target) => target.methodName.startsWith('on') }
```

String patterns support `*` as a wildcard and must match the whole name. A pointcut with **no** criteria is rejected when the class is loaded, rather than silently advising your entire application — to deliberately match everything, write `{ classes: '*' }`.

### Metadata-driven advice

The `metadata` criterion pairs well with `SetMetadata` to build declarative markers, the same way `@Roles()` pairs with a guard.

```ts title="src/common/retry.decorator.ts"
import { SetMetadata } from '@aurora-mp/core';

export const RETRY_KEY = 'aurora:retry';
export const Retry = (attempts: number) => SetMetadata(RETRY_KEY, attempts);
```

```ts title="src/common/retry.aspect.ts"
@Aspect()
@Injectable()
export class RetryAspect {
    @Around({ metadata: RETRY_KEY })
    public async retry(joinPoint: JoinPoint): Promise<unknown> {
        const attempts: number = Reflect.getMetadata(RETRY_KEY, joinPoint.targetClass.prototype, joinPoint.methodName);

        for (let attempt = 1; attempt < attempts; attempt++) {
            try {
                return await joinPoint.proceed();
            } catch {
                continue;
            }
        }

        return joinPoint.proceed();
    }
}
```

```ts
@Injectable()
export class BillingService {
    @Retry(3)
    public async charge(playerId: number, amount: number): Promise<void> {}
}
```

## The `JoinPoint`

Every advice method receives a `JoinPoint` describing the call:

| Member                   | What it gives you                                                              |
| ------------------------ | ------------------------------------------------------------------------------ |
| `joinPoint.target`       | The instance the method is being called on.                                    |
| `joinPoint.targetClass`  | The class declaring the method.                                                |
| `joinPoint.className`    | Shorthand for `targetClass.name`.                                              |
| `joinPoint.methodName`   | The method being called.                                                       |
| `joinPoint.args`         | The current arguments, reflecting any replacement made by an outer `proceed()`.|
| `joinPoint.context`      | The [`ExecutionContext`](./guards), when the call came from a dispatcher.      |
| `joinPoint.proceed()`    | Continues the chain. `@Around` and interceptors only.                          |

`joinPoint.context` is present only when the call arrived through an event, RPC or keybind dispatcher. A plain service-to-service call has no context, so check before using it.

## Interceptors

An interceptor is around advice attached by name instead of by pointcut. Use it when the wiring should be obvious at the call site.

```ts title="src/common/logging.interceptor.ts"
import { Injectable, type Interceptor, type JoinPoint } from '@aurora-mp/core';

@Injectable()
export class LoggingInterceptor implements Interceptor {
    public intercept(joinPoint: JoinPoint): unknown {
        this.logger.debug(`[LoggingInterceptor] -> ${joinPoint.methodName}`);

        return joinPoint.proceed();
    }
}
```

```ts
@UseInterceptors(LoggingInterceptor)
@Controller()
export class AccountController {
    @UseInterceptors(CacheInterceptor)
    @OnClient('account:load')
    public onLoad() {}
}
```

Like guards, interceptors are resolved through the container, so every one you use must be a provider in a module reachable from your root module.

## Execution order

One method, one chain. From the outside in:

1. **Guards** — a denial stops everything below it.
2. **Aspects**, sorted by `@Aspect({ order })`, lowest first. Aspects sharing an order keep the order their modules were scanned in; within one aspect, advice keeps declaration order.
3. **Interceptors**, class-level before method-level.
4. The **target method**.

```ts
@Aspect({ order: 10 })
@Injectable()
export class OuterAspect {}

@Aspect({ order: 20 })
@Injectable()
export class InnerAspect {}
```

`OuterAspect` sits further from the method: it runs earlier on the way in and later on the way out. `order` defaults to `0`.

## What gets woven

Weaving applies to every class the container builds — controllers, services, player components — and happens once, after all providers exist. Aurora replaces each matched method on the instance itself, so:

- A method that no guard, aspect or interceptor matches is **left completely untouched** and pays nothing at runtime.
- Advice fires on internal service-to-service calls, not just on dispatcher entry points.
- Aspects are never advised themselves, so an aspect whose pointcut matches its own class will not recurse.
- Getters and setters are never woven; only ordinary methods are.

### Synchronous methods stay synchronous

The advice chain checks at each step whether the step below it finished synchronously, so a synchronous method advised by synchronous advice stays synchronous and allocates no promises. This matters for per-tick code.

The moment **any** advice in the chain is `async` — or the method itself is — the call becomes a promise for everyone above it. Keep that in mind before pointing an `async` aspect at a hot path:

```ts
// Leaves distanceTo() synchronous
@Before({ classes: 'GeometryService' })
public trace(joinPoint: JoinPoint): void {}

// Makes distanceTo() return a Promise
@Before({ classes: 'GeometryService' })
public async trace(joinPoint: JoinPoint): Promise<void> {}
```

## Aspects and guards together

Guards still run first and still short-circuit the call. Dispatchers run a handler's guards once and tell the woven chain not to repeat them, so a guarded event handler checks its guards exactly one time.

```ts
@UseGuards(AuthGuard)
@Controller()
export class AdminController {
    @OnClient('admin:ban')
    public onBan() {}
}
```

With a `@Before({ classes: 'AdminController' })` aspect in the application, `onBan` runs `AuthGuard` first, then the aspect, then the method.

## Next steps

- Compare with [Guards](./guards), which decide whether a call happens at all.
- See [Controllers & events](./controllers) for the dispatchers that supply `joinPoint.context`.
- Reference: [`JoinPoint`](/api/core/interfaces/JoinPoint), [`Interceptor`](/api/core/interfaces/Interceptor), [`Pointcut`](/api/core/interfaces/Pointcut).
