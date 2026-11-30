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
| `joinPoint.state`        | Scratch object shared by every advice on this one call. See below.             |
| `joinPoint.proceed()`    | Continues the chain. `@Around` and interceptors only.                          |

`joinPoint.context` is present only when the call arrived through an event, RPC or keybind dispatcher. A plain service-to-service call has no context, so check before using it.

### Passing state between advice

`joinPoint.state` is a plain object shared by every piece of advice applied to
one call, and by nothing else. It is what lets `@Before` hand something to an
`@After*` kind:

```ts
@Before({ metadata: AUDIT_KEY }, { detached: true })
public capture(joinPoint: JoinPoint): void {
    joinPoint.state['audit'] = { startedAt: Date.now(), args: snapshot(joinPoint.args) };
}

@AfterReturning({ metadata: AUDIT_KEY }, { detached: true })
public async write(joinPoint: JoinPoint): Promise<void> {
    await this.logs.record(buildEntry(joinPoint.state['audit']));
}
```

A field on the aspect cannot do this. Aspects are singletons, so two concurrent
calls to the same async method would overwrite each other's start time. Each
call gets its own `state` object, so they stay separate.

The object is created on first access, so advice that never touches it costs
nothing. Access keys with brackets rather than dots: `state` is an index
signature, and `noPropertyAccessFromIndexSignature` rejects `state.audit`.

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

### Around advice owns the return value, including the promise

Whatever `@Around` advice returns becomes the result of the call, so advice that
proceeds and then returns something else detaches the caller from the real
result:

```ts
@Around({ classes: 'AccountService' })
public measure(joinPoint: JoinPoint): unknown {
    joinPoint.proceed();   // the promise goes nowhere

    // the caller awaits this instead of the method's result
}
```

Always `return joinPoint.proceed()`, or `await` it inside async advice and
return the value. Aurora reports this case through the advice error handler
(`around advice discarded the promise returned by proceed()`) and attaches a
handler to the orphaned promise so a rejection is logged instead of going
unhandled, but it cannot hand the caller back a result the advice threw away.

Skipping `proceed()` entirely stays legal: that is how an interceptor serves a
cached value or short-circuits a call.

### Detached advice: async that cannot touch the call

Observational advice usually wants to do I/O (write an audit row, push to a
queue) without the advised method waiting for it. Pass `{ detached: true }` as
the second argument to any advice decorator except `@Around`:

```ts
@Aspect()
@Injectable()
export class AuditAspect {
    constructor(private readonly logs: LogService) {}

    @AfterReturning({ metadata: AUDIT_KEY }, { detached: true })
    public async audit(joinPoint: JoinPoint, result: unknown): Promise<void> {
        await this.logs.record(buildEntry(joinPoint, result));
    }
}
```

Detached advice **cannot affect the call it observes**. The chain fires it and
moves on: the promise it returns is never awaited, so a synchronous method stays
synchronous, and an error it throws or rejects with is reported through the
advice error handler instead of reaching the caller.

That is what makes `async` safe here. Without `detached`, the advice above would
turn every method it matched into a promise-returning one.

`@Around` cannot be detached, and the decorator throws if you try. Around advice
exists to decide the result of the call, so the chain has to wait for it.

### Aurora warns when async advice meets a sync method

At weave time, advice that is `async` and not detached, woven into a method that
is not `async`, produces a warning naming both:

```
[AspectWeaver] HealthService.applyDamage is synchronous, but async advice
(AuditAspect.audit) is woven into it, so every caller now receives a promise.
Make the advice synchronous, or declare it with { detached: true } if it only observes.
```

This is worth taking seriously. The failure it describes is silent: a method
declared `boolean` that now returns a promise is still truthy, so
`if (health.applyDamage(...))` becomes permanently true with no error anywhere.
TypeScript will not catch it either, because weaving changes the runtime value,
not the declared type.

Interceptors are not checked, since they are resolved on first call rather than
at weave time.

### Async advice removes a synchronous throw from the caller

The same rule has a sharp edge worth stating on its own. If a method throws
synchronously and an `@AfterThrowing` or `@After` advice on it is `async`, the
chain has to wait for that advice before it can rethrow. The call therefore
returns a **rejected promise** instead of throwing, and a synchronous
`try/catch` around it never fires:

```ts
// Synchronous caller, synchronous throw, async advice
@AfterThrowing({ classes: 'VehicleService' })
public async audit(joinPoint: JoinPoint, error: unknown): Promise<void> {}

try {
    vehicles.spawn();   // throws synchronously when unadvised
} catch {
    // never reached once the advice above is async
}
```

Keep observational advice synchronous on any method a synchronous caller relies
on, make the caller `await`, or mark the advice `{ detached: true }` so the
chain never waits for it and the synchronous throw survives.

### Advice does not recurse into itself

A woven method called from inside an advice body runs **unadvised**. Without
that rule the `TimingAspect` above would re-enter its own advice the moment it
touched the logger, and recurse until the stack overflowed. The suppression
covers the synchronous part of an advice body; once your advice awaits, later
calls are advised normally.

Framework infrastructure is never woven at all: the logger, the platform driver
and the config service are excluded, so `{ classes: '*' }` cannot reach them.

### Guards do not run on lifecycle hooks

`onAppInit`, `onAppStarted`, `onAppShutdown`, `onAttach` and `onDetach` are
called directly by the framework, never through a dispatcher. Guards are not
woven onto them, because a class-level guard would otherwise deny every hook on
the class. Aspects still apply to them.

### Guards on internal calls see no player

When a guarded method is reached as an ordinary service-to-service call rather
than through a dispatcher, the `ExecutionContext` is marked `synthetic: true`
and carries no `player`, `payload` or `source`. Those values would have come
from the caller's arguments, which no transport validated. Check the flag if a
guard needs to behave differently there:

```ts
public canActivate(context: ExecutionContext): boolean {
    if (context.synthetic) return false;   // fail closed off-transport
    ...
}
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
