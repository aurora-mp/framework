import 'reflect-metadata';
import { decodePlayerRefs, decodeRemotePlayerRefs, encodePlayerRefs } from './player-entity-ref';
import { PlayerEntity } from './player';
import type { PlayerRegistry } from './player-registry';

const REF_KIND = '@@aurora/player-entity-ref';

function registryWith(sources: number[]): PlayerRegistry {
    const map = new Map(sources.map((s) => [s, { source: s, name: `player${s}` }]));
    return { get: (source: number) => map.get(source) } as unknown as PlayerRegistry;
}

describe('player entity refs', () => {
    const registry = registryWith([1, 2]);

    it('resolves a local ref for any player', () => {
        const out = decodePlayerRefs([{ kind: REF_KIND, source: 1 }], registry);
        expect(out[0]).toEqual({ source: 1, name: 'player1' });
    });

    it('resolves a remote ref only when it names the sender', () => {
        const out = decodeRemotePlayerRefs([{ kind: REF_KIND, source: 2 }], registry, 2);
        expect(out[0]).toEqual({ source: 2, name: 'player2' });
    });

    it('strips a forged ref naming another player', () => {
        const out = decodeRemotePlayerRefs([{ kind: REF_KIND, source: 1 }], registry, 2);
        expect(out[0]).toBeUndefined();
    });

    it('strips a ref when the transport reported no sender', () => {
        const out = decodeRemotePlayerRefs([{ kind: REF_KIND, source: 1 }], registry, undefined);
        expect(out[0]).toBeUndefined();
    });

    it('leaves ordinary arguments untouched', () => {
        expect(decodeRemotePlayerRefs([{ amount: 10 }, 'x', 5], registry, 2)).toEqual([{ amount: 10 }, 'x', 5]);
    });

    it('encodes a PlayerEntity into the wire shape', () => {
        const entity = Object.create(PlayerEntity.prototype) as PlayerEntity;
        Object.defineProperty(entity, 'source', { value: 7 });
        expect(encodePlayerRefs([entity])).toEqual([{ kind: REF_KIND, source: 7 }]);
    });
});
