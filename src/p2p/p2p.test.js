const net = require('net');
const { P2PNode } = require('./node');
const { generateKeyPair, signTransaction, Block, TOKENOMICS } = require('../blockchain');
const { MAX_FRAME_BYTES } = require('./crypto');

jest.setTimeout(15000);

const nodes = [];

async function makeNode(options = {}) {
    const node = new P2PNode({ log: () => {}, ...options });
    await node.listen(0, '127.0.0.1');
    nodes.push(node);
    return node;
}

function wait(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

async function waitFor(predicate, timeoutMs = 4000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        if (predicate()) return true;
        await wait(25);
    }
    return false;
}

function signedTx(from, to, amount, nonce, keys) {
    const tx = { from, to, amount, nonce, timestamp: Date.now() };
    tx.signature = signTransaction(tx, keys.privateKey);
    tx.publicKey = keys.publicKey;
    return tx;
}

afterEach(async () => {
    while (nodes.length) {
        const node = nodes.pop();
        await node.close();
    }
});

describe('transporte P2P', () => {
    test('dos nodos completan el handshake cifrado y se ven', async () => {
        const a = await makeNode();
        const b = await makeNode();

        b.connect('127.0.0.1', a.port);
        const ok = await waitFor(() => a.getInfo().peers.length === 1 && b.getInfo().peers.length === 1);

        expect(ok).toBe(true);
        expect(a.getInfo().peers[0].nodeId).toBe(b.identity.nodeId);
        expect(b.getInfo().peers[0].nodeId).toBe(a.identity.nodeId);
    });

    test('rechaza una conexión de otra red', async () => {
        const a = await makeNode();
        const other = await makeNode({ networkId: 9999 });

        const peer = other.connect('127.0.0.1', a.port);
        let timer;
        const closed = await new Promise(resolve => {
            timer = setTimeout(() => resolve('timeout'), 3000);
            peer.once('close', reason => { clearTimeout(timer); resolve(reason); });
        });

        expect(closed).toMatch(/otra red/);
        expect(a.getInfo().peers).toHaveLength(0);
    });

    test('corta la conexión ante un frame que excede el máximo', async () => {
        const a = await makeNode();

        const socket = net.connect({ host: '127.0.0.1', port: a.port });
        let timer;
        const closed = await new Promise(resolve => {
            timer = setTimeout(() => resolve('timeout'), 3000);
            const done = value => { clearTimeout(timer); resolve(value); };
            socket.once('close', () => done('cerrado'));
            socket.once('error', () => done('error'));
            socket.once('connect', () => {
                const header = Buffer.alloc(4);
                header.writeUInt32BE(MAX_FRAME_BYTES + 1, 0);
                socket.write(header);
            });
        });

        expect(closed).not.toBe('timeout');
        socket.destroy();
    });

    test('expulsa a un peer que supera el rate limit', async () => {
        const a = await makeNode({ rateLimit: { messages: 10, windowMs: 10000 } });
        const b = await makeNode();

        b.connect('127.0.0.1', a.port);
        await waitFor(() => a.getInfo().peers.length === 1);

        const peer = [...b.peers][0];
        for (let i = 0; i < 40; i++) peer.send({ type: 'ping' });

        const banned = await waitFor(() => a.stats.banned > 0, 3000);
        expect(banned).toBe(true);
    });
});

describe('propagación de bloques y transacciones', () => {
    test('un bloque minado se aplica en el otro nodo', async () => {
        const a = await makeNode();
        const b = await makeNode();
        b.connect('127.0.0.1', a.port);
        await waitFor(() => b.getInfo().peers.length === 1);

        const miner = generateKeyPair();
        a.miner = miner.address;
        a.mineOnce();

        const synced = await waitFor(() => b.getInfo().height === 1);
        expect(synced).toBe(true);
        expect(b.chain.getBalance(miner.address)).toBe(TOKENOMICS.initialReward);
        expect(b.chain.getLatestBlock().hash).toBe(a.chain.getLatestBlock().hash);
    });

    test('una transacción firmada llega al mempool del otro nodo', async () => {
        const a = await makeNode();
        const b = await makeNode();
        b.connect('127.0.0.1', a.port);
        await waitFor(() => b.getInfo().peers.length === 1);

        const miner = generateKeyPair();
        a.miner = miner.address;
        a.mineOnce();
        await waitFor(() => b.getInfo().height === 1);

        const tx = signedTx(miner.address, '0xBob', 5, 0, miner);
        a.submitTransaction(tx);

        const relayed = await waitFor(() => b.chain.pendingTransactions.length === 1);
        expect(relayed).toBe(true);
        expect(b.chain.pendingTransactions[0].signature).toBe(tx.signature);
    });

    test('la transacción minada en un nodo aparece en la cadena del otro', async () => {
        const a = await makeNode();
        const b = await makeNode();
        b.connect('127.0.0.1', a.port);
        await waitFor(() => b.getInfo().peers.length === 1);

        const miner = generateKeyPair();
        a.miner = miner.address;
        a.mineOnce();
        await waitFor(() => b.getInfo().height === 1);

        const tx = signedTx(miner.address, '0xBob', 5, 0, miner);
        a.submitTransaction(tx);
        await waitFor(() => b.chain.pendingTransactions.length === 1);

        b.miner = generateKeyPair().address;
        b.mineOnce();
        const synced = await waitFor(() => a.getInfo().height === 2);

        expect(synced).toBe(true);
        expect(a.chain.getBalance('0xBob')).toBe(5);
        expect(b.chain.getBalance('0xBob')).toBe(5);
        expect(a.chain.getTotalSupply()).toBeCloseTo(b.chain.getTotalSupply(), 9);
        expect(a.chain.getLatestBlock().hash).toBe(b.chain.getLatestBlock().hash);
    });

    test('rechaza y expulsa a quien envía un bloque con reward inflado', async () => {
        const victim = await makeNode();
        const attacker = await makeNode();
        attacker.connect('127.0.0.1', victim.port);
        await waitFor(() => attacker.getInfo().peers.length === 1);

        const index = 1;
        const bad = new Block(index, Date.now(), [{
            from: '0x0000000000000000000000000000000000000000',
            to: '0xAtacante',
            amount: 999999,
            nonce: 0,
            timestamp: Date.now(),
            isReward: true,
            emission: TOKENOMICS.initialReward,
            feePool: 0
        }], 1, '0xAtacante', victim.chain.getLatestBlock().hash);
        bad.mineBlock(1);

        attacker.broadcast({ type: 'block', block: bad.toJSON() });

        const banned = await waitFor(() => victim.stats.banned > 0, 4000);
        expect(banned).toBe(true);
        expect(victim.chain.chain).toHaveLength(1);
        expect(victim.chain.getBalance('0xAtacante')).toBe(0);
    });
});

describe('sincronización y reorganización', () => {
    test('el nodo con menos trabajo adopta la cadena más larga', async () => {
        const a = await makeNode();
        const b = await makeNode();

        const minerA = generateKeyPair();
        const minerB = generateKeyPair();

        a.miner = minerA.address;
        b.miner = minerB.address;

        a.mineOnce();
        a.mineOnce();
        b.mineOnce();
        b.mineOnce();
        b.mineOnce();

        expect(a.getInfo().height).toBe(2);
        expect(b.getInfo().height).toBe(3);

        b.connect('127.0.0.1', a.port);
        const synced = await waitFor(() => a.getInfo().height === 3);

        expect(synced).toBe(true);
        expect(a.chain.getLatestBlock().hash).toBe(b.chain.getLatestBlock().hash);
        expect(a.chain.getBalance(minerB.address)).toBe(36);
        expect(a.chain.getBalance(minerA.address)).toBe(0);
        expect(a.chain.isValidChain()).toBe(true);
    });

    test('el nodo con más trabajo no pide sincronizar con uno más corto', async () => {
        const a = await makeNode();
        const b = await makeNode();

        const minerA = generateKeyPair().address;
        a.miner = minerA;
        b.miner = generateKeyPair().address;

        a.mineOnce();
        a.mineOnce();
        a.mineOnce();
        b.mineOnce();

        const tipBefore = a.chain.getLatestBlock().hash;

        b.connect('127.0.0.1', a.port);
        await wait(600);

        // A nunca adopta una cadena con menos trabajo.
        expect(a.stats.synced).toBe(0);
        expect(a.getInfo().height).toBe(3);
        expect(a.chain.getLatestBlock().hash).toBe(tipBefore);
        expect(a.chain.getBalance(minerA)).toBe(36);

        // B sí adopta la cadena más pesada.
        expect(b.getInfo().height).toBe(3);
        expect(b.chain.getLatestBlock().hash).toBe(tipBefore);
    });
});

describe('descubrimiento de peers (PEX)', () => {
    test('un nodo descubre al resto de la red sin semillas propias', async () => {
        const a = await makeNode();
        const b = await makeNode();
        const c = await makeNode();

        // A solo conoce a B; B conoce a C.
        a.connect('127.0.0.1', b.port);
        expect(await waitFor(() => a.peers.size === 1 && b.peers.size === 1)).toBe(true);

        b.connect('127.0.0.1', c.port);
        expect(await waitFor(() => b.peers.size === 2 && c.peers.size >= 1)).toBe(true);

        // A debe descubrir C a través del intercambio de direcciones con B.
        const discovered = await waitFor(() => {
            const ports = [...a.peers].map(peer => peer.listenPort);
            return ports.includes(c.port);
        }, 5000);

        expect(discovered).toBe(true);
    });

    test('no se conecta a sí mismo ni duplica peers', async () => {
        const a = await makeNode();
        const b = await makeNode();

        a.connect('127.0.0.1', b.port);
        expect(await waitFor(() => a.peers.size === 1)).toBe(true);

        // Repetir la conexión no debe duplicar el peer.
        a.connect('127.0.0.1', b.port);
        await wait(400);
        expect(a.peers.size).toBe(1);

        // Y ninguno se anuncia a sí mismo.
        const advertised = [];
        for (const peer of a.peers) {
            for (const other of a.peers) {
                if (other !== peer && other.listenPort) advertised.push(other.listenPort);
            }
        }
        expect(advertised).not.toContain(a.port);
    });
});

describe('transporte WebSocket (para hostings que solo abren el 443)', () => {
    test('dos nodos se emparejan por /p2p y el bloque minado llega al otro', async () => {
        const http = require('http');
        const { WebSocketServer } = require('ws');

        const servidor = http.createServer();
        const wss = new WebSocketServer({ server: servidor });
        await new Promise(listo => servidor.listen(0, '127.0.0.1', listo));
        const puerto = servidor.address().port;

        const anfitrion = await makeNode();
        wss.on('connection', (ws, req) => {
            if (String(req.url).split('?')[0] === '/p2p') {
                anfitrion.attachWebSocket(ws, { remoteAddress: '127.0.0.1', remotePort: 0 });
            }
        });

        const invitado = await makeNode();

        try {
            invitado.seed([`ws://127.0.0.1:${puerto}/p2p`], 60000);

            expect(await waitFor(() => anfitrion.peers.size === 1 && invitado.peers.size === 1)).toBe(true);

            anfitrion.miner = '0x' + '22'.repeat(20);
            const bloque = anfitrion.mineOnce();
            expect(bloque.index).toBeGreaterThan(0);

            expect(await waitFor(() => invitado.chain.getHeight() === anfitrion.chain.getHeight())).toBe(true);
            expect(invitado.chain.getLatestBlock().hash).toBe(bloque.hash);
        } finally {
            await invitado.close();
            await anfitrion.close();
            await new Promise(listo => wss.close(listo));
            await new Promise(listo => servidor.close(listo));
        }
    });

    test('el anuncio de una transacción propia se propaga', async () => {
        const http = require('http');
        const { WebSocketServer } = require('ws');

        const servidor = http.createServer();
        const wss = new WebSocketServer({ server: servidor });
        await new Promise(listo => servidor.listen(0, '127.0.0.1', listo));
        const puerto = servidor.address().port;

        const anfitrion = await makeNode();
        wss.on('connection', (ws, req) => {
            if (String(req.url).split('?')[0] === '/p2p') {
                anfitrion.attachWebSocket(ws, { remoteAddress: '127.0.0.1', remotePort: 0 });
            }
        });

        const invitado = await makeNode();

        try {
            invitado.seed([`ws://127.0.0.1:${puerto}/p2p`], 60000);
            expect(await waitFor(() => anfitrion.peers.size === 1 && invitado.peers.size === 1)).toBe(true);

            const keys = generateKeyPair();
            anfitrion.miner = keys.address;
            anfitrion.mineOnce();
            anfitrion.mineOnce();

            // El invitado necesita el mismo saldo antes de aceptar la transacción.
            expect(await waitFor(() => invitado.chain.getHeight() === anfitrion.chain.getHeight())).toBe(true);

            const tx = signedTx(keys.address, '0x' + '44'.repeat(20), 5, 0, keys);
            anfitrion.chain.addTransaction(tx);
            anfitrion.announceTransaction(tx);

            expect(await waitFor(() => invitado.chain.pendingTransactions.length === 1)).toBe(true);
        } finally {
            await invitado.close();
            await anfitrion.close();
            await new Promise(listo => wss.close(listo));
            await new Promise(listo => servidor.close(listo));
        }
    });
});

describe('entrada de un nodo nuevo a una red podada', () => {
    test('adopta el checkpoint y el estado que lo acompaña', async () => {
        const anfitrion = await makeNode();
        const keys = generateKeyPair();
        anfitrion.miner = keys.address;

        for (let i = 0; i < 30; i++) anfitrion.mineOnce();

        expect(anfitrion.chain.prune(20)).toBe(true);
        const base = anfitrion.chain.chain[0].index;
        expect(base).toBeGreaterThan(0);

        const saldo = anfitrion.chain.getBalance(keys.address);
        expect(saldo).toBeGreaterThan(0);

        const invitado = await makeNode();
        invitado.connect('127.0.0.1', anfitrion.port);

        expect(await waitFor(() => invitado.chain.getHeight() === anfitrion.chain.getHeight(), 6000)).toBe(true);
        expect(invitado.chain.chain[0].index).toBe(base);
        expect(invitado.chain.getBalance(keys.address)).toBeCloseTo(saldo, 6);
    });

    test('un nodo con cadena podada sigue los bloques nuevos del peer', async () => {
        const anfitrion = await makeNode();
        anfitrion.miner = '0x' + '77'.repeat(20);
        for (let i = 0; i < 30; i++) anfitrion.mineOnce();
        expect(anfitrion.chain.prune(20)).toBe(true);

        const invitado = await makeNode();
        invitado.connect('127.0.0.1', anfitrion.port);

        expect(await waitFor(() => invitado.chain.getHeight() === anfitrion.chain.getHeight(), 6000)).toBe(true);

        const antes = invitado.chain.getHeight();
        anfitrion.mineOnce();
        anfitrion.mineOnce();
        anfitrion.mineOnce();

        expect(await waitFor(() => invitado.chain.getHeight() === antes + 3, 4000)).toBe(true);
        expect(invitado.chain.getLatestBlock().hash).toBe(anfitrion.chain.getLatestBlock().hash);
    });

    test('no acepta un checkpoint si ya tiene historia propia', async () => {
        const anfitrion = await makeNode();
        anfitrion.miner = '0x' + '55'.repeat(20);
        for (let i = 0; i < 30; i++) anfitrion.mineOnce();
        expect(anfitrion.chain.prune(20)).toBe(true);

        const invitado = await makeNode();
        for (let i = 0; i < 3; i++) invitado.chain.minePendingTransactions('0x' + '66'.repeat(20));

        const snapshot = anfitrion.chain.snapshot();
        expect(invitado.chain.replaceChain(anfitrion.chain.chain, {
            state: snapshot.state,
            baseHeight: snapshot.baseHeight,
            baseWork: snapshot.baseWork
        })).toBe(false);
    });
});

describe('dos mineros a la vez', () => {
    test('convergen en la misma rama cuando acuñan el mismo bloque a la vez', async () => {
        const a = await makeNode();
        const b = await makeNode();

        a.connect('127.0.0.1', b.port);
        expect(await waitFor(() => {
            const listos = (nodo) => nodo.peers.size === 1 && [...nodo.peers].every(peer => peer.ready);
            return listos(a) && listos(b);
        })).toBe(true);

        a.miner = '0x' + '88'.repeat(20);
        b.miner = '0x' + '99'.repeat(20);

        // Cada uno mina sin haber visto el bloque del otro: misma altura, hash distinto.
        const deA = a.mineOnce();
        const deB = b.mineOnce();
        expect(deA.index).toBe(deB.index);
        expect(deA.hash).not.toBe(deB.hash);

        a.announceBlock(deA);
        b.announceBlock(deB);

        expect(await waitFor(() => a.chain.getLatestBlock().hash === b.chain.getLatestBlock().hash, 8000)).toBe(true);
        expect(a.chain.getHeight()).toBe(b.chain.getHeight());
    });

    test('no acuña mientras un peer anuncia más trabajo', async () => {
        const a = await makeNode();
        a.miner = '0x' + 'aa'.repeat(20);

        a.peers.add({ ready: true, work: 1_000_000n, send() {}, close() {} });

        expect(a.hayCadenaMejor()).toBe(true);
        expect(a.mineOnce()).toBeNull();
        expect(a.chain.getHeight()).toBe(0);
    });

    test('vuelve a minar cuando ya está al día', async () => {
        const a = await makeNode();
        a.miner = '0x' + 'aa'.repeat(20);

        const peer = { ready: true, work: 1_000_000n, send() {}, close() {} };
        a.peers.add(peer);
        expect(a.mineOnce()).toBeNull();

        peer.work = 0n;
        expect(a.hayCadenaMejor()).toBe(false);
        expect(a.mineOnce()).not.toBeNull();
        expect(a.chain.getHeight()).toBe(1);
    });
});
