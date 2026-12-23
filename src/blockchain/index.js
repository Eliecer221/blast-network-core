const crypto = require('crypto');
const keccak = require('keccak');
const addresses = require('./address');
const evmTx = require('./evm-tx');
const { decodeRawTransaction } = evmTx;
const secp256k1 = require('secp256k1');
const { randomBytes } = require('crypto');

const CHAIN_ID = 8888;
const NETWORK_ID = 8888;
const BLOCK_TIME = 5;
const GAS_LIMIT = 30000000;
const DECIMALS = 18;

const MAX_TX_PER_BLOCK = 10000;
// El PoW compara ceros hexadecimales: cada nivel cuesta 16x más (4 → ~65k
// hashes por bloque). El tope se mantiene bajo para que un nodo JS sea usable.
const MAX_DIFFICULTY = 4;
const RETARGET_WINDOW = 5;

// El génesis tiene que ser idéntico en todos los nodos o no hay red: por eso
// lleva timestamp fijo y no `Date.now()`.
const GENESIS_TIMESTAMP = 1735689600000; // 2025-01-01T00:00:00Z

// Holgura de reloj aceptada al validar bloques de otros nodos.
const MAX_FUTURE_MS = 2 * 60 * 1000;
const MAX_PAST_SKEW_MS = 2 * 60 * 1000;

const EPSILON = 1e-9;

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

// Rueda: la emisión se acuña por bloque (nunca sale de un pozo finito) y las
// comisiones se queman a medias; la otra mitad se paga al minero del bloque
// que las incluye. Suministro neto = totalEmitted - totalBurned.
//
// Calendario (bloques de 5 s → 6.307.200 bloques/año):
//   año 1  12 BLAST/bloque → 75,69 M
//   año 2   6             → 37,84 M (113,53 M acumulado)
//   año 3   3             → 18,92 M (132,45 M)
//   año 4   1,5           →  9,46 M (141,91 M)
//   año 5   0,75          →  4,73 M (146,64 M)
//   año 6+  0,5 (cola)    →  3,15 M/año para siempre
const TOKENOMICS = Object.freeze({
    initialReward: 12,
    // Tope duro del suministro: cuando se alcanza, los bloques solo pagan
    // comisiones y el faucet deja de acuñar. Es parte del consenso.
    maxSupply: 42_000_000,
    halvingInterval: 6307200,
    tailReward: 0.5,
    feeRate: 0.01,
    burnShare: 0.5,
    blockTime: BLOCK_TIME,
    maxTxPerBlock: MAX_TX_PER_BLOCK,
    maxDifficulty: MAX_DIFFICULTY,
    retargetWindow: RETARGET_WINDOW
});

function blockRewardAt(blockIndex) {
    const era = Math.floor(blockIndex / TOKENOMICS.halvingInterval);
    const halved = TOKENOMICS.initialReward / Math.pow(2, era);
    return halved > TOKENOMICS.tailReward ? halved : TOKENOMICS.tailReward;
}

function feeOf(amount) {
    return amount * TOKENOMICS.feeRate;
}

function sameAmount(a, b) {
    return Math.abs(Number(a) - Number(b)) < EPSILON;
}

class Block {
    constructor(index, timestamp, transactions, difficulty, miner, previousHash = '') {
        this.index = index;
        this.timestamp = timestamp;
        this.transactions = transactions;
        this.difficulty = difficulty;
        this.miner = miner;
        this.previousHash = previousHash;
        this.hash = '';
        this.nonce = 0;
        this.gasUsed = 0;
        this.gasLimit = GAS_LIMIT;
        this.extraData = '';
        this.receiptsRoot = this.calculateReceiptsRoot();
    }

    calculateReceiptsRoot() {
        const receipts = this.transactions.map(tx => this.calculateTransactionHash(tx));
        return crypto.createHash('sha256').update(JSON.stringify(receipts)).digest('hex');
    }

    calculateTransactionHash(tx) {
        return crypto.createHash('sha256')
            .update(String(tx.from) + String(tx.to) + String(tx.amount) + String(tx.nonce) + String(tx.timestamp) + String(tx.signature || ''))
            .digest('hex');
    }

    // El receiptsRoot se recalcula salvo que se pase uno cacheado: así cualquier
    // cambio posterior en las transacciones invalida el hash del bloque.
    calculateHash(receiptsRoot = this.calculateReceiptsRoot()) {
        const k = keccak('keccak256');
        const data = this.index +
            this.previousHash +
            this.timestamp +
            receiptsRoot +
            this.difficulty +
            this.nonce +
            this.extraData;
        k.update(data);
        return k.digest('hex');
    }

    mineBlock(difficulty) {
        const target = '0'.repeat(difficulty);
        this.receiptsRoot = this.calculateReceiptsRoot();
        while (this.hash.substring(0, difficulty) !== target) {
            this.nonce++;
            this.hash = this.calculateHash(this.receiptsRoot);
        }
    }

    hasValidHash() {
        const hash = this.calculateHash();
        const target = '0'.repeat(this.difficulty);
        return hash.substring(0, this.difficulty) === target && hash === this.hash;
    }

    toJSON() {
        return {
            index: this.index,
            timestamp: this.timestamp,
            transactions: this.transactions.map(tx => ({ ...tx })),
            difficulty: this.difficulty,
            miner: this.miner,
            previousHash: this.previousHash,
            hash: this.hash,
            nonce: this.nonce,
            receiptsRoot: this.receiptsRoot,
            extraData: this.extraData,
            gasUsed: this.gasUsed,
            gasLimit: this.gasLimit
        };
    }

    // Reconstruye el bloque desde el wire y comprueba que el hash declarado
    // corresponde al contenido recibido: si alguien tocó un campo, falla aquí.
    static fromJSON(raw) {
        if (!raw || typeof raw !== 'object') throw new Error('Bloque inválido');
        if (!Array.isArray(raw.transactions)) throw new Error('Bloque sin transacciones');

        const block = new Block(
            raw.index,
            raw.timestamp,
            raw.transactions.map(tx => ({ ...tx })),
            raw.difficulty,
            raw.miner,
            raw.previousHash
        );
        block.nonce = Number(raw.nonce) || 0;
        block.extraData = raw.extraData || '';
        block.receiptsRoot = block.calculateReceiptsRoot();

        if (raw.hash !== block.calculateHash(block.receiptsRoot)) {
            throw new Error('Hash de bloque inconsistente');
        }
        block.hash = raw.hash;
        return block;
    }
}

function txId(tx) {
    if (tx.raw) {
        return crypto.createHash('sha256').update(String(tx.raw)).digest('hex');
    }
    return crypto.createHash('sha256')
        .update([tx.from, tx.to, tx.amount, tx.nonce, tx.signature || ''].join('|'))
        .digest('hex');
}

// Una transacción puede venir firmada por nuestra wallet (sha256 sobre
// from|to|amount|nonce) o por una wallet EVM (MetaMask), que manda los bytes
// RLP. En el segundo caso se recupera el firmante y se comprueba que sea
// realmente `from`, así el bloque sigue siendo verificable por cualquier nodo.
function verifyExternalTransaction(tx) {
    if (!tx || !tx.raw) return false;
    try {
        const decoded = decodeRawTransaction(tx.raw);
        if (decoded.from.toLowerCase() !== String(tx.from).toLowerCase()) return false;
        if (decoded.chainId !== null && decoded.chainId !== CHAIN_ID) return false;
        return true;
    } catch (error) {
        return false;
    }
}

function isTransactionSigned(tx) {
    if (tx.raw) return verifyExternalTransaction(tx);
    if (tx.signature) return verifyTransaction(tx, tx.signature, tx.publicKey);
    return false;
}

function normalizeTransaction(transaction) {
    if (!transaction || typeof transaction !== 'object') {
        throw new Error('Invalid transaction');
    }
    const from = transaction.from;
    const to = transaction.to;
    if (typeof from !== 'string' || typeof to !== 'string' || !from || !to) {
        throw new Error('from and to are required');
    }
    const amount = Number(transaction.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
        throw new Error('Invalid amount');
    }
    const nonce = Number(transaction.nonce);
    if (!Number.isInteger(nonce) || nonce < 0) {
        throw new Error('Invalid nonce');
    }
    return {
        from,
        to,
        amount,
        nonce,
        timestamp: Number(transaction.timestamp) || Date.now(),
        signature: transaction.signature || null,
        publicKey: transaction.publicKey || null,
        raw: transaction.raw || null,
        hash: transaction.hash || null
    };
}

function cumulativeWork(chain) {
    let work = 0n;
    for (const block of chain) {
        work += 16n ** BigInt(Math.max(1, Number(block.difficulty) || 1));
    }
    return work;
}

// ¿Merece reemplazar la nuestra? Más trabajo gana; con el mismo trabajo
// desempata el hash del último bloque, para que dos mineros que acuñaron a la
// vez converjan a la misma rama en lugar de quedarse cada uno en la suya.
function esMejorCadena(recibidos, actual) {
    const nuevo = cumulativeWork(recibidos);
    const viejo = cumulativeWork(actual);
    if (nuevo !== viejo) return nuevo > viejo;

    const tipNuevo = recibidos[recibidos.length - 1].hash;
    const tipViejo = actual[actual.length - 1].hash;
    return tipNuevo !== tipViejo && tipNuevo < tipViejo;
}

// Dificultad exigida al siguiente bloque, derivada de la propia cadena: así
// todos los nodos calculan lo mismo sin confiar en estado local.
function nextDifficulty(chain, retarget = true) {
    const last = chain[chain.length - 1];
    if (!last) return 1;
    if (!retarget) return 1;

    // Se usa la altura del bloque (no su posición) para que la regla siga
    // valiendo en un nodo podado, donde el array no empieza en el génesis.
    const height = last.index + 1;
    if (height < RETARGET_WINDOW + 1) return last.difficulty;
    if (height % RETARGET_WINDOW !== 0) return last.difficulty;
    if (chain.length < RETARGET_WINDOW + 1) return last.difficulty;

    const reference = chain[chain.length - 1 - RETARGET_WINDOW];
    const avgMs = (last.timestamp - reference.timestamp) / RETARGET_WINDOW;
    const targetMs = BLOCK_TIME * 1000;

    if (avgMs < targetMs * 0.5) return Math.min(MAX_DIFFICULTY, last.difficulty + 1);
    if (avgMs > targetMs * 1.5) return Math.max(1, last.difficulty - 1);
    return last.difficulty;
}

// Las direcciones se guardan siempre en minúsculas. MetaMask envía el checksum
// (EIP-55) y sin unificar el mismo saldo aparecía como dos cuentas distintas.
function clave(address) {
    return String(address === undefined || address === null ? '' : address).toLowerCase();
}

// Un mapa de saldos puede traer claves con distinta caja (snapshots viejos):
// se fusionan al cargar para no partir una cuenta en dos.
function mapaNormalizado(entradas) {
    const mapa = new Map();

    for (const [address, value] of entradas || []) {
        const k = clave(address);
        mapa.set(k, (mapa.get(k) || 0) + Number(value || 0));
    }

    return mapa;
}

class Blockchain {
    constructor(options = {}) {
        this.options = {
            requireSignature: options.requireSignature === true,
            maxTxPerBlock: Number(options.maxTxPerBlock) || MAX_TX_PER_BLOCK,
            retarget: options.retarget !== false
        };

        this.chain = [];
        this.pendingTransactions = [];
        this.miners = new Map();
        this.stakers = new Map();

        // Poda: la cadena puede no empezar en el génesis. baseHeight es el
        // índice del primer bloque conservado y baseWork el trabajo anterior.
        this.baseHeight = 0;
        this.baseWork = 0n;

        this.balances = new Map();
        this.nonces = new Map();
        this.chainEmitted = 0;
        this.chainBurned = 0;
        this.difficulty = 1;

        // Comisiones de servicios de la app (dominios, swap...). No forman
        // parte del consenso: se liquidan en local al siguiente bloque.
        this.appBurned = 0;
        this.appPool = 0;
        // Lo que emite el faucet no pasa por ningún bloque: se cuenta aparte
        // para que suministro = emitido - quemado siga cuadrando.
        this.faucetEmitted = 0;
        // Ingresos por cuenta: transferencias recibidas y recompensas de minería.
        // Se llevan aparte del saldo porque el saldo baja al enviar y las
        // ganancias de una cuenta no deben bajar por gastar lo ganado.
        this.income = new Map();
        this.miningIncome = new Map();
        // Cambios de saldo hechos por la app (quemas, comisiones al minero).
        // No están en ningún bloque, así que se guardan aparte y se reaplican
        // cuando el estado se reconstruye desde los bloques.
        this.appDeltas = new Map();

        this.initGenesis();
    }

    get requireSignature() { return this.options.requireSignature; }
    get maxTxPerBlock() { return this.options.maxTxPerBlock; }
    get retarget() { return this.options.retarget; }

    initGenesis() {
        const genesisBlock = new Block(0, GENESIS_TIMESTAMP, [], 1, ZERO_ADDRESS, '0'.repeat(64));
        genesisBlock.hash = genesisBlock.calculateHash();
        genesisBlock.receiptsRoot = genesisBlock.calculateReceiptsRoot();

        // Sin premine: todo el suministro nace de la minería.
        this.chain.push(genesisBlock);
    }

    getLatestBlock() {
        return this.chain[this.chain.length - 1];
    }

    // ---------- mempool ----------

    pendingSpentBy(address) {
        let spent = 0;
        for (const tx of this.pendingTransactions) {
            if (tx.from === address) spent += Number(tx.amount) + Number(tx.fee || 0);
        }
        return spent;
    }

    pendingCountBy(address) {
        return this.pendingTransactions.filter(tx => tx.from === address).length;
    }

    getAvailableBalance(address) {
        return this.getBalance(address) - this.pendingSpentBy(address);
    }

    addTransaction(transaction) {
        const tx = normalizeTransaction(transaction);

        if (tx.raw && !verifyExternalTransaction(tx)) {
            throw new Error('Invalid raw signature');
        }
        if (!tx.raw) {
            if (this.requireSignature && !tx.signature) {
                throw new Error('Signature required');
            }
            if (tx.signature && !verifyTransaction(tx, tx.signature, tx.publicKey)) {
                throw new Error('Invalid signature');
            }
        }

        const expectedNonce = (this.nonces.get(clave(tx.from)) || 0) + this.pendingCountBy(tx.from);
        if (tx.nonce !== expectedNonce) {
            throw new Error(`Invalid nonce: expected ${expectedNonce}`);
        }

        const fee = feeOf(tx.amount);
        if (this.getAvailableBalance(tx.from) < tx.amount + fee) {
            throw new Error(`Insufficient balance (amount + ${TOKENOMICS.feeRate * 100}% fee)`);
        }

        const id = txId(tx);
        if (this.pendingTransactions.some(pending => txId(pending) === id)) {
            throw new Error('Duplicate transaction');
        }

        tx.fee = fee;
        tx.burn = fee * TOKENOMICS.burnShare;
        tx.poolFee = fee - tx.burn;
        this.pendingTransactions.push(tx);

        return this.getLatestBlock().index + 1;
    }

    // ---------- minado ----------

    // Emisión real de un bloque: el calendario con halvings, recortado por lo
    // que quede hasta el tope. Cuando el tope llega, el bloque solo paga
    // comisiones.
    emissionAt(blockIndex) {
        return Math.min(blockRewardAt(blockIndex), this.getRemainingSupply());
    }

    getRemainingSupply() {
        return Math.max(0, TOKENOMICS.maxSupply - this.getTotalEmitted());
    }

    minePendingTransactions(minerAddress) {
        if (!minerAddress) {
            throw new Error('minerAddress is required');
        }

        const index = this.getLatestBlock().index + 1;
        const emission = this.emissionAt(index);
        const included = this.pendingTransactions.slice(0, this.maxTxPerBlock);
        const feePool = included.reduce((sum, tx) => sum + (Number(tx.poolFee) || 0), 0);
        const reward = emission + feePool;

        const rewardTx = {
            from: ZERO_ADDRESS,
            to: minerAddress,
            amount: reward,
            nonce: 0,
            timestamp: Date.now(),
            isReward: true,
            emission,
            feePool
        };

        const block = new Block(
            index,
            Date.now(),
            [...included, rewardTx],
            this.difficulty,
            minerAddress,
            this.getLatestBlock().hash
        );

        block.mineBlock(this.difficulty);
        this.applyBlock(block);

        // Las comisiones de la app se pagan al minero local; no van en el
        // bloque porque otros nodos no pueden verificarlas.
        if (this.appPool > 0) {
            this.creditApp(minerAddress, this.appPool);
            this.appPool = 0;
        }

        return block;
    }

    // ---------- aplicación y validación de bloques ----------

    applyBlock(block) {
        this.chain.push(block);
        this.applyBlockState(block);
        this.dropConfirmedTransactions(block);
        this.difficulty = nextDifficulty(this.chain, this.retarget);
    }

    applyBlockState(block) {
        const rewardTx = block.transactions.find(tx => tx.isReward);

        for (const tx of block.transactions) {
            if (tx.isReward) continue;

            const fee = feeOf(Number(tx.amount));
            const total = Number(tx.amount) + fee;
            this.balances.set(clave(tx.from), (this.balances.get(clave(tx.from)) || 0) - total);
            this.balances.set(clave(tx.to), (this.balances.get(clave(tx.to)) || 0) + Number(tx.amount));
            this.nonces.set(clave(tx.from), (this.nonces.get(clave(tx.from)) || 0) + 1);
            this.income.set(clave(tx.to), (this.income.get(clave(tx.to)) || 0) + Number(tx.amount));
            this.chainBurned += fee * TOKENOMICS.burnShare;
        }

        this.chainEmitted += Number(rewardTx.emission);
        this.balances.set(clave(rewardTx.to), (this.balances.get(clave(rewardTx.to)) || 0) + Number(rewardTx.amount));
        this.miningIncome.set(clave(rewardTx.to), (this.miningIncome.get(clave(rewardTx.to)) || 0) + Number(rewardTx.amount));
    }

    dropConfirmedTransactions(block) {
        const confirmed = new Set(
            block.transactions.filter(tx => !tx.isReward).map(tx => txId(tx))
        );
        this.pendingTransactions = this.pendingTransactions.filter(tx => !confirmed.has(txId(tx)));
    }

    // No muta nada: devuelve { valid, reason }.
    validateBlock(block, previousBlock = this.getLatestBlock()) {
        const fail = (reason) => ({ valid: false, reason });

        if (!block || typeof block !== 'object') return fail('bloque ausente');
        if (!(block instanceof Block)) return fail('bloque mal formado');
        if (block.index !== previousBlock.index + 1) return fail('índice incorrecto');
        if (block.previousHash !== previousBlock.hash) return fail('previousHash incorrecto');
        if (!Number.isFinite(block.timestamp)) return fail('timestamp inválido');
        if (block.timestamp > Date.now() + MAX_FUTURE_MS) return fail('bloque del futuro');
        if (block.timestamp < previousBlock.timestamp - MAX_PAST_SKEW_MS) return fail('timestamp anterior al previo');
        if (block.difficulty !== this.difficulty) return fail(`dificultad ${block.difficulty} != ${this.difficulty}`);
        if (!block.hasValidHash()) return fail('hash o PoW inválido');
        if (block.transactions.length > this.maxTxPerBlock + 1) return fail('bloque demasiado grande');

        const rewards = block.transactions.filter(tx => tx.isReward);
        if (rewards.length !== 1) return fail('debe haber exactamente un reward');
        const rewardTx = rewards[0];
        if (block.transactions[block.transactions.length - 1] !== rewardTx) return fail('el reward debe ir al final');
        if (rewardTx.to !== block.miner) return fail('minero del bloque no coincide con el reward');
        if (!sameAmount(rewardTx.emission, this.emissionAt(block.index))) return fail('emisión fuera del calendario');

        let fees = 0;
        for (const tx of block.transactions) {
            if (tx.isReward) continue;
            if (!Number.isFinite(Number(tx.amount)) || Number(tx.amount) <= 0) return fail('importe inválido');
            fees += feeOf(Number(tx.amount)) * (1 - TOKENOMICS.burnShare);
        }
        if (!sameAmount(rewardTx.amount, rewardTx.emission + fees)) return fail('reward no coincide con emisión + comisiones');

        const seen = new Set();
        const deltas = new Map();
        const nonces = new Map();

        for (const tx of block.transactions) {
            if (tx.isReward) continue;

            const id = txId(tx);
            if (seen.has(id)) return fail('transacción duplicada');
            seen.add(id);

            if (tx.raw) {
                if (!verifyExternalTransaction(tx)) return fail('firma EVM inválida');
            } else {
                if (this.requireSignature && !tx.signature) return fail('transacción sin firma');
                if (tx.signature && !verifyTransaction(tx, tx.signature, tx.publicKey)) return fail('firma inválida');
            }

            const expectedNonce = (this.nonces.get(clave(tx.from)) || 0) + (nonces.get(clave(tx.from)) || 0);
            if (Number(tx.nonce) !== expectedNonce) return fail(`nonce inválido para ${tx.from}`);
            nonces.set(clave(tx.from), (nonces.get(clave(tx.from)) || 0) + 1);

            const fee = feeOf(Number(tx.amount));
            const cost = Number(tx.amount) + fee;
            const available = (this.balances.get(clave(tx.from)) || 0) + (deltas.get(clave(tx.from)) || 0);
            if (available < cost) return fail('saldo insuficiente');
            deltas.set(tx.from, (deltas.get(tx.from) || 0) - cost);
            deltas.set(tx.to, (deltas.get(tx.to) || 0) + Number(tx.amount));
        }

        return { valid: true };
    }

    // Comprueba una cadena de principio a fin: enlace, PoW, firmas y calendario
    // de emisión. No decide si conviene adoptarla, solo si es coherente.
    // Sin la ventana anterior al primer bloque el retarget no es verificable,
    // así que esos primeros bloques se aceptan con su propia dificultad.
    isChainConsistent(blocks) {
        if (!Array.isArray(blocks) || blocks.length < 2) return false;

        let recibidos;
        try {
            recibidos = blocks.map(block => block instanceof Block ? block : Block.fromJSON(block));
        } catch (error) {
            return false;
        }

        const scratch = new Blockchain(this.options);
        scratch.chain = [recibidos[0]];
        scratch.baseHeight = recibidos[0].index;

        for (let i = 1; i < recibidos.length; i++) {
            if (i <= RETARGET_WINDOW) scratch.difficulty = recibidos[i].difficulty;
            const check = scratch.validateBlock(recibidos[i], scratch.getLatestBlock());
            if (!check.valid) return false;
            scratch.applyBlock(recibidos[i]);
        }

        return true;
    }

    // Acepta una cadena recibida solo si tiene más trabajo acumulado y es
    // válida de principio a fin. El estado se recalcula, no se confía en él.
    //
    // Si la cadena de origen está podada empieza en un checkpoint y aquí no hay
    // historia que perder, se adopta tal cual: el tramo anterior al checkpoint
    // no se puede comprobar, así que se acepta el estado que lo acompaña. Sin
    // esto un nodo nuevo no podría entrar nunca en una red podada.
    replaceChain(blocks, snapshot = null) {
        if (!Array.isArray(blocks) || blocks.length < 2) return false;

        const recibidos = blocks.map(block => block instanceof Block ? block : Block.fromJSON(block));
        const desdeGenesis = recibidos[0].index === 0;
        const sinHistoria = this.chain.length <= 1;
        const mismaBase = recibidos[0].hash === this.chain[0].hash;

        if (desdeGenesis) {
            if (this.baseHeight > 0) return false;
            if (!mismaBase) return false;
        } else {
            // Cadena podada: se adopta si no hay historia propia (checkpoint
            // inicial) o si comparte nuestra base (reorganización).
            if (!sinHistoria && !mismaBase) return false;
            if (!snapshot || !snapshot.state) return false;
        }

        if (!esMejorCadena(recibidos, this.chain)) return false;
        if (!this.isChainConsistent(recibidos)) return false;

        if (!desdeGenesis) {
            const cargado = this.restore({
                baseHeight: recibidos[0].index,
                baseWork: snapshot.baseWork,
                state: snapshot.state,
                blocks: recibidos.map(block => block.toJSON())
            });
            if (!cargado) return false;
            this.dropConfirmedFromMempool();
            return true;
        }

        this.chain = recibidos;
        this.recomputeState();
        this.dropConfirmedFromMempool();
        return true;
    }

    recomputeState() {
        // Poda: la cadena puede no empezar en el génesis. baseHeight es el
        // índice del primer bloque conservado y baseWork el trabajo anterior.
        this.baseHeight = 0;
        this.baseWork = 0n;

        this.balances = new Map();
        this.nonces = new Map();
        this.income = new Map();
        this.miningIncome = new Map();
        this.chainEmitted = 0;
        this.chainBurned = 0;
        this.difficulty = 1;

        for (let i = 1; i < this.chain.length; i++) {
            this.applyBlockState(this.chain[i]);
            this.difficulty = nextDifficulty(this.chain.slice(0, i + 1), this.retarget);
        }

        this.applyAppDeltas();
    }

    // Emisión del faucet: sale del suministro, no de una wallet del proyecto.
    mintFromFaucet(address, amount) {
        const pedido = Number(amount);
        if (!Number.isFinite(pedido) || pedido <= 0) {
            throw new Error('Invalid amount');
        }

        // El faucet acuña del suministro, así que también choca con el tope.
        const value = Math.min(pedido, this.getRemainingSupply());
        if (value <= 0) throw new Error('Supply cap reached');

        this.creditApp(address, value);
        this.faucetEmitted += value;

        return this.getBalance(address);
    }

    // Mueve saldo sin pasar por un bloque y lo anota para poder reaplicarlo.
    creditApp(address, delta) {
        const value = Number(delta) || 0;
        if (!value) return;
        this.balances.set(clave(address), (this.balances.get(clave(address)) || 0) + value);
        this.appDeltas.set(clave(address), (this.appDeltas.get(clave(address)) || 0) + value);
    }

    applyAppDeltas() {
        for (const [address, delta] of this.appDeltas) {
            if (delta) this.balances.set(clave(address), (this.balances.get(clave(address)) || 0) + delta);
        }
    }

    dropConfirmedFromMempool() {
        const onChain = new Set();
        for (const block of this.chain) {
            for (const tx of block.transactions) {
                if (!tx.isReward) onChain.add(txId(tx));
            }
        }
        this.pendingTransactions = this.pendingTransactions.filter(tx => !onChain.has(txId(tx)));
    }

    // ---------- consultas ----------

    getChainWork() {
        return this.baseWork + cumulativeWork(this.chain);
    }

    getHeight() {
        return this.getLatestBlock().index;
    }

    getBlockReward() {
        return this.emissionAt(this.getLatestBlock().index + 1);
    }

    getBlockRewardAt(blockIndex) {
        return blockRewardAt(blockIndex);
    }

    getMiningPool() {
        return this.appPool;
    }

    getTotalEmitted() {
        return this.chainEmitted + this.faucetEmitted;
    }

    getTotalBurned() {
        return this.chainBurned + this.appBurned;
    }

    getTotalSupply() {
        return this.getTotalEmitted() - this.getTotalBurned();
    }

    getTokenomics() {
        return {
            ...TOKENOMICS,
            chainId: CHAIN_ID,
            blockTime: BLOCK_TIME,
            decimals: DECIMALS,
            totalEmitted: this.getTotalEmitted(),
            totalBurned: this.getTotalBurned(),
            totalSupply: this.getTotalSupply(),
            miningPool: this.getMiningPool(),
            nextBlockReward: this.getBlockReward(),
            remainingSupply: this.getRemainingSupply(),
            blocksPerYear: Math.round((365 * 24 * 3600) / BLOCK_TIME),
            supplyCap: TOKENOMICS.maxSupply
        };
    }

    // Toda comisión de protocolo entra aquí: mitad se quema, mitad se paga al
    // minero del siguiente bloque.
    applyProtocolFee(amount) {
        const fee = Number(amount) || 0;
        if (fee <= 0) {
            return { burned: 0, pooled: 0 };
        }
        const burned = fee * TOKENOMICS.burnShare;
        const pooled = fee - burned;
        this.appBurned += burned;
        this.appPool += pooled;
        return { burned, pooled };
    }

    burn(address, amount) {
        const value = Number(amount);
        if (!Number.isFinite(value) || value <= 0) {
            throw new Error('Invalid amount');
        }
        const balance = this.getBalance(address);
        if (balance < value) {
            throw new Error('Insufficient balance');
        }
        this.creditApp(address, -value);
        this.appBurned += value;
        return this.getTotalBurned();
    }

    getBalance(address) {
        return this.balances.get(clave(address)) || 0;
    }

    // Lo que ha entrado en una cuenta: transferencias recibidas y recompensas
    // de minería. No baja al gastar; es el historial de lo ganado.
    getEarnings(address) {
        const k = clave(address);

        return {
            received: this.income.get(k) || 0,
            mined: this.miningIncome.get(k) || 0
        };
    }

    // Movimientos de una cuenta, del más reciente al más antiguo. Recorre la
    // cadena que el nodo conserva (KEEP_BLOCKS), no todo el histórico.
    getActivity(address, limit = 20) {
        const k = clave(address);
        const movimientos = [];

        for (let i = this.chain.length - 1; i >= 1 && movimientos.length < limit; i--) {
            const block = this.chain[i];

            for (let j = (block.transactions || []).length - 1; j >= 0 && movimientos.length < limit; j--) {
                const tx = block.transactions[j];
                const desde = clave(tx.from);
                const hacia = clave(tx.to);

                if (tx.isReward && hacia !== k) continue;
                if (!tx.isReward && desde !== k && hacia !== k) continue;

                // Mismo criterio que el explorador para que el enlace resuelva.
                const hash = tx.hash
                    ? String(tx.hash).replace(/^0x/, '')
                    : crypto.createHash('sha256').update(JSON.stringify(tx)).digest('hex');

                movimientos.push({
                    hash,
                    type: tx.isReward ? 'mineria' : (hacia === k ? 'recibido' : 'enviado'),
                    direction: hacia === k ? 'in' : 'out',
                    from: tx.from,
                    to: tx.to,
                    amount: Number(tx.amount) || 0,
                    height: block.index,
                    timestamp: block.timestamp
                });
            }
        }

        return movimientos;
    }

    // Nonce que debe usar el cliente en su próxima transacción.
    getTransactionCount(address) {
        return (this.nonces.get(clave(address)) || 0) + this.pendingCountBy(address);
    }

    getBlockByNumber(index) {
        return this.chain[index - this.baseHeight];
    }

    getBlockByHash(hash) {
        return this.chain.find(block => block.hash === hash);
    }

    // Conserva los últimos `keep` bloques y acumula el trabajo descartado.
    prune(keep) {
        if (!Number.isInteger(keep) || keep < RETARGET_WINDOW + 1) return false;
        if (this.chain.length <= keep + 1) return false;

        const drop = this.chain.length - keep;
        this.baseWork += cumulativeWork(this.chain.slice(0, drop));
        this.chain = this.chain.slice(drop);
        this.baseHeight = this.chain[0].index;
        return true;
    }

    snapshot() {
        return {
            baseHeight: this.baseHeight,
            baseWork: this.baseWork.toString(),
            state: {
                balances: [...this.balances.entries()],
                nonces: [...this.nonces.entries()],
                emitted: this.chainEmitted,
                burned: this.chainBurned,
                difficulty: this.difficulty,
                appBurned: this.appBurned,
                faucetEmitted: this.faucetEmitted,
                income: Array.from(this.income.entries()),
                miningIncome: Array.from(this.miningIncome.entries()),
                appPool: this.appPool,
                appDeltas: [...this.appDeltas.entries()]
            },
            blocks: this.chain.map(block => block.toJSON())
        };
    }

    // Carga un snapshot propio. Solo se confía en el estado si el fichero no
    // empieza en el génesis; con la cadena completa se recalcula desde cero.
    restore(snapshot) {
        if (!snapshot || !Array.isArray(snapshot.blocks) || snapshot.blocks.length === 0) return false;

        let blocks;
        try {
            blocks = snapshot.blocks.map(block => Block.fromJSON(block));
        } catch (error) {
            return false;
        }

        this.chain = blocks;
        this.baseHeight = Number(snapshot.baseHeight) || blocks[0].index;
        this.baseWork = BigInt(snapshot.baseWork || 0);
        this.appDeltas = mapaNormalizado(snapshot.state && snapshot.state.appDeltas);
        this.appBurned = (snapshot.state && snapshot.state.appBurned) || 0;
        this.faucetEmitted = (snapshot.state && snapshot.state.faucetEmitted) || 0;
        this.income = mapaNormalizado(snapshot.state && snapshot.state.income);
        this.miningIncome = mapaNormalizado(snapshot.state && snapshot.state.miningIncome);
        this.appPool = (snapshot.state && snapshot.state.appPool) || 0;

        if (this.baseHeight === 0) {
            this.recomputeState();
        } else if (snapshot.state) {
            this.balances = mapaNormalizado(snapshot.state.balances);
            this.nonces = mapaNormalizado(snapshot.state.nonces);
            this.chainEmitted = snapshot.state.emitted || 0;
            this.chainBurned = snapshot.state.burned || 0;
            this.difficulty = snapshot.state.difficulty || blocks[blocks.length - 1].difficulty;
            this.appBurned = snapshot.state.appBurned || 0;
            this.appPool = snapshot.state.appPool || 0;
        }

        this.dropConfirmedFromMempool();
        return true;
    }

    isValidChain() {
        const scratch = new Blockchain(this.options);
        if (this.baseHeight > 0) {
            // Sin los bloques anteriores no se puede revalidar la derivación de
            // dificultad del primero retenido; se confía en él (fichero local) y
            // se valida todo lo demás.
            scratch.chain = [this.chain[0]];
            scratch.baseHeight = this.chain[0].index;
            scratch.difficulty = this.chain[1] ? this.chain[1].difficulty : this.chain[0].difficulty;
        }
        for (let i = 1; i < this.chain.length; i++) {
            const check = scratch.validateBlock(this.chain[i], scratch.getLatestBlock());
            if (!check.valid) return false;
            scratch.applyBlock(this.chain[i]);
        }
        return true;
    }
}

function addressFromPrivateKey(privateKeyHex) {
    return addresses.addressFromPrivateKey(privateKeyHex);
}

function generateKeyPair() {
    return addresses.generateKeyPair();
}

function transactionDigest(transaction) {
    const data = String(transaction.from) + String(transaction.to) + String(transaction.amount) + String(transaction.nonce);
    return crypto.createHash('sha256').update(data).digest();
}

function signTransaction(transaction, privateKey) {
    const { signature } = secp256k1.ecdsaSign(transactionDigest(transaction), Buffer.from(privateKey, 'hex'));
    return Buffer.from(signature).toString('hex');
}

function verifyTransaction(transaction, signature, publicKey) {
    if (!signature || !publicKey) return false;
    try {
        const sig = Buffer.from(signature, 'hex');
        if (sig.length !== 64) return false;

        // generateKeyPair entrega la clave sin el prefijo 0x04.
        let pub = String(publicKey).replace(/^0x/, '');
        if (pub.length === 128) pub = '04' + pub;

        return secp256k1.ecdsaVerify(sig, transactionDigest(transaction), Buffer.from(pub, 'hex'));
    } catch (error) {
        return false;
    }
}

module.exports = {
    Blockchain,
    Block,
    CHAIN_ID,
    NETWORK_ID,
    BLOCK_TIME,
    GAS_LIMIT,
    DECIMALS,
    TOKENOMICS,
    ZERO_ADDRESS,
    GENESIS_TIMESTAMP,
    MAX_TX_PER_BLOCK,
    MAX_DIFFICULTY,
    RETARGET_WINDOW,
    blockRewardAt,
    cumulativeWork,
    nextDifficulty,
    txId,
    normalizeTransaction,
    addressFromPrivateKey,
    addressFromPublicKey: addresses.addressFromPublicKey,
    toChecksumAddress: addresses.toChecksumAddress,
    isValidAddress: addresses.isValidAddress,
    generateKeyPair,
    signTransaction,
    verifyTransaction,
    verifyExternalTransaction,
    isTransactionSigned,
    decodeRawTransaction: evmTx.decodeRawTransaction,
    signLegacyTransaction: evmTx.signLegacyTransaction,
    rlpEncode: evmTx.rlpEncode,
    rlpDecode: evmTx.rlpDecode,
    keccak256: evmTx.keccak256
};
