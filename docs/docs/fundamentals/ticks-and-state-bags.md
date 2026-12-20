---
title: Ticks, intervals and state bags
sidebar_label: Ticks and state bags
---

Ticks, intervals and state bag handlers let a controller method run on a schedule or react to a state bag change. You declare the behaviour on the method; Aurora Framework binds it on the platform driver at boot and releases it when the application closes, so there is no `setTick`, `setInterval` or `AddStateBagChangeHandler` to wire and no handle to keep.

```ts title="src/fuel/fuel.controller.ts"
import { Controller } from '@aurora-mp/core';
import { Every, OnOwnState, OnTick } from '@aurora-mp/client';
import { FuelService } from './fuel.service';

@Controller()
export class FuelController {
    constructor(private readonly fuel: FuelService) {}

    @OnTick()
    public drawGauge(): void {
        this.fuel.drawGauge();
    }

    @Every(1000)
    public burn(): void {
        this.fuel.burn();
    }

    @OnOwnState('fuel')
    public onFuelChanged(value: number): void {
        this.fuel.setLevel(value);
    }
}
```

## The decorators

| Decorator                  | Package                                  | Runs                                              | Handler arguments            |
| -------------------------- | ---------------------------------------- | ------------------------------------------------- | ---------------------------- |
| `@OnTick(options?)`        | `@aurora-mp/client`, `@aurora-mp/server` | On every platform tick, through the driver.       | none                         |
| `@Every(ms, options?)`     | `@aurora-mp/client`, `@aurora-mp/server` | Every `ms` milliseconds, through `setInterval`.   | none                         |
| `@OnOwnState(key)`         | `@aurora-mp/client`                      | When `key` changes on the local player's state bag. | `(value)`                  |
| `@OnAnyState(key)`         | `@aurora-mp/client`                      | When `key` changes on any entity's state bag.     | `(bagName, key, value)`      |

`@Every` throws at load time if `ms` is not a finite number greater than zero. `OnTick` and `Every` are defined in core and re-exported by both packages; state bag handlers are client-side only.

A handler may be `async`. A returned promise is awaited for error handling, not for scheduling: the next tick or interval fires regardless of whether the previous promise has settled.

## Behaviour

- **Released on close.** Every bound loop and state bag handler is stopped or removed when the application closes, before `onAppShutdown` runs. You never clear them yourself.
- **No guards.** These handlers have no caller, so `@UseGuards()` and the rest of the request pipeline do not wrap them. Put any check inside the method.
- **Throwing handlers log once.** If a handler throws (or returns a rejected promise), the error is logged with the handler's name and then muted, so a broken tick does not flood the console every frame. When the handler succeeds again, the next failure is logged again.
- **Unsupported drivers.** A driver opts in through `onTick` and `onStateBagChange`. On a driver without them the binder logs a warning at boot and skips the declarations, leaving the rest of the application untouched. A named `@OnTick` skipped on a driver without `onTick` is not registered with `TickRegistry`, so `start(name)` warns about an unknown loop.

## Named loops and `TickRegistry`

`@OnTick` and `@Every` accept an options object:

| Option      | Default | Meaning                                                                          |
| ----------- | ------- | -------------------------------------------------------------------------------- |
| `name`      | none    | Registers the loop under this name so it can be started and stopped at runtime.  |
| `autoStart` | `true`  | Whether the loop starts at boot. `false` requires a `name`.                      |

`autoStart: false` without a `name` throws when the decorator is applied, since nothing could ever start the loop. Names must be unique across the whole application: two loops with the same name abort the boot with an error naming both, before any loop starts.

`TickRegistry` is injectable by class from any controller or provider, and drives the named loops:

| Method              | Returns                                                                                         |
| ------------------- | ----------------------------------------------------------------------------------------------- |
| `start(name)`       | `true` if started; `false` if already running, failed to start or unknown.                      |
| `stop(name)`        | `true` if stopped; `false` if not running or unknown.                                           |
| `isRunning(name)`   | Whether the loop is currently running. Unknown names are not running.                           |

Unknown names log a warning. Failures while starting or stopping are logged and do not throw.

Named loops are registered when the application starts, after `onAppInit` has run. Call `start` and `stop` from `onAppStarted` or later, not from `onAppInit`, where every name is still unknown.

### Client example

A visuals tick that only runs while the player is aiming:

```ts title="src/fuel/nozzle.controller.ts"
import { Controller } from '@aurora-mp/core';
import { OnTick, TickRegistry } from '@aurora-mp/client';
import { NozzleService } from './nozzle.service';

@Controller()
export class NozzleController {
    constructor(
        private readonly nozzle: NozzleService,
        private readonly ticks: TickRegistry,
    ) {}

    @OnTick({ name: 'nozzle-aim', autoStart: false })
    public drawAim(): void {
        this.nozzle.drawAim();
    }

    public startAiming(): void {
        this.ticks.start('nozzle-aim');
    }

    public stopAiming(): void {
        this.ticks.stop('nozzle-aim');
    }
}
```

### Server example

An `@Every` loop started and stopped by a service:

```ts title="src/shift/shift.controller.ts"
import { Controller } from '@aurora-mp/core';
import { Every } from '@aurora-mp/server';
import { ShiftService } from './shift.service';

@Controller()
export class ShiftController {
    constructor(private readonly shifts: ShiftService) {}

    @Every(5000, { name: 'shift-payroll', autoStart: false })
    public payRoll(): void {
        this.shifts.payRoll();
    }
}
```

```ts title="src/shift/shift.service.ts"
import { Injectable } from '@aurora-mp/core';
import { TickRegistry } from '@aurora-mp/server';

@Injectable()
export class ShiftService {
    constructor(private readonly ticks: TickRegistry) {}

    public openShift(): void {
        this.ticks.start('shift-payroll');
    }

    public closeShift(): void {
        this.ticks.stop('shift-payroll');
    }

    public payRoll(): void {
        // pay everyone on shift
    }
}
```

### When the application closes

`close()` stops every running named loop and then forgets all of them, so `start` after a close returns `false` with an unknown-loop warning instead of reviving a loop.

## Platform support

The FiveM client driver implements both `onTick` and `onStateBagChange`, and the FiveM server driver implements `onTick`. Named loops declared with `@OnTick` on a driver without `onTick` are skipped with a warning; `@Every` needs no driver support. An `@OnOwnState` handler is filtered by the local player's server id read at boot, so it is not re-targeted if that id changes later.
