const {
    Blockchain,
    Block,
    TOKENOMICS,
    ZERO_ADDRESS,
    blockRewardAt,
    generateKeyPair,
    signTransaction
} = require('./index');

const MINER = '0x1111111111111111111111111111111111111111';

function mine(chain, times = 1, miner = MINER) {
    let block;
    for (let i = 0; i < times; i++) block = chain.minePendingTransactions(miner);
    return block;
}

// Construye y mina un bloque con el reward correcto, para poder manipularlo
// después y comprobar que la validación lo rechaza.
function buildBlock(chain, transactions, miner = MINER, overrides = {}) {
    const index = chain.chain.length;
    const emission = blockRewardAt(index);
    const feePool = transactions.reduce((sum, tx) => sum + Number(tx.amount) * TOKENOMICS.feeRate * (1 - TOKENOMICS.burnShare), 0);

    const rewardTx = {
        from: ZERO_ADDRESS,
        to: miner,
        amount: overrides.rewardAmount !== undefined ? overrides.rewardAmount : emission + feePool,
        nonce: 0,
        timestamp: Date.now(),
        isReward: true,
        emission: overrides.emission !== undefined ? overrides.emission : emission,
        feePool
    };

    const block = new Block(
        index,
        overrides.timestamp || Date.now(),
        [...transactions, rewardTx],
        overrides.difficulty !== undefined ? overrides.difficulty : chain.difficulty,
        miner,
        overrides.previousHash || chain.getLatestBlock().hash
    );
    block.mineBlock(block.difficulty);
    return block;
}

function signedTx(from, to, amount, nonce, keys) {
    const tx = { from, to, amount, nonce, timestamp: Date.now() };
    tx.signature = signTransaction(tx, keys.privateKey);
    tx.publicKey = keys.publicKey;
    return tx;
}

describe('consenso: génesis y validación', () => {
    test('el génesis es idéntico en todos los nodos', () => {
        const a = new Blockchain();
        const b = new Blockchain();
        expect(a.chain[0].hash).toBe(b.chain[0].hash);
        expect(a.chain[0].timestamp).toBe(b.chain[0].timestamp);
    });

    test('acepta un bloque bien minado', () => {
        const chain = new Blockchain({ retarget: false });
        mine(chain, 2);
        const block = buildBlock(chain, []);
        expect(chain.validateBlock(block)).toEqual({ valid: true });
    });

    test('rechaza un bloque cuyo hash no cumple el PoW', () => {
        const chain = new Blockchain({ retarget: false });
        const block = buildBlock(chain, []);
        block.nonce += 1; // el hash ya no corresponde al contenido
        const result = chain.validateBlock(block);
        expect(result.valid).toBe(false);
        expect(result.reason).toMatch(/hash|PoW/);
    });

    test('rechaza un reward inflado', () => {
        const chain = new Blockchain({ retarget: false });
        const block = buildBlock(chain, [], MINER, { rewardAmount: 999 });
        const result = chain.validateBlock(block);
        expect(result.valid).toBe(false);
        expect(result.reason).toMatch(/reward/);
    });

    test('rechaza un bloque con previousHash incorrecto', () => {
        const chain = new Blockchain({ retarget: false });
        const block = buildBlock(chain, [], MINER, { previousHash: 'f'.repeat(64) });
        const result = chain.validateBlock(block);
        expect(result.valid).toBe(false);
        expect(result.reason).toMatch(/previousHash/);
    });

    test('rechaza un bloque con dificultad que no toca', () => {
        const chain = new Blockchain({ retarget: false });
        const block = buildBlock(chain, [], MINER, { difficulty: 2 });
        const result = chain.validateBlock(block);
        expect(result.valid).toBe(false);
        expect(result.reason).toMatch(/dificultad/);
    });

    test('rechaza una transacción con firma inválida', () => {
        const chain = new Blockchain({ requireSignature: true, retarget: false });
        mine(chain, 2);

        const keys = generateKeyPair();
        chain.balances.set(keys.address, 100);

        const tx = signedTx(keys.address, '0xBob', 10, 0, keys);
        tx.amount = 99; // firma ya no corresponde

        const block = buildBlock(chain, [tx]);
        const result = chain.validateBlock(block);
        expect(result.valid).toBe(false);
        expect(result.reason).toMatch(/firma/);
    });

    test('rechaza doble gasto dentro del mismo bloque', () => {
        const chain = new Blockchain({ retarget: false });
        mine(chain, 1); // 12 BLAST

        const a = { from: MINER, to: '0xBob', amount: 10, nonce: 0, timestamp: Date.now() };
        const b = { from: MINER, to: '0xCarol', amount: 10, nonce: 1, timestamp: Date.now() };

        const block = buildBlock(chain, [a, b]);
        const result = chain.validateBlock(block);
        expect(result.valid).toBe(false);
        expect(result.reason).toMatch(/saldo/);
    });

    test('rechaza un nonce fuera de secuencia', () => {
        const chain = new Blockchain({ retarget: false });
        mine(chain, 2);

        const tx = { from: MINER, to: '0xBob', amount: 1, nonce: 7, timestamp: Date.now() };
        const block = buildBlock(chain, [tx]);
        const result = chain.validateBlock(block);
        expect(result.valid).toBe(false);
        expect(result.reason).toMatch(/nonce/);
    });
});

describe('consenso: fork-choice por trabajo acumulado', () => {
    test('adopta una cadena con más trabajo y recalcula el estado', () => {
        const local = new Blockchain({ retarget: false });
        mine(local, 1);

        const remote = new Blockchain({ retarget: false });
        mine(remote, 3, '0xOtroMinero');

        expect(local.replaceChain(remote.chain)).toBe(true);
        expect(local.chain).toHaveLength(4);
        expect(local.getBalance('0xOtroMinero')).toBe(36);
        expect(local.getBalance(MINER)).toBe(0);
        expect(local.getTotalEmitted()).toBe(36);
    });

    test('rechaza una cadena con menos trabajo', () => {
        const local = new Blockchain({ retarget: false });
        mine(local, 3);

        const remote = new Blockchain({ retarget: false });
        mine(remote, 1);

        expect(local.replaceChain(remote.chain)).toBe(false);
        expect(local.chain).toHaveLength(4);
    });

    test('rechaza una cadena inválida aunque sea más larga', () => {
        const local = new Blockchain({ retarget: false });
        const remote = new Blockchain({ retarget: false });
        mine(remote, 3);

        remote.chain[2].transactions[0].emission = 999;
        expect(local.replaceChain(remote.chain)).toBe(false);
        expect(local.chain).toHaveLength(1);
    });

    test('dos nodos con los mismos bloques convergen al mismo estado', () => {
        const a = new Blockchain({ retarget: false });
        const b = new Blockchain({ retarget: false });

        mine(a, 3, '0xMinero');
        expect(b.replaceChain(a.chain)).toBe(true);

        expect(b.getBalance('0xMinero')).toBe(a.getBalance('0xMinero'));
        expect(b.getTotalSupply()).toBe(a.getTotalSupply());
        expect(b.getChainWork()).toBe(a.getChainWork());
        expect(b.isValidChain()).toBe(true);
    });
});

describe('consenso: tope de suministro', () => {
    test('rechaza un bloque que acuña más de lo que queda hasta el tope', () => {
        const chain = new Blockchain({ retarget: false });
        mine(chain, 2);
        chain.chainEmitted = TOKENOMICS.maxSupply - 5;

        const valido = buildBlock(chain, [], MINER, { emission: 5, rewardAmount: 5 });
        expect(chain.validateBlock(valido)).toEqual({ valid: true });

        const inflado = buildBlock(chain, [], MINER, { emission: 12, rewardAmount: 12 });
        const result = chain.validateBlock(inflado);
        expect(result.valid).toBe(false);
        expect(result.reason).toMatch(/emisión/);
    });
});
