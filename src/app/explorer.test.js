const http = require('http');
const express = require('express');

const { Blockchain, generateKeyPair, signTransaction } = require('../blockchain');
const { createExplorer, txHash } = require('./explorer');

let server;
let baseUrl;
let blockchain;
let transactionHash;

function get(path) {
    return new Promise((resolve, reject) => {
        http.get(`${baseUrl}${path}`, (response) => {
            let data = '';
            response.on('data', chunk => { data += chunk; });
            response.on('end', () => resolve({ status: response.statusCode, body: data }));
        }).on('error', reject);
    });
}

beforeAll((done) => {
    blockchain = new Blockchain();

    const sender = generateKeyPair();
    blockchain.minePendingTransactions(sender.address);
    const tx = {
        from: sender.address,
        to: '0x' + '22'.repeat(20),
        amount: 3,
        nonce: 0,
        timestamp: Date.now(),
        data: '0x',
        publicKey: sender.publicKey
    };
    tx.signature = signTransaction(tx, sender.privateKey);
    blockchain.addTransaction(tx);
    blockchain.minePendingTransactions('0x' + '11'.repeat(20));

    const block = blockchain.getLatestBlock();
    transactionHash = txHash(block.transactions.find(tx => tx.from === sender.address));

    const app = express();
    app.use('/explorer', createExplorer(blockchain, { chainId: 8888, publicUrl: 'http://127.0.0.1' }));
    server = app.listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        done();
    });
});

afterAll((done) => {
    server.close(done);
});

describe('Explorador', () => {
    test('la portada lista los últimos bloques', async () => {
        const { status, body } = await get('/explorer');

        expect(status).toBe(200);
        expect(body).toContain('Últimos bloques');
        expect(body).toContain('href="/explorer/block/2"');
    });

    test('un bloque muestra su hash y sus transacciones', async () => {
        const { status, body } = await get('/explorer/block/2');

        expect(status).toBe(200);
        expect(body).toContain('Bloque #2');
        expect(body).toContain(transactionHash);
    });

    test('una transacción minada se ve confirmada', async () => {
        const { status, body } = await get(`/explorer/tx/0x${transactionHash}`);

        expect(status).toBe(200);
        expect(body).toContain('Confirmada');
        expect(body).toContain('3 BLAST');
    });

    test('una transacción inexistente da 404', async () => {
        const { status } = await get(`/explorer/tx/0x${'ab'.repeat(32)}`);
        expect(status).toBe(404);
    });

    test('una dirección muestra saldo y movimientos', async () => {
        const { status, body } = await get(`/explorer/address/0x${'22'.repeat(20)}`);

        expect(status).toBe(200);
        expect(body).toContain('3 BLAST');
        expect(body).toContain('entrada');
    });

    test('una dirección mal formada da 400', async () => {
        const { status } = await get('/explorer/address/0x123');
        expect(status).toBe(400);
    });

    test('un bloque inexistente da 404', async () => {
        const { status } = await get('/explorer/block/9999');
        expect(status).toBe(404);
    });
});

describe('Explorador sin PUBLIC_URL', () => {
    test('muestra el host de la petición como RPC', async () => {
        const app = express();
        app.use('/explorer', createExplorer(new Blockchain(), { chainId: 8888 }));
        const servidor = app.listen(0, '127.0.0.1');

        try {
            await new Promise((resolve) => servidor.once('listening', resolve));
            const host = `127.0.0.1:${servidor.address().port}`;
            const html = await new Promise((resolve, reject) => {
                http.get(`http://${host}/explorer`, (response) => {
                    let data = '';
                    response.on('data', chunk => { data += chunk; });
                    response.on('end', () => resolve(data));
                }).on('error', reject);
            });

            expect(html).toContain(`<dd>https://${host}</dd>`);
        } finally {
            servidor.close();
        }
    });
});
