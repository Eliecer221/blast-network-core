const http = require('http');
const os = require('os');
const path = require('path');
const express = require('express');

const { Blockchain } = require('../blockchain');
const { createAppApi } = require('./api');

let server;
let baseUrl;
let blockchain;

function get(path) {
    return new Promise((resolve, reject) => {
        http.get(`${baseUrl}${path}`, (response) => {
            let data = '';
            response.on('data', chunk => { data += chunk; });
            response.on('end', () => {
                resolve({ status: response.statusCode, body: JSON.parse(data) });
            });
        }).on('error', reject);
    });
}

function getHtml(path) {
    return new Promise((resolve, reject) => {
        http.get(`${baseUrl}${path}`, { headers: { Accept: 'text/html' } }, (response) => {
            let data = '';
            response.on('data', chunk => { data += chunk; });
            response.on('end', () => resolve({ status: response.statusCode, body: data }));
        }).on('error', reject);
    });
}

beforeAll((done) => {
    process.env.DOMAINS_FILE = path.join(os.tmpdir(), `blast-domains-${process.pid}.json`);
    blockchain = new Blockchain();
    blockchain.minePendingTransactions('0x' + '11'.repeat(20));
    blockchain.minePendingTransactions('0x' + '11'.repeat(20));

    const app = express();
    app.use('/api', createAppApi({ blockchain }));
    server = app.listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        done();
    });
});

afterAll((done) => {
    server.close(done);
});

describe('API de la app', () => {
    test('/status devuelve una página legible al navegador y JSON a las herramientas', async () => {
        const html = await getHtml('/api/status');
        expect(html.status).toBe(200);
        expect(html.body).toContain('BLAST Network');
        expect(html.body).toContain('Para añadir la red en MetaMask');

        const json = await get('/api/status');
        expect(json.body.chainId).toBe(8888);
    });

    test('/status devuelve el estado de la cadena', async () => {
        const { status, body } = await get('/api/status');

        expect(status).toBe(200);
        expect(body.chainId).toBe(8888);
        expect(body.height).toBe(2);
        expect(body.supply).toBe(24);
        expect(body.reward).toBe(12);
        expect(body.blockTime).toBe(5);
        expect(body.nextHalving).toBe(6307200);
        expect(body.domains).toBe(0);
    });

    test('/blocks devuelve los más recientes primero', async () => {
        const { body } = await get('/api/blocks?limit=2');

        expect(body).toHaveLength(2);
        expect(body[0].height).toBe(2);
        expect(body[1].height).toBe(1);
        expect(body[0].hash).toMatch(/^[0-9a-f]{64}$/);
        expect(body[0].miner).toBe('0x' + '11'.repeat(20));
    });

    test('/blocks respeta el límite pedido', async () => {
        const { body } = await get('/api/blocks?limit=1');
        expect(body).toHaveLength(1);
    });

    test('un dominio libre aparece disponible', async () => {
        const { body } = await get('/api/domain/blast-network.blast');

        expect(body.name).toBe('blast-network.blast');
        expect(body.available).toBe(true);
    });

    test('acepta el nombre sin el sufijo .blast', async () => {
        const { body } = await get('/api/domain/otro');
        expect(body.name).toBe('otro.blast');
    });

    test('una dirección válida devuelve saldo y nonce', async () => {
        const address = '0x' + '11'.repeat(20);
        const { status, body } = await get(`/api/address/${address}`);

        expect(status).toBe(200);
        expect(body.balance).toBe(24);
        expect(body.nonce).toBe(0);
    });

    test('una dirección inválida devuelve 400', async () => {
        const { status, body } = await get('/api/address/0x1234');
        expect(status).toBe(400);
        expect(body.error).toMatch(/dirección/i);
    });

    test('/config expone los parámetros de la red', async () => {
        const { body } = await get('/api/config');

        expect(body.chainId).toBe(8888);
        expect(body.feeRate).toBe(0.01);
        expect(body.burnShare).toBe(0.5);
    });
});
