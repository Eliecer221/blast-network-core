const { Blockchain, TOKENOMICS, blockRewardAt, generateKeyPair, signTransaction, verifyTransaction } = require('./index');

const MINER = '0x1111111111111111111111111111111111111111';
const ALICE = '0x2222222222222222222222222222222222222222';
const BOB = '0x3333333333333333333333333333333333333333';

function mine(chain, times = 1) {
    let block;
    for (let i = 0; i < times; i++) block = chain.minePendingTransactions(MINER);
    return block;
}

describe('emisión de la rueda', () => {
    test('el génesis no tiene premine', () => {
        const chain = new Blockchain();
        expect(chain.getTotalSupply()).toBe(0);
        expect(chain.balances.size).toBe(0);
        expect(chain.chain).toHaveLength(1);
    });

    test('el reward halving llega a la cola y nunca vale 0', () => {
        expect(blockRewardAt(0)).toBe(12);
        expect(blockRewardAt(6307199)).toBe(12);
        expect(blockRewardAt(6307200)).toBe(6);
        expect(blockRewardAt(12614400)).toBe(3);
        expect(blockRewardAt(18921600)).toBe(1.5);
        expect(blockRewardAt(25228800)).toBe(0.75);

        // Era 5 en adelante: cola perpetua de 0,5
        expect(blockRewardAt(31536000)).toBe(TOKENOMICS.tailReward);
        expect(blockRewardAt(100000000)).toBe(TOKENOMICS.tailReward);
        expect(blockRewardAt(Number.MAX_SAFE_INTEGER)).toBe(TOKENOMICS.tailReward);
    });

    test('el calendario emite 75,69 M en el primer año', () => {
        const blocksPerYear = TOKENOMICS.halvingInterval;
        expect(blocksPerYear * TOKENOMICS.initialReward / 1e6).toBeCloseTo(75.6864, 4);
        expect(Math.round((365 * 24 * 3600) / TOKENOMICS.blockTime)).toBe(blocksPerYear);
    });

    test('el minero cobra la emisión del bloque', () => {
        const chain = new Blockchain();
        mine(chain);

        expect(chain.getBalance(MINER)).toBe(12);
        expect(chain.getTotalEmitted()).toBe(12);
        expect(chain.getTotalSupply()).toBe(12);
        expect(chain.getMiningPool()).toBe(0);
    });

    test('el reward se acuña, no sale de un pozo finito', () => {
        const chain = new Blockchain({ retarget: false });
        mine(chain, 40);

        expect(chain.getTotalEmitted()).toBe(40 * 12);
        expect(chain.getBalance(MINER)).toBe(480);
        expect(chain.isValidChain()).toBe(true);
    });

    test('las transacciones pendientes se limpian al minar', () => {
        const chain = new Blockchain();
        mine(chain, 3);
        chain.difficulty = 1;

        chain.addTransaction({ from: MINER, to: BOB, amount: 10, nonce: 0 });
        expect(chain.pendingTransactions).toHaveLength(1);

        const block = mine(chain);
        expect(chain.pendingTransactions).toHaveLength(0);
        // 1 transacción + 1 reward
        expect(block.transactions).toHaveLength(2);

        const next = mine(chain);
        expect(next.transactions).toHaveLength(1);
        expect(chain.getBalance(BOB)).toBe(10);
    });

    test('un bloque no acepta más transacciones que su límite', () => {
        const chain = new Blockchain({ maxTxPerBlock: 2, retarget: false });
        mine(chain, 10);
        chain.difficulty = 1;

        for (let i = 0; i < 3; i++) {
            chain.addTransaction({ from: MINER, to: BOB, amount: 5, nonce: i });
        }

        const block = mine(chain);
        expect(block.transactions).toHaveLength(3); // 2 + reward
        expect(chain.pendingTransactions).toHaveLength(1);

        const next = mine(chain);
        expect(next.transactions).toHaveLength(2); // 1 + reward
        expect(chain.pendingTransactions).toHaveLength(0);
        expect(chain.getBalance(BOB)).toBe(15);
    });
});

describe('nonce y validación de transacciones', () => {
    test('el nonce se consume al encolar y bloquea el replay', () => {
        const chain = new Blockchain({ retarget: false });
        mine(chain, 2);
        chain.difficulty = 1;

        chain.addTransaction({ from: MINER, to: BOB, amount: 10, nonce: 0 });
        // El nonce pendiente cuenta: repetir el 0 choca con el mempool.
        expect(() => chain.addTransaction({ from: MINER, to: BOB, amount: 10, nonce: 0 }))
            .toThrow(/Invalid nonce: expected 1/);

        chain.addTransaction({ from: MINER, to: BOB, amount: 5, nonce: 1 });
        expect(chain.pendingTransactions).toHaveLength(2);
    });

    test('rechaza importes inválidos y saldo insuficiente', () => {
        const chain = new Blockchain({ retarget: false });
        mine(chain, 2);

        expect(() => chain.addTransaction({ from: MINER, to: BOB, amount: 0, nonce: 0 }))
            .toThrow('Invalid amount');
        expect(() => chain.addTransaction({ from: MINER, to: BOB, amount: -5, nonce: 0 }))
            .toThrow('Invalid amount');
        expect(() => chain.addTransaction({ from: ALICE, to: BOB, amount: 1, nonce: 0 }))
            .toThrow(/Insufficient balance/);
        expect(() => chain.addTransaction({ from: MINER, to: BOB, amount: 1000, nonce: 0 }))
            .toThrow(/Insufficient balance/);
    });

    test('exige firma válida cuando requireSignature está activo', () => {
        const chain = new Blockchain({ requireSignature: true });
        mine(chain, 2);
        chain.difficulty = 1;

        const keypair = generateKeyPair();
        chain.creditApp(keypair.address, 1000);

        const unsigned = { from: keypair.address, to: BOB, amount: 10, nonce: 0 };
        expect(() => chain.addTransaction(unsigned)).toThrow('Signature required');

        const signature = signTransaction(unsigned, keypair.privateKey);
        expect(verifyTransaction(unsigned, signature, keypair.publicKey)).toBe(true);

        chain.addTransaction({ ...unsigned, signature, publicKey: keypair.publicKey });
        expect(chain.pendingTransactions).toHaveLength(1);

        const tampered = { ...unsigned, nonce: 1, amount: 999, signature, publicKey: keypair.publicKey };
        expect(() => chain.addTransaction(tampered)).toThrow('Invalid signature');
    });
});

describe('rueda: comisiones, quema y pozo', () => {
    test('la comisión se parte 50% quema / 50% pozo y la cobra el minero', () => {
        const chain = new Blockchain({ retarget: false });
        mine(chain, 10);
        chain.difficulty = 1;

        const balanceBefore = chain.getBalance(MINER);
        chain.addTransaction({ from: MINER, to: BOB, amount: 100, nonce: 0 });

        // En el mempool el saldo no se toca: solo baja el disponible.
        expect(chain.getBalance(MINER)).toBe(balanceBefore);
        expect(chain.getAvailableBalance(MINER)).toBeCloseTo(balanceBefore - 101, 10);
        expect(chain.getMiningPool()).toBe(0);

        const block = mine(chain);
        const rewardTx = block.transactions.find(tx => tx.isReward);

        expect(rewardTx.emission).toBe(12);
        expect(rewardTx.feePool).toBeCloseTo(0.5, 10);
        expect(rewardTx.amount).toBeCloseTo(12.5, 10);
        expect(chain.getMiningPool()).toBe(0);
        expect(chain.getTotalBurned()).toBeCloseTo(0.5, 10);
    });

    test('suministro neto = emitido - quemado', () => {
        const chain = new Blockchain({ retarget: false });
        mine(chain, 5);
        chain.difficulty = 1;

        chain.addTransaction({ from: MINER, to: BOB, amount: 50, nonce: 0 });
        mine(chain);

        expect(chain.getTotalEmitted()).toBe(72);
        expect(chain.getTotalBurned()).toBeCloseTo(0.25, 10);
        expect(chain.getTotalSupply()).toBeCloseTo(71.75, 10);
    });

    test('applyProtocolFee quema la mitad y alimenta el pozo', () => {
        const chain = new Blockchain();
        mine(chain);
        const supplyBefore = chain.getTotalSupply();

        const result = chain.applyProtocolFee(10);

        expect(result).toEqual({ burned: 5, pooled: 5 });
        expect(chain.getTotalBurned()).toBe(5);
        expect(chain.getMiningPool()).toBe(5);
        expect(chain.getTotalSupply()).toBeCloseTo(supplyBefore - 5, 10);
    });

    test('burn reduce el suministro', () => {
        const chain = new Blockchain({ retarget: false });
        mine(chain, 10);

        chain.burn(MINER, 50);

        expect(chain.getBalance(MINER)).toBe(70);
        expect(chain.getTotalBurned()).toBe(50);
        expect(chain.getTotalSupply()).toBe(70);
        expect(() => chain.burn(MINER, 1000)).toThrow('Insufficient balance');
    });

    test('getTokenomics expone el estado de la rueda', () => {
        const chain = new Blockchain();
        mine(chain, 2);
        const info = chain.getTokenomics();

        expect(info.chainId).toBe(8888);
        expect(info.blockTime).toBe(5);
        expect(info.tailReward).toBe(0.5);
        expect(info.totalEmitted).toBe(24);
        expect(info.totalSupply).toBe(24);
        expect(info.nextBlockReward).toBe(12);
        expect(info.blocksPerYear).toBe(6307200);
        expect(info.supplyCap).toBe(42_000_000);
        expect(info.remainingSupply).toBe(42_000_000 - 24);
    });
});

describe('sistema de bloques', () => {
    test('la dificultad sube cuando se mina rápido y se detiene en el tope', () => {
        const chain = new Blockchain();
        for (let i = 0; i < 30; i++) chain.minePendingTransactions(MINER);

        expect(chain.difficulty).toBeGreaterThan(1);
        expect(chain.difficulty).toBeLessThanOrEqual(TOKENOMICS.maxDifficulty);
        expect(chain.difficulty).toBe(TOKENOMICS.maxDifficulty);
    });
});

describe('integridad de la cadena', () => {
    test('detecta manipulación del importe de una transacción minada', () => {
        const chain = new Blockchain({ retarget: false });
        mine(chain, 3);
        chain.difficulty = 1;

        chain.addTransaction({ from: MINER, to: BOB, amount: 10, nonce: 0 });
        mine(chain);
        expect(chain.isValidChain()).toBe(true);

        chain.chain[4].transactions[0].amount = 1e9;
        expect(chain.isValidChain()).toBe(false);
    });

    test('detecta un bloque con hash alterado', () => {
        const chain = new Blockchain({ retarget: false });
        mine(chain, 3);
        expect(chain.isValidChain()).toBe(true);

        chain.chain[2].hash = 'f'.repeat(64);
        expect(chain.isValidChain()).toBe(false);
    });

    test('detecta un reward que no sigue el calendario de emisión', () => {
        const chain = new Blockchain({ retarget: false });
        mine(chain, 2);

        chain.chain[1].transactions.find(tx => tx.isReward).emission = 999999;
        expect(chain.isValidChain()).toBe(false);
    });
});

describe('Consulta de bloques con cadena podada', () => {
    test('getBlockByNumber sigue resolviendo por altura aunque se hayan descartado bloques', () => {
        const chain = new Blockchain();
        const miner = chain.getLatestBlock().miner || '0x' + '11'.repeat(20);

        for (let i = 0; i < 40; i++) chain.minePendingTransactions(miner);

        expect(chain.prune(12)).toBe(true);

        const latest = chain.getLatestBlock().index;
        const oldest = chain.chain[0].index;

        expect(oldest).toBeGreaterThan(0);
        expect(chain.getBlockByNumber(latest)).toBe(chain.chain[chain.chain.length - 1]);
        expect(chain.getBlockByNumber(oldest)).toBe(chain.chain[0]);
        expect(chain.chain[latest]).toBeUndefined();
    });
});

describe('tope de suministro', () => {
    test('el último bloque acuña solo lo que falta para los 42 M', () => {
        const chain = new Blockchain();
        mine(chain, 1);
        chain.chainEmitted = TOKENOMICS.maxSupply - 5;

        expect(chain.getBlockReward()).toBe(5);

        const block = chain.minePendingTransactions(MINER);
        expect(block.transactions.at(-1).emission).toBe(5);
        expect(chain.getTotalEmitted()).toBe(TOKENOMICS.maxSupply);
    });

    test('con el tope alcanzado el bloque paga solo comisiones', () => {
        const chain = new Blockchain();
        mine(chain, 1);
        chain.chainEmitted = TOKENOMICS.maxSupply;

        expect(chain.getBlockReward()).toBe(0);
        expect(chain.getRemainingSupply()).toBe(0);

        const block = chain.minePendingTransactions(MINER);
        expect(block.transactions.at(-1).emission).toBe(0);
        expect(chain.getTotalEmitted()).toBe(TOKENOMICS.maxSupply);
    });

    test('el faucet no puede pasarse del tope', () => {
        const chain = new Blockchain();
        chain.chainEmitted = TOKENOMICS.maxSupply - 3;
        const { address } = generateKeyPair();

        expect(chain.mintFromFaucet(address, 10)).toBe(3);
        expect(chain.getTotalEmitted()).toBe(TOKENOMICS.maxSupply);
        expect(() => chain.mintFromFaucet(address, 10)).toThrow('Supply cap reached');
    });
});
