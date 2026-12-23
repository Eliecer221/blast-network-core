const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');

const { describeStorage } = require('./storage');
const { Blockchain, Block, BLOCK_TIME, decodeRawTransaction, isValidAddress, generateKeyPair } = require('../blockchain');
const { readDomains, writeDomains } = require('./domainsState');
const { DomainRegistry } = require('../domains/registry');
const { reserveSystemDomains } = require('../domains/reserved');
const { iniciarPublicador } = require('./snapshotPublisher');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { createAppApi } = require('../app/api');
const { createExplorer } = require('../app/explorer');
const { createMining } = require('./mining');
const { P2PNode } = require('../p2p/node');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

const PORT = process.env.PORT || 8545;
const CHAIN_ID = 8888;
const PUBLIC_URL = process.env.PUBLIC_URL || '';

const CHAIN_FILE = process.env.CHAIN_FILE || null;
// En planes sin disco el contenedor arranca vacío: el snapshot publicado por el
// workflow de GitHub permite recuperar la cadena en cada reinicio.
const SNAPSHOT_URL = process.env.SNAPSHOT_URL || null;
const DOMAINS_FILE = process.env.DOMAINS_FILE || path.join(__dirname, '../../data/domains.json');
const AUTO_MINE = process.env.AUTO_MINE === '1';
const MINER_ADDRESS = process.env.MINER_ADDRESS || process.env.MOTHER_WALLET || null;
const KEEP_BLOCKS = Number(process.env.KEEP_BLOCKS) || 0;

// El RPC exige firma: una transacción sin firmar no puede mover fondos de
// una dirección ajena aunque el cliente ponga el `from` que quiera.
const blockchain = new Blockchain({ requireSignature: true });

// Modo autónomo: un solo proceso sirve RPC, mina y persiste. Es lo que se
// despliega en un contenedor. La app puede pausarlo y reanudarlo, pero el
// reward sigue yendo siempre a la misma dirección.
const minerAddress = MINER_ADDRESS || generateKeyPair().address;
if (!MINER_ADDRESS) {
    console.warn(`sin MINER_ADDRESS: el reward de este arranque va a ${minerAddress} y se pierde al reiniciar`);
}

// La cadena es la misma para RPC y P2P: lo que llega de un peer se valida y se
// guarda aquí, y lo que se mina aquí se anuncia a los peers. La entrada va por
// WebSocket (/p2p) porque el hosting solo publica el 443.
const p2p = process.env.P2P_DISABLED === '1' ? null : new P2PNode({
    chain: blockchain,
    log: (mensaje) => console.log(`[p2p] ${mensaje}`)
});

if (p2p) {
    p2p.on('block', () => saveChain());
    p2p.on('chain:synced', () => saveChain());

    const semillas = String(process.env.P2P_SEEDS || '')
        .split(',')
        .map(semilla => semilla.trim())
        .filter(Boolean);

    if (semillas.length) {
        console.log(`[p2p] semillas: ${semillas.join(', ')}`);
        p2p.seed(semillas, Number(process.env.P2P_SEED_INTERVAL_MS) || 30000);
    }
}

// Con más de un minero en la red conviene bajar el ritmo de cada uno: el
// reward es por bloque y dos nodos a 5 s duplicarían la emisión.
const MINING_INTERVAL = Math.max(1, Number(process.env.MINING_INTERVAL) || BLOCK_TIME);

const mining = createMining({
    blockchain,
    miner: minerAddress,
    blockTime: MINING_INTERVAL,
    onBlock: (block) => {
        saveChain();
        if (p2p) p2p.announceBlock(block);
    },
    puedeMinar: () => !p2p || !p2p.hayCadenaMejor(),
    activo: AUTO_MINE
});

if (AUTO_MINE) {
    console.log(`Auto-minado activo: reward a ${minerAddress} cada ${MINING_INTERVAL} s`);
}

// Índice hash → bloque, para recibos y consultas por hash de transacción.
let txIndexCache = { length: -1, map: new Map() };
function txIndex() {
    if (txIndexCache.length === blockchain.chain.length) return txIndexCache.map;

    const map = new Map();
    blockchain.chain.forEach((block, blockNumber) => {
        block.transactions.forEach((tx, index) => {
            for (const key of [tx.hash, txId(tx)]) {
                if (key) map.set(String(key).toLowerCase().replace(/^0x/, ''), { block, blockNumber, index, tx });
            }
        });
    });
    txIndexCache = { length: blockchain.chain.length, map };
    return map;
}

function txId(tx) {
    if (tx.hash) return String(tx.hash).replace(/^0x/, '');
    return crypto.createHash('sha256').update(JSON.stringify(tx)).digest('hex');
}

function blockIndex(param) {
    const tag = String(param === undefined || param === null ? 'latest' : param).toLowerCase();
    if (tag === 'latest' || tag === 'pending' || tag === 'safe' || tag === 'finalized') {
        return blockchain.getLatestBlock().index;
    }
    if (tag === 'earliest') return 0;

    const index = tag.startsWith('0x') ? parseInt(tag, 16) : parseInt(tag, 10);
    return Number.isNaN(index) ? null : index;
}

function formatTransaction(tx, block, index) {
    return {
        hash: '0x' + txId(tx),
        nonce: '0x' + Number(tx.nonce || 0).toString(16),
        blockHash: '0x' + block.hash,
        blockNumber: '0x' + block.index.toString(16),
        transactionIndex: '0x' + index.toString(16),
        from: tx.from,
        to: tx.to || null,
        value: toWeiHex(tx.amount || 0),
        gas: '0x5208',
        gasPrice: '0x1',
        input: tx.data && tx.data !== '0x' ? tx.data : '0x',
        type: '0x0',
        chainId: '0x' + CHAIN_ID.toString(16),
        v: '0x1',
        r: '0x' + '0'.repeat(64),
        s: '0x' + '0'.repeat(64)
    };
}

function formatBlock(block, fullTransactions) {
    const transactions = block.transactions || [];

    return {
        number: '0x' + block.index.toString(16),
        hash: '0x' + block.hash,
        parentHash: '0x' + block.previousHash,
        nonce: '0x' + block.nonce.toString(16),
        sha3Uncles: '0x' + '0'.repeat(64),
        logsBloom: '0x' + '0'.repeat(512),
        transactionsRoot: '0x' + block.receiptsRoot,
        stateRoot: '0x' + '0'.repeat(64),
        receiptsRoot: '0x' + block.receiptsRoot,
        miner: block.miner,
        difficulty: '0x' + block.difficulty.toString(16),
        totalDifficulty: '0x' + block.difficulty.toString(16),
        extraData: '0x' + Buffer.from(block.extraData || '').toString('hex'),
        size: '0x' + Buffer.byteLength(JSON.stringify(block)).toString(16),
        gasLimit: '0x' + block.gasLimit.toString(16),
        gasUsed: '0x' + block.gasUsed.toString(16),
        baseFeePerGas: '0x0',
        timestamp: '0x' + Math.floor(block.timestamp / 1000).toString(16),
        transactions: fullTransactions
            ? transactions.map((tx, index) => formatTransaction(tx, block, index))
            : transactions.map(tx => '0x' + txId(tx)),
        uncles: []
    };
}

let restoredBlocks = 0;
let lastSaveAt = null;
// Vive en el módulo para que /health pueda informar del respaldo aunque el
// publicador se cree dentro de start().
let publicadorSnapshot = null;

function saveChain() {
    if (!CHAIN_FILE) return;
    try {
        if (KEEP_BLOCKS) blockchain.prune(KEEP_BLOCKS);
        const directory = path.dirname(CHAIN_FILE);
        if (!fs.existsSync(directory)) {
            fs.mkdirSync(directory, { recursive: true });
        }
        const payload = JSON.stringify(blockchain.snapshot());
        fs.writeFileSync(`${CHAIN_FILE}.tmp`, payload);
        fs.renameSync(`${CHAIN_FILE}.tmp`, CHAIN_FILE);
        lastSaveAt = new Date().toISOString();
    } catch (error) {
        console.error(`no se pudo guardar ${CHAIN_FILE}: ${error.message}`);
    }
}

function loadChain() {
    if (!CHAIN_FILE || !fs.existsSync(CHAIN_FILE)) return;
    try {
        const snapshot = JSON.parse(fs.readFileSync(CHAIN_FILE, 'utf8'));
        const adopted = blockchain.restore(snapshot);
        if (adopted) {
            restoredBlocks = blockchain.getHeight();
            lastSaveAt = new Date(fs.statSync(CHAIN_FILE).mtimeMs).toISOString();
        }
        console.log(adopted
            ? `cadena cargada desde ${CHAIN_FILE}: altura ${blockchain.getHeight()}`
            : `${CHAIN_FILE} no es válido; se ignora`);
    } catch (error) {
        console.error(`no se pudo cargar ${CHAIN_FILE}: ${error.message}`);
    }
}

function loadRemoteChain() {
    if (!SNAPSHOT_URL) return Promise.resolve(false);

    return fetch(SNAPSHOT_URL, { signal: AbortSignal.timeout(15000) })
        .then((response) => (response.ok ? response.json() : null))
        .then((snapshot) => {
            if (!snapshot) return false;

            const adopted = blockchain.restore(snapshot);
            if (adopted) {
                restoredBlocks = blockchain.getHeight();
                lastSaveAt = new Date().toISOString();
                console.log(`cadena restaurada desde ${SNAPSHOT_URL}: altura ${blockchain.getHeight()}`);
            }

            if (readDomains(DOMAINS_FILE).length === 0 && writeDomains(DOMAINS_FILE, snapshot.domains)) {
                console.log(`dominios restaurados desde ${SNAPSHOT_URL}: ${snapshot.domains.length}`);
            }

            return adopted;
        })
        .catch((error) => {
            console.error(`no se pudo restaurar desde ${SNAPSHOT_URL}: ${error.message}`);
            return false;
        });
}

async function bootstrapChain() {
    if (restoredBlocks > 0) return;
    await loadRemoteChain();
}

loadChain();

// Los saldos internos están en BLAST; el RPC habla wei como Ethereum.
// Se redondea a 6 decimales para no perder precisión con floats.
function toWeiHex(amount) {
    const micro = BigInt(Math.round((Number(amount) || 0) * 1e6));
    return '0x' + (micro * 10n ** 12n).toString(16);
}

function fromWeiToBlast(value) {
    if (value === undefined || value === null || value === '') return 0;
    if (typeof value === 'number') return value / 1e18;
    const text = String(value).trim();
    if (text.startsWith('0x') || text.startsWith('0X')) {
        return Number(BigInt(text)) / 1e18;
    }
    return Number(text) / 1e18;
}

// Render termina el TLS en su proxy: sin esto req.protocol siempre seria http.
app.set('trust proxy', 1);

app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false }));
app.use(cors());
app.use(express.json());

// La app consulta saldo, ganancias y actividad cada 5 s: 600/min por IP deja
// sitio a varias pestañas abiertas. Las páginas y los ficheros estáticos no se
// limitan, o una visita normal acabaría viendo el JSON de error en vez de la web.
const limiteComun = {
    windowMs: 1 * 60 * 1000,
    max: 600,
    standardHeaders: true,
    legacyHeaders: false,
    message: { jsonrpc: '2.0', error: { code: -32000, message: 'Too many requests' }, id: null }
};
const limiterApi = rateLimit(limiteComun);
const limiterRpc = rateLimit(limiteComun);

app.use((req, res, next) => {
    console.log(`[${new Date().toISOString()}] ${req.method} ${req.path}`);
    next();
});

// La app pide `/app.js` sin versión: se le añade la fecha del fichero para que
// una pestaña abierta desde hace días no siga ejecutando el JS viejo tras un
// despliegue. El HTML se lee una vez por versión del script.
const RUTA_PUBLICA = path.join(__dirname, '../app/public');
let paginaCache = { firma: null, html: null };

function paginaConVersion() {
    const firma = fs.statSync(path.join(RUTA_PUBLICA, 'app.js')).mtimeMs;
    if (paginaCache.firma === firma) return paginaCache.html;

    const html = fs.readFileSync(path.join(RUTA_PUBLICA, 'index.html'), 'utf8')
        .replace('src="/app.js"', `src="/app.js?v=${Math.round(firma)}"`);

    paginaCache = { firma, html };
    return html;
}

app.get('/', (req, res) => {
    // La web por defecto: navegadores y rastreadores (Accept: */*) reciben el
    // HTML con sus og:. Solo quien pide JSON de forma explícita recibe la ficha.
    const acepta = req.get('accept') || '';
    const quiereJson = acepta.includes('application/json') && !acepta.includes('text/html');

    if (!quiereJson) {
        return res.type('html').send(paginaConVersion());
    }

    res.json({
        name: 'BLAST Network',
        version: '1.0.0',
        chainId: CHAIN_ID,
        description: 'BLAST Network RPC Server'
    });
});

// Modo retiro: página aparte, con su propio HTML, para sacar BLAST sin tocar
// la app. Se sirve antes del estático para que la URL sea limpia.
app.get('/retirar', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.sendFile(path.join(RUTA_PUBLICA, 'retirar.html'));
});

// Enlace de pago compartible: /pagar?to=0x…|dominio.blast&amount=10
// Cambia (o añade) la red antes de firmar, para no pagar en la cadena equivocada.
app.get('/pagar', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.sendFile(path.join(RUTA_PUBLICA, 'pagar.html'));
});

// Formato Prometheus: lo que necesita cualquier panel o alerta.
// App unificada: se sirve desde el mismo nodo, así MetaMask y la interfaz
// comparten origen y no hace falta configurar CORS ni un segundo servicio.
app.use('/api', limiterApi, createAppApi({
    blockchain,
    mining,
    peers: () => (p2p ? p2p.peers.size : 0)
}));
app.use('/explorer', createExplorer(blockchain, {
    chainId: CHAIN_ID,
    publicUrl: PUBLIC_URL,
    domains: () => new DomainRegistry(DOMAINS_FILE)
}));
app.use(express.static(path.join(__dirname, '../app/public'), { index: false }));

app.get('/metrics', (req, res) => {
    const info = blockchain.getTokenomics();
    const memory = process.memoryUsage();

    const lines = [
        '# HELP blast_block_height Altura del último bloque',
        '# TYPE blast_block_height gauge',
        `blast_block_height ${blockchain.getHeight()}`,
        '# HELP blast_supply_total Suministro en circulación',
        '# TYPE blast_supply_total gauge',
        `blast_supply_total ${blockchain.getTotalSupply()}`,
        '# HELP blast_emitted_total BLAST acuñados por minería',
        '# TYPE blast_emitted_total counter',
        `blast_emitted_total ${blockchain.getTotalEmitted()}`,
        '# HELP blast_burned_total BLAST quemados',
        '# TYPE blast_burned_total counter',
        `blast_burned_total ${blockchain.getTotalBurned()}`,
        '# HELP blast_difficulty Dificultad exigida al siguiente bloque',
        '# TYPE blast_difficulty gauge',
        `blast_difficulty ${blockchain.difficulty}`,
        '# HELP blast_mining_activo 1 si el minero del nodo está encendido',
        '# TYPE blast_mining_activo gauge',
        `blast_mining_activo ${mining.estado().activo ? 1 : 0}`,
        '# HELP blast_pending_transactions Transacciones en mempool',
        '# TYPE blast_pending_transactions gauge',
        `blast_pending_transactions ${blockchain.pendingTransactions.length}`,
        '# HELP blast_reward_actual Emisión del siguiente bloque',
        '# TYPE blast_reward_actual gauge',
        `blast_reward_actual ${info.currentReward}`,
        '# HELP blast_uptime_seconds Segundos desde el arranque',
        '# TYPE blast_uptime_seconds counter',
        `blast_uptime_seconds ${Math.floor(process.uptime())}`,
        '# HELP blast_memory_bytes Memoria residente del proceso',
        '# TYPE blast_memory_bytes gauge',
        `blast_memory_bytes ${memory.rss}`
    ];

    res.set('Content-Type', 'text/plain; version=0.0.4');
    res.send(lines.join('\n') + '\n');
});

// Cadena + dominios: lo mismo que se sirve por HTTP y lo que se publica en la
// rama chain-state para poder restaurar tras un reinicio.
function buildSnapshot() {
    const snapshot = blockchain.snapshot();
    snapshot.domains = readDomains(DOMAINS_FILE);
    return snapshot;
}

app.get('/internal/snapshot', (req, res) => {
    res.type('application/json').send(JSON.stringify(buildSnapshot()));
});

// Cómo entrar a este nodo. Sirve para armar la semilla de otro nodo sin
// adivinar la URL ni el identificador.
app.get('/api/p2p', (req, res) => {
    const base = (PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');

    res.json({
        activo: Boolean(p2p),
        nodeId: p2p ? p2p.identity.nodeId : null,
        ws: p2p ? `${base.replace(/^http/, 'ws')}/p2p` : null,
        peers: p2p ? p2p.peers.size : 0,
        height: blockchain.getHeight(),
        protocolo: 1,
        semillas: String(process.env.P2P_SEEDS || '')
    });
});

app.get('/health', (req, res) => {
    res.json({
        status: 'ok',
        blockNumber: blockchain.getHeight(),
        supply: blockchain.getTotalSupply(),
        peers: p2p ? p2p.peers.size : 0,
        mempool: blockchain.pendingTransactions.length,
        uptime: Math.floor(process.uptime()),
        storage: describeStorage(CHAIN_FILE, { restoredBlocks, lastSaveAt, domains: readDomains(DOMAINS_FILE).length }),
        snapshot: publicadorSnapshot ? publicadorSnapshot.estado() : { activa: false }
    });
});

const rpcMethods = {
    web3_clientVersion: () => 'BLAST/1.0.0',

    web3_sha3: (params) => {
        const k = require('keccak')('keccak256');
        k.update(Buffer.from(params[0].slice(2), 'hex'));
        return '0x' + k.digest('hex');
    },

    net_version: () => CHAIN_ID.toString(),
    net_chainId: () => '0x' + CHAIN_ID.toString(16),
    net_peerCount: () => '0x0',
    net_listening: () => true,

    eth_blockNumber: () => '0x' + blockchain.getLatestBlock().index.toString(16),

    eth_getBlockByNumber: (params) => {
        const index = blockIndex(params[0]);
        const block = index === null ? null : blockchain.getBlockByNumber(index);
        if (!block) return null;

        return formatBlock(block, Boolean(params[1]));
    },

    eth_getBlockByHash: (params) => {
        const block = blockchain.getBlockByHash(String(params[0] || '').slice(2));
        if (!block) return null;

        return formatBlock(block, Boolean(params[1]));
    },

    eth_getTransactionByHash: (params) => {
        const hash = String(params[0] || '').toLowerCase().replace(/^0x/, '');
        const found = txIndex().get(hash);
        if (!found) return null;

        return formatTransaction(found.tx, found.block, found.index);
    },

    eth_getTransactionCount: (params) => {
        const address = params[0];
        const count = blockchain.getTransactionCount(address);
        return '0x' + count.toString(16);
    },

    eth_getBalance: (params) => {
        const address = params[0];
        return toWeiHex(blockchain.getBalance(address));
    },

    eth_call: (params) => {
        return '0x';
    },

    eth_sendTransaction: (params) => {
        const tx = params[0];

        try {
            if (!tx.signature) {
                throw {
                    code: -32000,
                    message: 'eth_sendTransaction requiere firma. Usa eth_sendRawTransaction '
                        + '(MetaMask) o incluye signature y publicKey.'
                };
            }

            const txData = {
                from: tx.from,
                to: tx.to,
                amount: fromWeiToBlast(tx.value),
                nonce: tx.nonce === undefined
                    ? blockchain.getTransactionCount(tx.from)
                    : (typeof tx.nonce === 'number' ? tx.nonce : parseInt(tx.nonce, 16)),
                timestamp: Date.now(),
                data: tx.data || '0x',
                signature: tx.signature,
                publicKey: tx.publicKey
            };

            txData.hash = '0x' + crypto.createHash('sha256')
                .update(JSON.stringify(txData))
                .digest('hex');
            blockchain.addTransaction(txData);
            if (p2p) p2p.announceTransaction(txData);

            return txData.hash;
        } catch (error) {
            throw { code: -32000, message: error.message };
        }
    },

    eth_getWork: () => {
        const latestBlock = blockchain.getLatestBlock();
        const header = latestBlock.hash + latestBlock.previousHash;
        const target = '0x' + 'ff'.repeat(32);

        return [header, '0x' + '00'.repeat(32), target];
    },

    // El minero debe enviar su dirección como cuarto parámetro: el reward se
    // acuña a su favor (antes se acreditaba siempre a la wallet madre).
    eth_submitWork: (params) => {
        const [nonce, hash, header, miner] = params;

        if (!miner) {
            throw { code: -32602, message: 'eth_submitWork requiere la dirección del minero como cuarto parámetro' };
        }

        console.log(`\n[MINERO] Nuevo bloque propuesto por ${miner}`);
        console.log(`Nonce: ${nonce}`);

        const block = blockchain.minePendingTransactions(miner);
        saveChain();
        const rewardTx = block.transactions.find(tx => tx.isReward);
        console.log(`[BLOQUE] #${block.index} acuñado: ${rewardTx.amount} BLAST (emisión ${rewardTx.emission} + comisiones ${rewardTx.feePool})`);

        return true;
    },

    // MetaMask firma en local y manda los bytes RLP. Aquí se recupera el
    // firmante y se encola la transacción como cualquier otra.
    eth_sendRawTransaction: (params) => {
        const raw = params[0];
        if (typeof raw !== 'string' || !raw.startsWith('0x')) {
            throw { code: -32602, message: 'raw transaction inválida' };
        }

        const decoded = decodeRawTransaction(raw);
        if (decoded.chainId !== null && decoded.chainId !== CHAIN_ID) {
            throw { code: -32000, message: `chainId incorrecto: ${decoded.chainId}` };
        }
        if (!decoded.to) {
            throw { code: -32000, message: 'solo se admiten transferencias (sin despliegue de contratos)' };
        }

        const recibida = {
            from: decoded.from,
            to: decoded.to,
            amount: Number(decoded.value) / 1e18,
            nonce: decoded.nonce,
            timestamp: Date.now(),
            raw,
            hash: decoded.hash
        };

        blockchain.addTransaction(recibida);
        if (p2p) p2p.announceTransaction(recibida);

        return decoded.hash;
    },

    eth_getTransactionReceipt: (params) => {
        const hash = String(params[0] || '').toLowerCase().replace(/^0x/, '');
        const found = txIndex().get(hash);
        if (!found) return null;

        const { block, blockNumber, index, tx } = found;
        const success = true;
        return {
            transactionHash: '0x' + hash,
            transactionIndex: '0x' + index.toString(16),
            blockHash: '0x' + block.hash,
            blockNumber: '0x' + blockNumber.toString(16),
            from: tx.from,
            to: tx.to,
            cumulativeGasUsed: '0x5208',
            gasUsed: '0x5208',
            effectiveGasPrice: '0x1',
            contractAddress: null,
            logs: [],
            logsBloom: '0x' + '00'.repeat(256),
            status: success ? '0x1' : '0x0',
            type: '0x0'
        };
    },

    eth_gasPrice: () => '0x1',
    eth_maxPriorityFeePerGas: () => '0x1',
    eth_feeHistory: (params) => {
        const count = Math.min(Number(params[0] ? parseInt(params[0], 16) : 1) || 1, 16);
        const oldest = Math.max(0, blockchain.chain.length - count - 1);
        return {
            oldestBlock: '0x' + oldest.toString(16),
            baseFeePerGas: new Array(count + 1).fill('0x0'),
            gasUsedRatio: new Array(count).fill(0),
            reward: new Array(count).fill(['0x1'])
        };
    },
    eth_getCode: () => '0x',
    eth_getStorageAt: () => '0x' + '00'.repeat(32),
    eth_syncing: () => false,
    eth_accounts: () => [],
    eth_coinbase: () => MINER_ADDRESS || '0x' + '00'.repeat(20),

    eth_estimateGas: (params) => {
        return '0x' + (21000).toString(16);
    },

    eth_chainId: () => '0x' + CHAIN_ID.toString(16),

    blast_getTokenomics: () => blockchain.getTokenomics(),

    blast_getSupply: () => ({
        totalEmitted: blockchain.getTotalEmitted(),
        totalBurned: blockchain.getTotalBurned(),
        totalSupply: blockchain.getTotalSupply(),
        miningPool: blockchain.getMiningPool()
    })
};

app.post('/', limiterRpc, (req, res) => {
    const { jsonrpc, method, params, id } = req.body;

    if (rpcMethods[method]) {
        try {
            const result = rpcMethods[method](params || []);
            res.json({ jsonrpc: '2.0', result, id });
        } catch (error) {
            res.json({ jsonrpc: '2.0', error: { code: -32000, message: error.message || error }, id });
        }
    } else {
        res.json({ jsonrpc: '2.0', error: { code: -32601, message: 'Method not found' }, id });
    }
});

wss.on('connection', (ws, req) => {
    if (p2p && String((req && req.url) || '').split('?')[0] === '/p2p') {
        p2p.attachWebSocket(ws, {
            remoteAddress: req.socket && req.socket.remoteAddress,
            remotePort: req.socket && req.socket.remotePort
        });
        return;
    }

    console.log('Nuevo cliente WebSocket conectado');

    ws.on('message', (message) => {
        try {
            const data = JSON.parse(message);
            const { jsonrpc, method, params, id } = data;

            if (!rpcMethods[method]) {
                ws.send(JSON.stringify({ jsonrpc: '2.0', error: { code: -32601, message: 'Method not found' }, id }));
                return;
            }

            try {
                const result = rpcMethods[method](params || []);
                ws.send(JSON.stringify({ jsonrpc: '2.0', result, id }));
            } catch (error) {
                ws.send(JSON.stringify({ jsonrpc: '2.0', error: { code: error.code || -32000, message: error.message || String(error) }, id }));
            }
        } catch (error) {
            ws.send(JSON.stringify({ jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' }, id: null }));
        }
    });

    ws.send(JSON.stringify({ jsonrpc: '2.0', result: { version: '1.0.0' }, id: null }));
});

async function start() {
// Los dominios del sistema se reservan a nombre de la wallet madre. Se hace
// desde el nodo para no pedir su clave privada, y solo si aún no existen.
function reserveBootDomains() {
    if (process.env.RESERVE_SYSTEM_DOMAINS === '0') return;

    const owner = process.env.MOTHER_WALLET || process.env.MINER_ADDRESS;
    if (!owner) return;

    try {
        const { creados, omitidos } = reserveSystemDomains({ domainsFile: DOMAINS_FILE, owner });
        if (creados.length) {
            console.log(`dominios del sistema reservados a ${owner}: ${creados.join(', ')}`);
        }
        if (omitidos.length) {
            console.log(`dominios del sistema ya existentes: ${omitidos.length}`);
        }
    } catch (error) {
        console.error(`no se pudieron reservar los dominios del sistema: ${error.message}`);
    }
}

await bootstrapChain();
reserveBootDomains();

// Copia de seguridad en la rama chain-state, hecha por el propio nodo. Sin token
// el nodo funciona igual, solo que un reinicio recupera el último snapshot que
// haya publicado alguien a mano.
publicadorSnapshot = iniciarPublicador({
    intervaloMs: Number(process.env.SNAPSHOT_PUBLISH_MINUTES || 5) * 60 * 1000,
    token: process.env.SNAPSHOT_PUBLISH_TOKEN,
    repo: process.env.SNAPSHOT_REPO || 'Eliecer221/blast-network-core',
    branch: process.env.SNAPSHOT_BRANCH || 'chain-state',
    snapshot: buildSnapshot
});

if (!publicadorSnapshot) {
    console.log('publicacion automatica del snapshot desactivada: falta SNAPSHOT_PUBLISH_TOKEN');
}

server.listen(PORT, () => {
    const info = blockchain.getTokenomics();
    console.log('\n========================================');
    console.log('    BLAST NETWORK RPC SERVER           ');
    console.log('========================================');
    console.log(`Servidor RPC ejecutándose en:`);
    console.log(`  HTTP: http://localhost:${PORT}`);
    console.log(`  WS:   ws://localhost:${PORT}`);
    console.log(`Chain ID: ${CHAIN_ID}`);
    console.log('----------------------------------------');
    console.log(`Emisión inicial:  ${info.initialReward} BLAST/bloque`);
    console.log(`Halving cada:     ${info.halvingInterval} bloques`);
    console.log(`Cola mínima:      ${info.tailReward} BLAST/bloque`);
    console.log(`Tope suministro:  ${info.maxSupply.toLocaleString('es-ES')} BLAST (quedan ${info.remainingSupply.toLocaleString('es-ES')})`);
    console.log(`Comisión:         ${info.feeRate * 100}% (${info.burnShare * 100}% quema)`);
    console.log(`Suministro neto:  ${info.totalSupply} BLAST`);
    console.log('========================================\n');
});

for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, async () => {
        mining.desactivar();
        saveChain();

        // Render da unos segundos antes de matar el contenedor: se aprovecha para
        // dejar la cadena publicada y no perder los últimos bloques.
        if (publicadorSnapshot) {
            await Promise.race([
                publicadorSnapshot.publicar(),
                new Promise((resolve) => setTimeout(resolve, 8000))
            ]);
        }

        server.close(() => process.exit(0));
    });
}

return { app, server, wss, blockchain, saveChain };
}

if (require.main === module) start();

module.exports = { app, server, blockchain, start, saveChain };
