const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { Blockchain, generateKeyPair, signTransaction } = require('../blockchain');
const { createAppApi } = require("./api");

function montar() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blast-ganancias-'));
    const previo = process.env.DOMAINS_FILE;

    // La API y el faucet leen esta variable: sin ella comparten el registro real
    // y los límites por IP de otras pruebas se arrastran.
    process.env.DOMAINS_FILE = path.join(dir, 'domains.json');

    const blockchain = new Blockchain();
    const app = express();
    app.set('trust proxy', true);
    app.use(express.json());
    app.use('/api', createAppApi({ blockchain }));

    const server = app.listen(0);
    const base = `http://127.0.0.1:${server.address().port}`;

    return {
        blockchain,
        server,
        base,
        dir,
        cerrar: () => {
            server.close();
            if (previo === undefined) delete process.env.DOMAINS_FILE;
            else process.env.DOMAINS_FILE = previo;
        }
    };
}

async function json(base, ruta) {
    const respuesta = await fetch(`${base}${ruta}`, { headers: { accept: 'application/json' } });
    return { status: respuesta.status, body: await respuesta.json() };
}

describe('ganancias y actividad de una cuenta', () => {
    let ctx;

    afterEach(() => ctx && ctx.cerrar());

    test('suma minería, transferencias recibidas y faucet; el saldo baja al gastar y las ganancias no', async () => {
        ctx = montar();
        const { blockchain, base } = ctx;
        const minero = generateKeyPair();
        const usuario = generateKeyPair();

        blockchain.minePendingTransactions(minero.address);

        const transferencia = {
            from: minero.address,
            to: usuario.address,
            amount: 5,
            nonce: 0,
            timestamp: Date.now(),
            data: '0x',
            publicKey: minero.publicKey
        };
        transferencia.signature = signTransaction(transferencia, minero.privateKey);
        blockchain.addTransaction(transferencia);
        blockchain.minePendingTransactions(minero.address);

        const faucet = await fetch(`${base}/api/faucet`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ address: usuario.address })
        });
        expect(faucet.ok).toBe(true);

        const ganancias = await json(base, `/api/earnings/${usuario.address}`);
        expect(ganancias.status).toBe(200);
        expect(ganancias.body.received).toBe(5);
        expect(ganancias.body.faucet).toBe(10);
        expect(ganancias.body.mined).toBe(0);
        expect(ganancias.body.total).toBe(15);
        expect(ganancias.body.available).toBe(15);

        // El usuario gasta: el saldo baja, las ganancias acumuladas no.
        const gasto = {
            from: usuario.address,
            to: minero.address,
            amount: 2,
            nonce: 0,
            timestamp: Date.now(),
            data: '0x',
            publicKey: usuario.publicKey
        };
        gasto.signature = signTransaction(gasto, usuario.privateKey);
        blockchain.addTransaction(gasto);
        blockchain.minePendingTransactions(minero.address);

        const despues = await json(base, `/api/earnings/${usuario.address}`);
        expect(despues.body.available).toBeCloseTo(12.98, 6); // 2 BLAST + 1 % de comisión
        expect(despues.body.total).toBe(15);
    });

    test('la actividad trae los movimientos con su hash y desde el más reciente', async () => {
        ctx = montar();
        const { blockchain, base } = ctx;
        const minero = generateKeyPair();

        blockchain.minePendingTransactions(minero.address);
        blockchain.minePendingTransactions(minero.address);

        const { body } = await json(base, `/api/activity/${minero.address}`);
        expect(body.movements.length).toBe(2);
        expect(body.movements[0].type).toBe('mineria');
        expect(body.movements[0].height).toBeGreaterThan(body.movements[1].height);
        expect(body.movements[0].hash).toMatch(/^[0-9a-f]{64}$/);
    });

    test('la actividad marca lo enviado y lo recibido', async () => {
        ctx = montar();
        const { blockchain, base } = ctx;
        const a = generateKeyPair();
        const b = generateKeyPair();

        blockchain.minePendingTransactions(a.address);

        const tx = {
            from: a.address, to: b.address, amount: 1, nonce: 0,
            timestamp: Date.now(), data: '0x', publicKey: a.publicKey
        };
        tx.signature = signTransaction(tx, a.privateKey);
        blockchain.addTransaction(tx);
        blockchain.minePendingTransactions(a.address);

        const deB = await json(base, `/api/activity/${b.address}`);
        expect(deB.body.movements.map(m => m.type)).toEqual(['recibido']);

        const deA = await json(base, `/api/activity/${a.address}`);
        expect(deA.body.movements.some(m => m.type === 'enviado')).toBe(true);
    });

    test('rechaza direcciones que no son direcciones', async () => {
        ctx = montar();
        expect((await json(ctx.base, '/api/earnings/no-es-direccion')).status).toBe(400);
        expect((await json(ctx.base, '/api/activity/no-es-direccion')).status).toBe(400);
        expect((await json(ctx.base, '/api/qr/no-es-direccion')).status).toBe(400);
    });

    test('devuelve el QR de una dirección como SVG', async () => {
        ctx = montar();
        const respuesta = await fetch(`${ctx.base}/api/qr/${'0x' + 'ab'.repeat(20)}`);
        expect(respuesta.status).toBe(200);
        expect(respuesta.headers.get('content-type')).toContain('image/svg+xml');
        expect(await respuesta.text()).toContain('<svg');
    });

    test('las ganancias se conservan al restaurar el snapshot', async () => {
        ctx = montar();
        const { blockchain } = ctx;
        const minero = generateKeyPair();

        blockchain.minePendingTransactions(minero.address);
        blockchain.minePendingTransactions(minero.address);

        const copia = new Blockchain();
        copia.restore(JSON.parse(JSON.stringify(blockchain.snapshot())));

        expect(copia.getEarnings(minero.address).mined).toBe(blockchain.getEarnings(minero.address).mined);
    });
});
