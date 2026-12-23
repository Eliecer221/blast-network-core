const { Blockchain, generateKeyPair } = require('../blockchain');
const { createMining } = require('./mining');

describe('control de minado', () => {
    let blockchain;
    let miner;

    beforeEach(() => {
        jest.useFakeTimers();
        blockchain = new Blockchain();
        miner = generateKeyPair().address;
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    test('arranca apagado y no acuña hasta que se activa', () => {
        const mining = createMining({ blockchain, miner, blockTime: 5, jitter: 0 });
        const alturaInicial = blockchain.getHeight();

        jest.advanceTimersByTime(20000);

        expect(mining.estado().activo).toBe(false);
        expect(blockchain.getHeight()).toBe(alturaInicial);
    });

    test('activo acuña un bloque por intervalo y paga al minero', () => {
        const mining = createMining({ blockchain, miner, blockTime: 5, jitter: 0 });
        mining.activar();

        jest.advanceTimersByTime(15000);

        expect(blockchain.getHeight()).toBe(3);
        expect(blockchain.getBalance(miner)).toBeGreaterThan(0);
        expect(mining.estado()).toMatchObject({ activo: true, minero: miner, bloquesMinados: 3 });
    });

    test('desactivar detiene el minado y deja la altura quieta', () => {
        const mining = createMining({ blockchain, miner, blockTime: 5, jitter: 0 });
        mining.activar();
        jest.advanceTimersByTime(10000);

        const altura = blockchain.getHeight();
        mining.desactivar();
        jest.advanceTimersByTime(30000);

        expect(mining.estado().activo).toBe(false);
        expect(blockchain.getHeight()).toBe(altura);
    });

    test('con activo:true arranca minando sin esperar a que nadie lo encienda', () => {
        const mining = createMining({ blockchain, miner, blockTime: 5, activo: true, jitter: 0 });

        jest.advanceTimersByTime(10000);

        expect(mining.estado().activo).toBe(true);
        expect(blockchain.getHeight()).toBe(2);
    });

    test('alternar sin argumento cambia el estado y repetirlo no duplica el timer', () => {
        const mining = createMining({ blockchain, miner, blockTime: 5, jitter: 0 });

        expect(mining.alternar().activo).toBe(true);
        expect(mining.alternar(true).activo).toBe(true);

        jest.advanceTimersByTime(10000);
        expect(blockchain.getHeight()).toBe(2);

        expect(mining.alternar().activo).toBe(false);
        expect(mining.alternar(false).activo).toBe(false);
    });

    test('con jitter el ritmo varía pero sigue acuñando', () => {
        const mining = createMining({ blockchain, miner, blockTime: 5 });
        mining.activar();

        jest.advanceTimersByTime(20000);

        const altura = blockchain.getHeight();
        expect(altura).toBeGreaterThanOrEqual(3);
        expect(altura).toBeLessThanOrEqual(5);
    });
});
