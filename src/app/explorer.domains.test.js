const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const express = require('express');

const { Blockchain } = require('../blockchain');
const { DomainRegistry } = require('../domains/registry');
const { reserveSystemDomains } = require('../domains/reserved');
const { createExplorer } = require('./explorer');

let server;
let baseUrl;
let directorio;

function get(path) {
    return new Promise((resolve, reject) => {
        http.get(`${baseUrl}${path}`, (response) => {
            let data = '';
            response.on('data', chunk => { data += chunk; });
            response.on('end', () => resolve({ status: response.statusCode, body: data }));
        }).on('error', reject);
    });
}

const DUEÑO = '0xb8AE095350e8B141204b4bD61894be08EFed54fc';

beforeAll((done) => {
    directorio = fs.mkdtempSync(path.join(os.tmpdir(), 'blast-explorer-domains-'));
    const domainsFile = path.join(directorio, 'domains.json');

    reserveSystemDomains({ domainsFile, owner: DUEÑO });

    const registry = new DomainRegistry(domainsFile);
    registry.registerDomain('caducado.blast', DUEÑO);
    const viejo = registry.getDomainInfo('caducado.blast');
    viejo.expirationDate = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000).toISOString();
    registry.saveDomains();

    const blockchain = new Blockchain();
    blockchain.minePendingTransactions(DUEÑO);

    const app = express();
    app.use('/explorer', createExplorer(blockchain, {
        chainId: 8888,
        publicUrl: 'http://127.0.0.1',
        domains: () => new DomainRegistry(domainsFile)
    }));

    server = app.listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        done();
    });
});

afterAll((done) => {
    server.close(done);
    fs.rmSync(directorio, { recursive: true, force: true });
});

describe('Explorador: dominios', () => {
    test('la portada enlaza a la lista de dominios', async () => {
        const { body } = await get('/explorer');

        expect(body).toContain('/explorer/domains');
    });

    test('la lista muestra los dominios registrados', async () => {
        const { status, body } = await get('/explorer/domains');

        expect(status).toBe(200);
        expect(body).toContain('blastnetwork.blast');
        expect(body).toContain('blastwallet.blast');
        expect(body).toContain('caducado.blast');
    });

    test('marca como LIBRE el dominio caducado fuera de gracia', async () => {
        const { body } = await get('/explorer/domains');

        expect(body).toContain('LIBRE');
    });

    test('el detalle muestra dueño, caducidad y estado', async () => {
        const { status, body } = await get('/explorer/domain/blastnetwork.blast');

        expect(status).toBe(200);
        expect(body).toContain('blastnetwork.blast');
        expect(body).toContain(DUEÑO);
        expect(body).toContain('ACTIVO');
        expect(body).toContain('Expira');
    });

    test('un dominio que no existe responde 404 y muestra su precio', async () => {
        const { status, body } = await get('/explorer/domain/nuevo.blast');

        expect(status).toBe(404);
        expect(body).toContain('libre');
        expect(body).toContain('10');
    });

    test('sin registro configurado la lista queda vacía pero responde', async () => {
        const app = express();
        app.use('/explorer', createExplorer(new Blockchain(), { chainId: 8888 }));

        const otro = app.listen(0, '127.0.0.1');
        await new Promise((resolve) => otro.once('listening', resolve));
        const puerto = otro.address().port;

        const respuesta = await new Promise((resolve, reject) => {
            http.get(`http://127.0.0.1:${puerto}/explorer/domains`, (r) => {
                let data = '';
                r.on('data', c => { data += c; });
                r.on('end', () => resolve({ status: r.statusCode, body: data }));
            }).on('error', reject);
        });

        otro.close();

        expect(respuesta.status).toBe(200);
        expect(respuesta.body).toContain('Todavía no hay dominios');
    });
});
