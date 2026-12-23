const net = require('net');
const crypto = require('crypto');
const WebSocket = require('ws');
const { EventEmitter } = require('events');

const { Blockchain, Block, BLOCK_TIME, NETWORK_ID, txId } = require('../blockchain');
const { Peer, HANDSHAKE_TIMEOUT_MS } = require('./peer');
const { WsSocket } = require('./ws-socket');
const {
    createIdentity,
    createEphemeral,
    transcript,
    deriveSessionKey,
    signDigest,
    verifyDigest,
    Session
} = require('./crypto');

const PROTOCOL_VERSION = 1;
const DEFAULT_PORT = 9333;
const MAX_BLOCKS_PER_MESSAGE = 2000;
const MAX_SEEN = 20000;
const SYNC_COOLDOWN_MS = 3000;

class P2PNode extends EventEmitter {
    constructor(options = {}) {
        super();

        this.chain = options.chain || new Blockchain({ requireSignature: true });
        this.identity = options.identity || createIdentity();
        this.networkId = options.networkId === undefined ? NETWORK_ID : options.networkId;
        this.maxPeers = options.maxPeers || 16;
        this.maxBlocksPerMessage = options.maxBlocksPerMessage || MAX_BLOCKS_PER_MESSAGE;
        this.rateLimit = options.rateLimit || { messages: 400, windowMs: 10000 };
        this.banMs = options.banMs === undefined ? 10 * 60 * 1000 : options.banMs;
        this.log = options.log || (() => {});

        this.peers = new Set();
        this.banned = new Map();
        this.seenBlocks = new Set();
        this.seenTxs = new Set();

        this.server = null;
        this.port = null;
        this.closed = false;
        this.seedUrls = new Set();
        this.seedTimer = null;
        this.syncing = false;
        this.miner = null;
        this.mineTimer = null;
        this.stats = { blocksAccepted: 0, blocksRejected: 0, txsAccepted: 0, banned: 0, synced: 0 };
    }

    // ---------- ciclo de vida ----------

    listen(port = DEFAULT_PORT, host = '0.0.0.0') {
        return new Promise((resolve, reject) => {
            this.server = net.createServer(socket => this.handleInbound(socket));
            this.server.on('error', reject);
            this.server.listen(port, host, () => {
                this.port = this.server.address().port;
                this.log(`escuchando en ${host}:${this.port} (nodo ${this.identity.nodeId.slice(0, 12)})`);
                resolve(this.port);
            });
        });
    }

    handleInbound(socket) {
        if (this.banned.has(socket.remoteAddress)) {
            socket.destroy();
            return;
        }
        if (this.peers.size >= this.maxPeers) {
            socket.destroy();
            return;
        }

        const peer = new Peer(socket, 'inbound');
        this.attach(peer);

        const timeout = setTimeout(() => {
            if (!peer.ready) peer.close('handshake agotado');
        }, HANDSHAKE_TIMEOUT_MS);
        peer.once('ready', () => clearTimeout(timeout));
        peer.once('close', () => clearTimeout(timeout));

        return peer;
    }

    connect(host, port) {
        if (this.closed) return null;
        if (this.banned.has(host)) return null;
        if (this.peers.size >= this.maxPeers) return null;

        return this.connectSocket(net.connect({ host, port }));
    }

    // Saliente por cualquier transporte: el handshake es el mismo que por TCP.
    connectSocket(socket) {
        if (this.closed) {
            try { socket.destroy(); } catch (error) { /* ya cerrado */ }
            return null;
        }
        if (this.peers.size >= this.maxPeers) {
            try { socket.destroy(); } catch (error) { /* ya cerrado */ }
            return null;
        }

        const peer = new Peer(socket, 'outbound');
        this.attach(peer);

        const ephemeral = createEphemeral();
        const nonce = crypto.randomBytes(16);
        peer.handshake = { ephemeral, nonce };

        peer.send({
            type: 'hello',
            version: PROTOCOL_VERSION,
            networkId: this.networkId,
            nodeId: this.identity.nodeId,
            publicKey: this.identity.publicKey.toString('hex'),
            ephemeral: ephemeral.publicKey.toString('hex'),
            nonce: nonce.toString('hex'),
            listenPort: this.port
        });

        return peer;
    }

    // Entrada por WebSocket: el hosting solo publica el 443, así que el TCP
    // crudo no llega desde fuera y los peers entran por aquí.
    attachWebSocket(ws, info = {}) {
        if (this.closed) return null;
        return this.handleInbound(new WsSocket(ws, info));
    }

    connectWebSocket(url) {
        if (this.closed) return null;
        if (this.peers.size >= this.maxPeers) return null;
        if (this.seedUrls.has(url)) return null;

        this.seedUrls.add(url);

        const ws = new WebSocket(url, { handshakeTimeout: HANDSHAKE_TIMEOUT_MS });
        const soltar = () => this.seedUrls.delete(url);

        ws.on('open', () => {
            soltar();
            this.connectSocket(new WsSocket(ws, { remoteAddress: url, remotePort: 0 }));
        });
        ws.on('error', soltar);
        ws.on('close', soltar);

        return ws;
    }

    // Semillas: se reintenta cada medio minuto para que un peer que arranca
    // después, o que se cayó, vuelva solo.
    seed(urls, intervalMs = 30000) {
        const semillas = (Array.isArray(urls) ? urls : [urls]).map(url => String(url || '').trim()).filter(Boolean);
        if (!semillas.length) return;

        const intentar = () => {
            if (this.closed || this.peers.size >= this.maxPeers) return;

            for (const semilla of semillas) {
                if (/^wss?:\/\//i.test(semilla)) {
                    this.connectWebSocket(semilla);
                    continue;
                }

                const [host, puerto] = semilla.split(':');
                const numero = Number(puerto);
                if (!host || !Number.isInteger(numero)) continue;
                if (this.isSelf(host, numero) || this.isConnected(host, numero)) continue;

                this.connect(host, numero);
            }
        };

        intentar();
        this.seedTimer = setInterval(intentar, intervalMs);
        if (this.seedTimer.unref) this.seedTimer.unref();
    }

    attach(peer) {
        this.peers.add(peer);
        peer.on('message', message => this.onMessage(peer, message));
        peer.on('close', reason => {
            this.peers.delete(peer);
            this.emit('peer:closed', peer, reason);
        });
        peer.once('ready', () => this.emit('peer:ready', peer));
    }

    async close() {
        this.closed = true;
        if (this.mineTimer) clearInterval(this.mineTimer);
        if (this.seedTimer) clearInterval(this.seedTimer);
        this.seedUrls.clear();
        for (const peer of this.peers) peer.close('nodo cerrando');
        this.peers.clear();
        if (this.server) {
            await new Promise(resolve => this.server.close(resolve));
            this.server = null;
        }
    }

    // ---------- handshake ----------

    onMessage(peer, message) {
        const now = Date.now();
        if (now - peer.windowStart > this.rateLimit.windowMs) {
            peer.windowStart = now;
            peer.messagesIn = 0;
        }
        peer.messagesIn += 1;
        if (peer.messagesIn > this.rateLimit.messages) {
            return this.ban(peer, 'rate limit');
        }

        if (!peer.ready && !['hello', 'hello_ack', 'auth', 'reject'].includes(message.type)) {
            return peer.close('mensaje antes del handshake');
        }

        switch (message.type) {
            case 'hello': return this.onHello(peer, message);
            case 'hello_ack': return this.onHelloAck(peer, message);
            case 'auth': return this.onAuth(peer, message);
            case 'status': return this.onStatus(peer, message);
            case 'getchain': return this.onGetChain(peer, message);
            case 'chain': return this.onChain(peer, message);
            case 'block': return this.onBlock(peer, message);
            case 'tx': return this.onTx(peer, message);
            case 'getaddr': return this.onGetAddr(peer);
            case 'addr': return this.onAddr(peer, message);
            case 'reject': return peer.close(`peer rechazó: ${message.reason}`);
            case 'ping': return peer.send({ type: 'pong' });
            case 'pong': return;
            default: return peer.close(`tipo de mensaje desconocido: ${message.type}`);
        }
    }

    onHello(peer, message) {
        if (peer.role !== 'inbound') return peer.close('hello inesperado');
        peer.listenPort = Number(message.listenPort) || null;
        if (message.version !== PROTOCOL_VERSION) return this.reject(peer, 'versión de protocolo distinta');
        if (message.networkId !== this.networkId) return this.reject(peer, 'otra red');

        const clientPublicKey = this.parseKey(message.publicKey);
        const clientEphemeral = this.parseKey(message.ephemeral);
        const clientNonce = this.parseHex(message.nonce);
        if (!clientPublicKey || !clientEphemeral || !clientNonce) return this.reject(peer, 'hello mal formado');

        const ephemeral = createEphemeral();
        const nonce = crypto.randomBytes(16);

        const digest = transcript(
            this.networkId,
            message.nodeId, clientEphemeral, clientNonce,
            this.identity.nodeId, ephemeral.publicKey, nonce
        );

        peer.handshake = {
            ephemeral,
            nonce,
            clientNodeId: message.nodeId,
            clientPublicKey,
            clientEphemeral,
            clientNonce,
            digest
        };

        peer.send({
            type: 'hello_ack',
            version: PROTOCOL_VERSION,
            networkId: this.networkId,
            nodeId: this.identity.nodeId,
            publicKey: this.identity.publicKey.toString('hex'),
            ephemeral: ephemeral.publicKey.toString('hex'),
            nonce: nonce.toString('hex'),
            signature: signDigest(digest, this.identity.privateKey).toString('hex'),
            listenPort: this.port
        });

        const key = deriveSessionKey(ephemeral.privateKey, clientEphemeral, clientNonce, nonce);
        peer.session = new Session(key);
    }

    onHelloAck(peer, message) {
        if (peer.role !== 'outbound' || !peer.handshake) return peer.close('hello_ack inesperado');
        peer.listenPort = Number(message.listenPort) || null;
        if (message.version !== PROTOCOL_VERSION) return this.reject(peer, 'versión de protocolo distinta');
        if (message.networkId !== this.networkId) return this.reject(peer, 'otra red');

        const serverPublicKey = this.parseKey(message.publicKey);
        const serverEphemeral = this.parseKey(message.ephemeral);
        const serverNonce = this.parseHex(message.nonce);
        const signature = this.parseHex(message.signature);
        if (!serverPublicKey || !serverEphemeral || !serverNonce || !signature) return this.reject(peer, 'hello_ack mal formado');

        const { ephemeral, nonce } = peer.handshake;
        const digest = transcript(
            this.networkId,
            this.identity.nodeId, ephemeral.publicKey, nonce,
            message.nodeId, serverEphemeral, serverNonce
        );

        if (!verifyDigest(digest, signature, serverPublicKey)) {
            return this.reject(peer, 'firma del servidor inválida');
        }

        const key = deriveSessionKey(ephemeral.privateKey, serverEphemeral, nonce, serverNonce);
        peer.session = new Session(key);
        peer.handshake.digest = digest;

        peer.send({ type: 'auth', signature: signDigest(digest, this.identity.privateKey).toString('hex') });
        this.markReady(peer, message.nodeId);
    }

    onAuth(peer, message) {
        if (peer.role !== 'inbound' || !peer.handshake) return peer.close('auth inesperado');

        const signature = this.parseHex(message.signature);
        if (!signature || !verifyDigest(peer.handshake.digest, signature, peer.handshake.clientPublicKey)) {
            return this.ban(peer, 'firma de cliente inválida');
        }

        this.markReady(peer, peer.handshake.clientNodeId);
    }

    markReady(peer, nodeId) {
        if (nodeId === this.identity.nodeId) {
            peer.close('conexión consigo mismo');
            return;
        }
        for (const other of this.peers) {
            if (other !== peer && other.nodeId === nodeId && other.ready) {
                peer.close('peer duplicado');
                return;
            }
        }

        peer.nodeId = nodeId;
        peer.ready = true;
        peer.socket.setTimeout(0);
        peer.emit('ready');

        peer.send({
            type: 'status',
            height: this.chain.getHeight(),
            work: this.chain.getChainWork().toString(),
            tip: this.chain.getLatestBlock().hash
        });

        // Intercambio de direcciones: así un nodo nuevo descubre al resto de la
        // red sin que nadie le pase la lista a mano.
        peer.send({ type: 'getaddr' });
    }

    // ---------- protocolo ----------

    onStatus(peer, message) {
        peer.height = Number(message.height) || 0;
        peer.tip = typeof message.tip === 'string' ? message.tip : null;
        try {
            peer.work = BigInt(message.work);
        } catch (error) {
            peer.work = 0n;
        }

        if (peer.work > this.chain.getChainWork()) {
            this.requestChain(peer);
        }
    }

    // Con dos mineros, el que va por detrás no debe seguir acuñando sobre su
    // propia rama: primero adopta la del peer y luego sigue.
    hayCadenaMejor() {
        const propio = this.chain.getChainWork();
        for (const peer of this.peers) {
            if (peer.ready && peer.work > propio) return true;
        }
        return false;
    }

    requestChain(peer, forzar = false) {
        const now = Date.now();
        if (!forzar && now - peer.lastSyncRequest < SYNC_COOLDOWN_MS) return;
        peer.lastSyncRequest = now;
        peer.chainBuffer = [];
        peer.chainSnapshot = null;
        peer.send({ type: 'getchain', from: this.chain.baseHeight });
    }

    // El índice del bloque no coincide con su posición cuando la cadena está
    // podada, así que se resta la base antes de cortar.
    onGetChain(peer, message) {
        const base = this.chain.chain[0].index;
        const from = Math.max(base, Number(message.from) || 0);
        const desde = Math.max(0, from - base);

        const blocks = this.chain.chain
            .slice(desde, desde + this.maxBlocksPerMessage)
            .map(block => block.toJSON());

        const respuesta = { type: 'chain', blocks };

        // Se entrega desde la base de una cadena podada: el receptor no puede
        // recalcular el estado sin la historia previa, así que viaja con ella.
        if (desde === 0 && this.chain.baseHeight > 0) {
            const snap = this.chain.snapshot();
            respuesta.state = snap.state;
            respuesta.baseHeight = snap.baseHeight;
            respuesta.baseWork = snap.baseWork;
        }

        peer.send(respuesta);
    }

    onChain(peer, message) {
        if (!Array.isArray(message.blocks)) return peer.close('chain mal formado');

        peer.chainBuffer = (peer.chainBuffer || []).concat(message.blocks);
        // El tope va sobre el tamaño del mensaje, no sobre la altura anunciada:
        // esa altura puede haberse quedado vieja justo cuando el peer acuña.
        if (peer.chainBuffer.length > this.maxBlocksPerMessage * 4) {
            return peer.close('cadena más larga que la anunciada');
        }

        if (message.state) {
            peer.chainSnapshot = {
                state: message.state,
                baseHeight: message.baseHeight,
                baseWork: message.baseWork
            };
        }

        const last = peer.chainBuffer[peer.chainBuffer.length - 1];
        if (last && last.index + 1 < peer.height) {
            peer.send({ type: 'getchain', from: last.index + 1 });
            return;
        }

        let blocks;
        try {
            blocks = peer.chainBuffer.map(raw => Block.fromJSON(raw));
        } catch (error) {
            peer.chainBuffer = [];
            return this.ban(peer, `bloque corrupto: ${error.message}`);
        }
        peer.chainBuffer = [];

        const snapshot = peer.chainSnapshot;
        peer.chainSnapshot = null;

        if (!this.chain.replaceChain(blocks, snapshot)) {
            // Una cadena que no mejora la nuestra no es un ataque: se ignora.
            // Se expulsa solo a quien manda algo que no cuadra por dentro.
            if (!this.chain.isChainConsistent(blocks)) return this.ban(peer, 'cadena inválida');
            return;
        }

        this.syncing = false;
        this.stats.synced += 1;
        this.log(`sincronizado: altura ${this.chain.getHeight()} (${this.chain.getChainWork()})`);
        this.emit('chain:synced', this.chain.getHeight());
        this.broadcastStatus();
    }

    onBlock(peer, message) {
        let block;
        try {
            block = Block.fromJSON(message.block);
        } catch (error) {
            return this.ban(peer, `bloque corrupto: ${error.message}`);
        }

        if (this.seenBlocks.has(block.hash)) return;
        this.rememberBlock(block.hash);

        if (block.index === this.chain.getHeight() + 1 && block.previousHash === this.chain.getLatestBlock().hash) {
            const check = this.chain.validateBlock(block);
            if (!check.valid) {
                this.stats.blocksRejected += 1;
                return this.ban(peer, `bloque inválido: ${check.reason}`);
            }

            this.chain.applyBlock(block);
            this.stats.blocksAccepted += 1;
            this.emit('block', block);
            this.broadcast({ type: 'block', block: block.toJSON() }, peer);
            return;
        }

        if (block.index > this.chain.getHeight() + 1) {
            this.requestChain(peer);
            return;
        }

        // Bloque competidor a una altura que ya tenemos: hay dos ramas y una
        // tiene que ceder. Se compara la cadena del peer y decide el desempate.
        if (block.index <= this.chain.getHeight() && !this.chain.getBlockByHash(block.hash)) {
            this.requestChain(peer, true);
        }
    }

    onTx(peer, message) {
        const tx = message.tx;
        if (!tx || typeof tx !== 'object') return peer.close('tx mal formada');

        const id = txId(tx);
        if (this.seenTxs.has(id)) return;
        this.rememberTx(id);

        try {
            this.chain.addTransaction(tx);
        } catch (error) {
            // Puede ser una carrera (ya minada) o una tx inválida: no se propaga.
            return;
        }

        this.stats.txsAccepted += 1;
        this.emit('tx', tx);
        this.broadcast({ type: 'tx', tx }, peer);
    }

    // Se anuncian los peers con su puerto de escucha declarado en el hello. El
    // puerto de origen de la conexión es efímero y no sirve para reconectar.
    onGetAddr(peer) {
        const peers = [...this.peers]
            .filter(other => other !== peer && other.ready && other.listenPort)
            .map(other => ({ host: other.socket.remoteAddress, port: other.listenPort }))
            .slice(0, 32);
        peer.send({ type: 'addr', peers });
    }

    onAddr(peer, message) {
        if (!Array.isArray(message.peers)) return;

        for (const candidate of message.peers.slice(0, 16)) {
            if (this.peers.size >= this.maxPeers) return;
            if (!candidate || typeof candidate.host !== 'string') continue;

            const port = Number(candidate.port);
            if (!Number.isInteger(port) || port <= 0 || port > 65535) continue;
            if (this.banned.has(candidate.host)) continue;
            if (this.isSelf(candidate.host, port)) continue;
            if (this.isConnected(candidate.host, port)) continue;

            this.connect(candidate.host, port);
        }
    }

    isSelf(host, port) {
        return Number(port) === Number(this.port) &&
            ['127.0.0.1', '::1', 'localhost', '0.0.0.0', '::'].includes(String(host).replace(/^::ffff:/, ''));
    }

    isConnected(host, port) {
        for (const other of this.peers) {
            if (Number(other.listenPort) === Number(port)) return true;
            if (other.socket && other.socket.remotePort === Number(port) &&
                String(other.socket.remoteAddress) === String(host)) return true;
        }
        return false;
    }

    // ---------- API local ----------

    // Sin esto, un bloque minado aquí no llega a los demás hasta que ellos
    // pidan la cadena, y una transacción local se queda sin propagar.
    announceBlock(block) {
        this.rememberBlock(block.hash);
        this.broadcast({ type: 'block', block: block.toJSON() });
    }

    announceTransaction(tx) {
        this.rememberTx(txId(tx));
        this.broadcast({ type: 'tx', tx });
    }

    submitTransaction(tx) {
        this.chain.addTransaction(tx);
        this.rememberTx(txId(tx));
        this.broadcast({ type: 'tx', tx });
        this.emit('tx', tx);
        return txId(tx);
    }

    mineOnce() {
        if (typeof this.miner !== 'string' || !this.miner) throw new Error('minero no configurado (dirección)');
        if (this.hayCadenaMejor()) return null;
        const block = this.chain.minePendingTransactions(this.miner);
        this.rememberBlock(block.hash);
        this.broadcast({ type: 'block', block: block.toJSON() });
        this.emit('block', block);
        return block;
    }

    startMining(minerAddress, intervalMs = BLOCK_TIME * 1000, jitter = 0.2) {
        this.miner = minerAddress;
        this.stopMining();
        this.mineInterval = intervalMs;

        const programar = () => {
            const espera = Math.round(intervalMs * (1 - jitter + Math.random() * 2 * jitter));
            this.mineTimer = setTimeout(() => {
                if (this.closed) return;
                this.mineOnce();
                programar();
            }, espera);
            if (this.mineTimer.unref) this.mineTimer.unref();
        };

        this.mineTimer = true;
        programar();
        return this.mineTimer;
    }

    stopMining() {
        if (this.mineTimer) clearTimeout(this.mineTimer);
        this.mineTimer = null;
    }

    broadcastStatus() {
        this.broadcast({
            type: 'status',
            height: this.chain.getHeight(),
            work: this.chain.getChainWork().toString(),
            tip: this.chain.getLatestBlock().hash
        });
    }

    broadcast(message, exceptPeer = null) {
        for (const peer of this.peers) {
            if (peer !== exceptPeer && peer.ready) peer.send(message);
        }
    }

    // Avisa del motivo antes de cerrar: del otro lado se ve un cierre con
    // explicación en lugar de un socket que desaparece.
    reject(peer, reason) {
        peer.send({ type: 'reject', reason });
        peer.close(reason);
    }

    ban(peer, reason) {
        this.stats.banned += 1;
        this.log(`peer ${peer.remote} expulsado: ${reason}`);
        if (peer.address && this.banMs > 0) {
            this.banned.set(peer.address, Date.now() + this.banMs);
        }
        peer.close(reason);
        this.emit('peer:banned', peer, reason);
    }

    rememberBlock(hash) {
        this.seenBlocks.add(hash);
        if (this.seenBlocks.size > MAX_SEEN) {
            this.seenBlocks.delete(this.seenBlocks.values().next().value);
        }
    }

    rememberTx(id) {
        this.seenTxs.add(id);
        if (this.seenTxs.size > MAX_SEEN) {
            this.seenTxs.delete(this.seenTxs.values().next().value);
        }
    }

    parseKey(value) {
        if (typeof value !== 'string') return null;
        const buf = Buffer.from(value, 'hex');
        if (buf.length !== 33 && buf.length !== 65) return null;
        return buf;
    }

    parseHex(value) {
        if (typeof value !== 'string') return null;
        const buf = Buffer.from(value, 'hex');
        return buf.length > 0 ? buf : null;
    }

    getInfo() {
        return {
            nodeId: this.identity.nodeId,
            networkId: this.networkId,
            port: this.port,
            height: this.chain.getHeight(),
            work: this.chain.getChainWork().toString(),
            tip: this.chain.getLatestBlock().hash,
            supply: this.chain.getTotalSupply(),
            peers: [...this.peers].filter(peer => peer.ready).map(peer => ({
                nodeId: peer.nodeId,
                remote: peer.remote,
                height: peer.height
            })),
            stats: this.stats
        };
    }
}

module.exports = { P2PNode, DEFAULT_PORT, PROTOCOL_VERSION };
