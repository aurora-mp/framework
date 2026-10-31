import {
    IPlatformDriver,
    RpcError,
    RpcErrorCode,
    RpcFacade,
    type RpcFacadeOptions,
    Unsubscribe,
    toRpcError,
} from '@aurora-mp/core';

export interface RageServerDriverOptions extends Pick<RpcFacadeOptions, 'timeoutMs' | 'genericErrorMessage'> {
    readonly onError?: (error: unknown, context: { rpcName: string; player?: number }) => void;
}

/**
 * Implements the IPlatformDriver interface using the RAGE Multiplayer server-side API.
 */
export class RageServerDriver implements IPlatformDriver<PlayerMp> {
    private readonly facade: RpcFacade;
    private readonly onErrorHook?: RageServerDriverOptions['onError'];

    private currentPlayer: PlayerMp | undefined;
    private disposed = false;
    private readonly listeners: Array<{ name: string; cb: (...args: unknown[]) => void }> = [];

    public constructor(options: RageServerDriverOptions = {}) {
        this.onErrorHook = options.onError;
        const facadeOptions: RpcFacadeOptions = {
            onError: (error, context) => this.onErrorHook?.(error, context),
            ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
            ...(options.genericErrorMessage !== undefined ? { genericErrorMessage: options.genericErrorMessage } : {}),
        };
        this.facade = new RpcFacade(facadeOptions);
    }

    public init(): this {
        this.addListener('playerQuit', (player: unknown) => {
            const id = playerId(player);
            if (id !== undefined) this.facade.cancelPlayer(id);
        });
        return this;
    }

    public dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        this.facade.dispose();
        for (const { name, cb } of this.listeners) {
            try {
                mp.events.remove(name, cb);
            } catch {}
        }
        this.listeners.length = 0;
    }

    public getInvocationSource(): number | undefined {
        return this.currentPlayer?.id;
    }

    public resolveNativePlayer(source: number): PlayerMp | undefined {
        return mp.players.at(source) ?? undefined;
    }

    public getPlayerName(source: number): string | undefined {
        return mp.players.at(source)?.name;
    }

    public getPlayerPosition(source: number): { x: number; y: number; z: number } | undefined {
        const pos = mp.players.at(source)?.position;
        return pos ? { x: pos.x, y: pos.y, z: pos.z } : undefined;
    }

    public getPlayerHeading(source: number): number | undefined {
        return mp.players.at(source)?.heading;
    }

    public getPlayerDimension(source: number): number | undefined {
        return mp.players.at(source)?.dimension;
    }

    public setPlayerDimension(source: number, dimension: number): void {
        const player = mp.players.at(source);
        if (player) player.dimension = dimension;
    }

    public getPlayerVehicle(source: number): unknown {
        return mp.players.at(source)?.vehicle ?? undefined;
    }

    public getPlayerModel(source: number): number | undefined {
        return mp.players.at(source)?.model;
    }

    public setPlayerModel(source: number, model: number): void {
        const player = mp.players.at(source);
        if (player) player.model = model;
    }

    public getPlayerHealth(source: number): number | undefined {
        return mp.players.at(source)?.health;
    }

    public setPlayerHealth(source: number, health: number): void {
        const player = mp.players.at(source);
        if (player) player.health = health;
    }

    public setPlayerVariable(source: number, key: string, value: unknown): void {
        mp.players.at(source)?.setVariable(key, value as never);
    }

    public getPlayerVariable(source: number, key: string): unknown {
        return mp.players.at(source)?.getVariable(key);
    }

    public onPlayerJoin(listener: (source: number) => void): Unsubscribe {
        return this.addListener('playerJoin', (player: unknown) => {
            const id = playerId(player);
            if (id !== undefined) listener(id);
        });
    }

    public onPlayerDrop(listener: (source: number, reason?: string) => void): Unsubscribe {
        return this.addListener('playerQuit', (player: unknown, exitType: unknown, reason: unknown) => {
            const id = playerId(player);
            if (id === undefined) return;
            const detail = typeof reason === 'string' ? reason : typeof exitType === 'string' ? exitType : undefined;
            listener(id, detail);
        });
    }

    public on(eventName: string, listener: (...args: unknown[]) => void): Unsubscribe {
        return this.addListener(eventName, listener);
    }

    public off(eventName: string, listener: (...args: unknown[]) => void): void {
        mp.events.remove(eventName, listener);
    }

    public onClient(eventName: string, listener: (player: PlayerMp, ...args: unknown[]) => void): Unsubscribe {
        return this.addListener(eventName, (player: unknown, ...args: unknown[]) => {
            if (!isPlayer(player)) return;
            const previous = this.currentPlayer;
            this.currentPlayer = player;
            try {
                listener(player, ...args);
            } finally {
                this.currentPlayer = previous;
            }
        });
    }

    public emit(eventName: string, ...args: unknown[]): void {
        mp.events.call(eventName, ...args);
    }

    public emitClient(player: PlayerMp, eventName: string, ...args: unknown[]): void {
        player.call(eventName, args);
    }

    public invokeClient<T = unknown>(player: PlayerMp, rpcName: string, ...args: unknown[]): Promise<T> {
        const id = playerId(player);
        if (id === undefined) {
            return Promise.reject(new RpcError(`Invalid player target for RPC '${rpcName}'`, RpcErrorCode.BAD_TARGET));
        }

        return this.facade.invoke<T>({
            rpcName,
            player: id,
            send: (signal) =>
                new Promise<T>((resolve, reject) => {
                    let settled = false;
                    const onAbort = () => {
                        if (settled) return;
                        settled = true;
                        reject(signal.reason);
                    };
                    signal.addEventListener('abort', onAbort, { once: true });

                    void player.callProc(rpcName, args as unknown[]).then(
                        (value: unknown) => {
                            if (settled) return;
                            settled = true;
                            signal.removeEventListener('abort', onAbort);
                            resolve(value as T);
                        },
                        (error: unknown) => {
                            if (settled) return;
                            settled = true;
                            signal.removeEventListener('abort', onAbort);
                            reject(error);
                        },
                    );
                }),
        });
    }

    public onRpcServer(rpcName: string, handler: (...args: unknown[]) => Promise<unknown> | unknown): Unsubscribe {
        const wrapped = this.facade.wrapHandler(rpcName, handler);
        const proc = async (player: unknown, ...allArgs: unknown[]) => {
            const previous = this.currentPlayer;
            const sourceId = isPlayer(player)
                ? player.id
                : typeof player === 'number'
                  ? player
                  : typeof allArgs[0] === 'number'
                    ? allArgs[0]
                    : undefined;
            const payloadArgs =
                typeof player === 'object' && !isPlayer(player) && typeof allArgs[0] === 'number'
                    ? allArgs.slice(1)
                    : allArgs;
            const resolvedPlayer = sourceId !== undefined ? (mp.players.at(sourceId) ?? undefined) : undefined;
            if (resolvedPlayer) this.currentPlayer = resolvedPlayer;

            try {
                const { result, error } = await wrapped(...payloadArgs);
                if (error != null) throw toRpcError(error, 'Client RPC handler failed');
                return result ?? null;
            } finally {
                this.currentPlayer = previous;
            }
        };
        mp.events.addProc(rpcName, proc);
        const unsub: Unsubscribe = () => {
            try {
                mp.events.addProc(rpcName, async () => null);
            } catch {}
        };
        return unsub;
    }

    private addListener(eventName: string, cb: (...args: unknown[]) => void): Unsubscribe {
        mp.events.add(eventName, cb);
        const entry = { name: eventName, cb };
        this.listeners.push(entry);
        return () => {
            try {
                mp.events.remove(eventName, cb);
            } catch {}
            const idx = this.listeners.indexOf(entry);
            if (idx >= 0) this.listeners.splice(idx, 1);
        };
    }
}

function isPlayer(value: unknown): value is PlayerMp {
    return typeof value === 'object' && value !== null && 'id' in value && typeof (value as PlayerMp).id === 'number';
}

function playerId(value: unknown): number | undefined {
    return isPlayer(value) ? value.id : undefined;
}
