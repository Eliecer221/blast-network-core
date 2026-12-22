const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const express = require('express');
const secp256k1 = require('secp256k1');

const { Blockchain, generateKeyPair } = require('../blockchain');
const { keccak256 } = require('../blockchain/evm-tx');
const { messageFor } = require('../domains/auth');
const { createAppApi } = require('./api');

let server;
let baseUrl;
let blockchain;
let domainsFile;

// Un recién llegado: cero BLAST. Su único camino a un dominio es el faucet.
const recienLlegado = generateKeyPair();

function sign(keys, { action, name, owner: address }) {
    const message = messageFor({ action, name, owner: address, chainId: 8888 });
    const body = Buffer.from(message, 'utf8');
    const hash = keccak256(Buffer.concat([
        Buffer.from(`\x19Ethereum Signed Message:\n${body.length}`, 'utf8'),
        body
    ]));
    const signed = secp256k1.ecdsaSign(hash, Buffer.from(keys.privateKey.replace(/^0x/, ''), 'hex'));

    return '0x' + Buffer.from(signed.signature).toString('hex') + (signed.recid + 27).toString(16);
}

function request(method, route, body) {
    return new Promise((resolve, reject) => {
        const payload = body === undefined ? null : JSON.stringify(body);
        const req = http.request(`${baseUrl}${route}`, {
            method,
            headers: payload
                ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
                : {}
        }, (response) => {
            let data = '';
            response.on('data', chunk => { data += chunk; });
            response.on('end', () => resolve({ status: response.statusCode, body: JSON.parse(data) }));
        });

        req.on('error', reject);
        req.end(payload || undefined);
    });
}

beforeAll((done) => {
    // Carpeta propia: el libro del faucet vive junto a los dominios y no debe
    // mezclarse con el de otras suites (los límites por IP son globales).
    const carpeta = fs.mkdtempSync(path.join(os.tmpdir(), 'blast-faucet-flow-'));
    domainsFile = path.join(carpeta, 'domains.json');
    process.env.DOMAINS_FILE = domainsFile;
    if (fs.existsSync(domainsFile)) fs.unlinkSync(domainsFile);

    blockchain = new Blockchain();

    const app = express();
    app.use(express.json());
    app.use('/api', createAppApi({ blockchain }));
    server = app.listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        done();
    });
});

afterAll((done) => {
    server.close(done);
    fs.rmSync(path.dirname(domainsFile), { recursive: true, force: true });
});

describe('Un usuario nuevo puede conseguir un dominio', () => {
    test('empieza sin BLAST y no podría pagar nada', async () => {
        const { body } = await request('GET', `/api/address/${recienLlegado.address}`);

        expect(body.balance).toBe(0);
    });

    test('el faucet le da BLAST', async () => {
        const { status, body } = await request('POST', '/api/faucet', { address: recienLlegado.address });

        expect(status).toBe(200);
        expect(body.amount).toBe(10);
        expect(body.balance).toBe(10);
        expect(blockchain.getBalance(recienLlegado.address)).toBe(10);
    });

    test('la emisión del faucet cuenta en el suministro', () => {
        expect(blockchain.getTotalEmitted()).toBe(blockchain.chainEmitted + 10);
        expect(blockchain.getTotalSupply()).toBe(blockchain.getTotalEmitted() - blockchain.getTotalBurned());
    });

    test('no puede pedir dos veces seguidas', async () => {
        const { status, body } = await request('POST', '/api/faucet', { address: recienLlegado.address });

        expect(status).toBe(429);
        expect(body.error).toContain('Espera');
    });

    test('rechaza direcciones inválidas', async () => {
        const { status } = await request('POST', '/api/faucet', { address: 'no-es-una-direccion' });

        expect(status).toBe(400);
    });

    test('con ese BLAST registra su dominio', async () => {
        const name = 'recienllegado.blast';
        const { status, body } = await request('POST', '/api/domains/register', {
            name,
            owner: recienLlegado.address,
            signature: sign(recienLlegado, { action: 'registrar', name, owner: recienLlegado.address })
        });

        expect(status).toBe(200);
        expect(body.price).toBe(10);

        const info = await request('GET', '/api/domain/recienllegado.blast');
        expect(info.body.owner).toBe(recienLlegado.address);
    });

    test('el dominio se puede resolver y muestra caducidad', async () => {
        const { body } = await request('GET', '/api/domain/recienllegado.blast');

        expect(body.available).toBe(false);
        expect(body.expired).toBe(false);
        expect(body.releaseDate).toBeTruthy();
        expect(new Date(body.releaseDate) > new Date(body.expirationDate)).toBe(true);
    });

    test('el estado del faucet se puede consultar', async () => {
        const { status, body } = await request('GET', `/api/faucet?address=${recienLlegado.address}`);

        expect(status).toBe(200);
        expect(body.enabled).toBe(true);
        expect(body.amount).toBe(10);
        expect(body.lastGrant.address).toBe(recienLlegado.address.toLowerCase());
    });

    test('/api/config publica precios de dominio y faucet', async () => {
        const { body } = await request('GET', '/api/config');

        expect(body.domainPrices['3']).toBe(100);
        expect(body.domainPrices.default).toBe(10);
        expect(body.faucet.enabled).toBe(true);
    });
});
