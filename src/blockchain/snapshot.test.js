const { Blockchain, generateKeyPair, RETARGET_WINDOW } = require('./index');

describe('poda y snapshots', () => {
    test('podar no pierde estado ni trabajo', () => {
        const chain = new Blockchain({ retarget: false });
        const miner = generateKeyPair().address;

        for (let i = 0; i < 20; i++) chain.minePendingTransactions(miner);

        const workBefore = chain.getChainWork();
        const balanceBefore = chain.getBalance(miner);
        const heightBefore = chain.getHeight();

        expect(chain.prune(10)).toBe(true);

        expect(chain.getHeight()).toBe(heightBefore);
        expect(chain.getBalance(miner)).toBe(balanceBefore);
        expect(chain.getChainWork()).toBe(workBefore);
        expect(chain.chain.length).toBe(10);
        expect(chain.baseHeight).toBe(heightBefore - 9);
        expect(chain.isValidChain()).toBe(true);
    });

    test('no poda si no hay bloques suficientes', () => {
        const chain = new Blockchain({ retarget: false });
        chain.minePendingTransactions(generateKeyPair().address);
        expect(chain.prune(RETARGET_WINDOW + 1)).toBe(false);
    });

    test('el snapshot se restaura y la cadena sigue creciendo', () => {
        const chain = new Blockchain({ retarget: false });
        const miner = generateKeyPair().address;

        for (let i = 0; i < 15; i++) chain.minePendingTransactions(miner);
        chain.prune(8);

        const snapshot = JSON.parse(JSON.stringify(chain.snapshot()));

        const restored = new Blockchain({ retarget: false });
        expect(restored.restore(snapshot)).toBe(true);

        expect(restored.getHeight()).toBe(chain.getHeight());
        expect(restored.getBalance(miner)).toBe(chain.getBalance(miner));
        expect(restored.getChainWork()).toBe(chain.getChainWork());
        expect(restored.isValidChain()).toBe(true);

        // Sigue minando sobre la cadena podada sin romper el índice.
        const next = restored.minePendingTransactions(miner);
        expect(next.index).toBe(chain.getHeight() + 1);
        expect(restored.isValidChain()).toBe(true);
    });

    test('un snapshot completo (sin poda) recalcula el estado', () => {
        const chain = new Blockchain({ retarget: false });
        const miner = generateKeyPair().address;
        chain.minePendingTransactions(miner);
        chain.minePendingTransactions(miner);

        const restored = new Blockchain({ retarget: false });
        expect(restored.restore(chain.snapshot())).toBe(true);
        expect(restored.getBalance(miner)).toBe(24);
        expect(restored.baseHeight).toBe(0);
    });

    test('las quemas de la app sobreviven al reinicio', () => {
        const chain = new Blockchain({ retarget: false });
        const miner = generateKeyPair().address;
        chain.minePendingTransactions(miner);
        chain.minePendingTransactions(miner);
        chain.minePendingTransactions(miner);

        const before = chain.getBalance(miner);
        chain.burn(miner, 10);

        const restored = new Blockchain({ retarget: false });
        expect(restored.restore(JSON.parse(JSON.stringify(chain.snapshot())))).toBe(true);

        expect(restored.getBalance(miner)).toBe(before - 10);
        expect(restored.getTotalBurned()).toBe(10);
        expect(restored.getTotalSupply()).toBe(chain.getTotalSupply());
    });

    test('un nodo podado no acepta una cadena completa de un peer', () => {
        const chain = new Blockchain({ retarget: false });
        const miner = generateKeyPair().address;
        for (let i = 0; i < 10; i++) chain.minePendingTransactions(miner);
        chain.prune(6);

        const full = new Blockchain({ retarget: false });
        for (let i = 0; i < 20; i++) full.minePendingTransactions(miner);

        expect(chain.replaceChain(full.chain)).toBe(false);
    });
});
