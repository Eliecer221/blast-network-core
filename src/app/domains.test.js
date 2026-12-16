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

const owner = generateKeyPair();
const buyer = generateKeyPair();
const stranger = generateKeyPair();

function sign(keys, { action, name, owner: address, extra }) {
    const message = messageFor({ action, name, owner: address, extra, chainId: 8888 });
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
    domainsFile = path.join(os.tmpdir(), `blast-domains-api-${process.pid}.json`);
    process.env.DOMAINS_FILE = domainsFile;
    if (fs.existsSync(domainsFile)) fs.unlinkSync(domainsFile);

    blockchain = new Blockchain();
    blockchain.minePendingTransactions(owner.address);
    blockchain.minePendingTransactions(owner.address);
    blockchain.minePendingTransactions(owner.address);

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
    if (fs.existsSync(domainsFile)) fs.unlinkSync(domainsFile);
});

describe('Dominios: escritura con firma', () => {
    test('registrar cobra el precio y lo quema', async () => {
        const before = blockchain.getBalance(owner.address);
        const response = await request('POST', '/api/domains/register', {
            name: 'wallet.blast',
            owner: owner.address,
            signature: sign(owner, { action: 'registrar', name: 'wallet.blast', owner: owner.address })
        });

        expect(response.status).toBe(200);
        expect(response.body.price).toBe(10);
        expect(blockchain.getBalance(owner.address)).toBe(before - 10);
        expect(response.body.burned).toBeGreaterThanOrEqual(10);
    });

    test('un dominio ya registrado no se puede repetir', async () => {
        const response = await request('POST', '/api/domains/register', {
            name: 'wallet.blast',
            owner: owner.address,
            signature: sign(owner, { action: 'registrar', name: 'wallet.blast', owner: owner.address })
        });

        expect(response.status).toBe(409);
    });

    test('una firma de otra cuenta se rechaza', async () => {
        const response = await request('POST', '/api/domains/register', {
            name: 'ajeno.blast',
            owner: owner.address,
            signature: sign(stranger, { action: 'registrar', name: 'ajeno.blast', owner: owner.address })
        });

        expect(response.status).toBe(401);
    });

    test('sin saldo no se registra', async () => {
        const response = await request('POST', '/api/domains/register', {
            name: 'pobre.blast',
            owner: buyer.address,
            signature: sign(buyer, { action: 'registrar', name: 'pobre.blast', owner: buyer.address })
        });

        expect(response.status).toBe(402);
    });

    test('resolver devuelve el dueño y los registros', async () => {
        const { body } = await request('GET', '/api/resolve/wallet.blast');

        expect(body.available).toBe(false);
        expect(body.address).toBe(owner.address);
        expect(body.records.ETH).toBe(owner.address);

        const free = await request('GET', '/api/resolve/libre.blast');
        expect(free.body.available).toBe(true);
        expect(free.body.address).toBeNull();
    });

    test('transferir cambia el dueño y solo el dueño puede', async () => {
        const forbidden = await request('POST', '/api/domains/transfer', {
            name: 'wallet.blast',
            owner: stranger.address,
            to: stranger.address,
            signature: sign(stranger, {
                action: 'transferir',
                name: 'wallet.blast',
                owner: stranger.address,
                extra: stranger.address.toLowerCase()
            })
        });
        expect(forbidden.status).toBe(403);

        const moved = await request('POST', '/api/domains/transfer', {
            name: 'wallet.blast',
            owner: owner.address,
            to: buyer.address,
            signature: sign(owner, {
                action: 'transferir',
                name: 'wallet.blast',
                owner: owner.address,
                extra: buyer.address.toLowerCase()
            })
        });

        expect(moved.status).toBe(200);
        expect(moved.body.domain.owner).toBe(buyer.address);
        expect((await request('GET', '/api/resolve/wallet.blast')).body.address).toBe(buyer.address);
    });

    test('los registros exigen ser dueño y un tipo válido', async () => {
        const badType = await request('POST', '/api/domains/records', {
            name: 'wallet.blast',
            owner: buyer.address,
            type: 'telefono',
            value: '123',
            signature: sign(buyer, {
                action: 'registro',
                name: 'wallet.blast',
                owner: buyer.address,
                extra: 'telefono=123'
            })
        });
        expect(badType.status).toBe(400);

        const url = 'https://blast.example';
        const ok = await request('POST', '/api/domains/records', {
            name: 'wallet.blast',
            owner: buyer.address,
            type: 'url',
            value: url,
            signature: sign(buyer, {
                action: 'registro',
                name: 'wallet.blast',
                owner: buyer.address,
                extra: `url=${url}`
            })
        });

        expect(ok.status).toBe(200);
        expect(ok.body.domain.records.url).toBe(url);
    });

    test('renovar extiende la fecha y cobra por año', async () => {
        blockchain.minePendingTransactions(buyer.address);
        blockchain.minePendingTransactions(buyer.address);
        blockchain.minePendingTransactions(buyer.address);

        const before = (await request('GET', '/api/domain/wallet.blast')).body;
        const response = await request('POST', '/api/domains/renew', {
            name: 'wallet.blast',
            owner: buyer.address,
            years: 2,
            signature: sign(buyer, {
                action: 'renovar',
                name: 'wallet.blast',
                owner: buyer.address,
                extra: '2'
            })
        });

        expect(response.status).toBe(200);
        expect(response.body.price).toBe(20);
        expect(new Date(response.body.domain.expirationDate) > new Date(before.expirationDate)).toBe(true);
    });
});
