---
title: Keybinds
sidebar_label: Keybinds
---

Keybinds let a client controller method react to a key press. You declare the binding on the method; Aurora Framework registers it on the platform driver at boot, so there is no service to inject and no hook to call.

Because the binding goes through the platform, the player can rebind the key from the game's own settings UI (FiveM exposes them under *Settings → Key Bindings → FiveM*).

```ts title="src/hud/hud.controller.ts"
import { Controller } from '@aurora-mp/core';
import { Keybind } from '@aurora-mp/client';
import { HudService } from './hud.service';

@Controller()
export class HudController {
    constructor(private readonly hudService: HudService) {}

    @Keybind({ command: 'hud:openChat', description: 'Open chat', key: 't' })
    public onOpenChat(): void {
        this.hudService.openChat();
    }

    @Keybind({ command: 'hud:togglePhone', description: 'Toggle phone', key: 'F1' })
    public onTogglePhone(): void {
        this.hudService.togglePhone();
    }
}
```

## Options

| Option        | Required | Meaning                                                                                      |
| ------------- | -------- | -------------------------------------------------------------------------------------------- |
| `command`     | yes      | Unique id of the binding. The driver derives the platform command name from it.                |
| `description` | yes      | Label shown in the platform's key bindings page.                                               |
| `key`         | yes      | Default key, spelled the way the platform expects it (`'t'`, `'F1'`, `'LEFT'` on FiveM).       |
| `mapper`      | no       | Input device. Defaults to the driver's own default (`'keyboard'` on FiveM).                    |

:::warning
FiveM expects its own key identifiers. Arrow keys are `LEFT` / `RIGHT` / `UP` / `DOWN` in uppercase; the lowercase spellings bind to nothing and fail silently.
:::

## Uniqueness

`command` must be unique across the whole application:

- Declaring the same command twice on one controller throws at load time.
- When two controllers claim the same command, the binder registers the first one and logs a warning for the rest.

## Guards

Keybinds run through the same pipeline as events, so `@UseGuards()` applies to a keybind method exactly as it does to an event handler. A guard that denies access simply skips the key press.

## Platform support

Keybinds are client-side only, and a driver opts in by implementing `registerKeybind`. The FiveM client driver does; drivers that do not log a warning at boot and ignore the declaration, leaving the rest of the application untouched.

A default key is only a default: once the player rebinds it, the platform remembers their choice, and changing the `key` in code no longer moves it.
