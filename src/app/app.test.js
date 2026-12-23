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

describe('control de minado en la app', () => {
    const secp256k1 = require('secp256k1');
    const { hashMessage } = require('../domains/auth');
    const { generateKeyPair } = require('../blockchain');

    function firmar(mensaje, privateKey) {
        const clave = Buffer.from(String(privateKey).replace(/^0x/, ''), 'hex');
        const firma = secp256k1.ecdsaSign(hashMessage(mensaje), clave);
        return '0x' + Buffer.from(firma.signature).toString('hex') + (firma.recid + 27).toString(16);
    }

    async function levantar(mining) {
        const app = express();
        app.use(express.json());
        app.use('/api', createAppApi({ blockchain, mining }));
        const extra = await new Promise((resolve) => {
            const s = app.listen(0, '127.0.0.1', () => resolve(s));
        });
        const url = `http://127.0.0.1:${extra.address().port}`;

        const pedir = (method, path, body, headers = {}) => new Promise((resolve, reject) => {
            const payload = body === undefined ? null : JSON.stringify(body);
            const req = http.request(`${url}${path}`, {
                method,
                headers: {
                    Accept: 'application/json',
                    ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
                    ...headers
                }
            }, (response) => {
                let data = '';
                response.on('data', chunk => { data += chunk; });
                response.on('end', () => resolve({ status: response.statusCode, body: JSON.parse(data) }));
            });
            req.on('error', reject);
            if (payload) req.write(payload);
            req.end();
        });

        return { pedir, cerrar: () => new Promise(r => extra.close(r)) };
    }

    function controlador(minero) {
        let activo = false;
        return {
            estado: () => ({ activo, minero, blockTime: 5, altura: 3, ultimoBloqueHace: 4, bloquesMinados: 0 }),
            alternar: (valor) => { activo = valor; }
        };
    }

    test('sin controlador de minado responde 503 en vez de romperse', async () => {
        const { status, body } = await get('/api/mining');
        expect(status).toBe(503);
        expect(body.error).toContain('minado');
    });

    test('sin firma no se puede parar el minado de nadie', async () => {
        const minero = generateKeyPair().address;
        const servidor = await levantar(controlador(minero));
        try {
            const { status, body } = await servidor.pedir('POST', '/api/mining', { activo: false });
            expect(status).toBe(401);
            expect(body.minero).toBe(minero.toLowerCase());
        } finally {
            await servidor.cerrar();
        }
    });

    test('la firma de otra cuenta no autoriza el cambio', async () => {
        const minero = generateKeyPair().address;
        const intruso = generateKeyPair();
        const servidor = await levantar(controlador(minero));
        try {
            const { body: estado } = await servidor.pedir('GET', '/api/mining');
            const firma = firmar(estado.mensajes.pausar, intruso.privateKey);
            const { status, body } = await servidor.pedir('POST', '/api/mining', { activo: false, firma });
            expect(status).toBe(403);
            expect(body.error).toContain('minero');
        } finally {
            await servidor.cerrar();
        }
    });

    test('el minero firma y el minado se pausa o se reanuda', async () => {
        const llave = generateKeyPair();
        const servidor = await levantar(controlador(llave.address));
        try {
            const { body: estado } = await servidor.pedir('GET', '/api/mining');

            const pausar = await servidor.pedir('POST', '/api/mining', {
                activo: false,
                firma: firmar(estado.mensajes.pausar, llave.privateKey)
            });
            expect(pausar.status).toBe(200);
            expect(pausar.body.activo).toBe(false);

            const reanudar = await servidor.pedir('POST', '/api/mining', {
                activo: true,
                firma: firmar(estado.mensajes.activar, llave.privateKey)
            });
            expect(reanudar.status).toBe(200);
            expect(reanudar.body.activo).toBe(true);
        } finally {
            await servidor.cerrar();
        }
    });

    test('el operador también puede con su token, sin firma', async () => {
        const servidor = await levantar(controlador(generateKeyPair().address));
        process.env.MINING_ADMIN_TOKEN = 'secreto-de-prueba';
        try {
            const { status, body } = await servidor.pedir('POST', '/api/mining', { activo: true }, { 'x-mining-token': 'secreto-de-prueba' });
            expect(status).toBe(200);
            expect(body.activo).toBe(true);

            const sinToken = await servidor.pedir('POST', '/api/mining', { activo: false });
            expect(sinToken.status).toBe(401);
        } finally {
            delete process.env.MINING_ADMIN_TOKEN;
            await servidor.cerrar();
        }
    });
});

describe('serie de minado', () => {
    const { generateKeyPair } = require('../blockchain');

    async function conCadena(bloques, minero) {
        const cadena = new Blockchain();
        for (let i = 0; i < bloques; i++) cadena.minePendingTransactions(minero);

        const app = express();
        app.use('/api', createAppApi({ blockchain: cadena }));
        const servidor = await new Promise((resolve) => {
            const s = app.listen(0, '127.0.0.1', () => resolve(s));
        });
        const url = `http://127.0.0.1:${servidor.address().port}`;

        return {
            cadena,
            pedir: (ruta) => new Promise((resolve, reject) => {
                http.get(`${url}${ruta}`, { headers: { Accept: 'application/json' } }, (response) => {
                    let data = '';
                    response.on('data', chunk => { data += chunk; });
                    response.on('end', () => resolve({ status: response.statusCode, body: JSON.parse(data) }));
                }).on('error', reject);
            }),
            cerrar: () => new Promise(r => servidor.close(r))
        };
    }

    test('devuelve un tramo por bucket, con huecos a cero', async () => {
        const minero = generateKeyPair().address;
        const { pedir, cerrar } = await conCadena(3, minero);

        try {
            const { status, body } = await pedir('/api/mining/series?bucket=10&buckets=6');
            expect(status).toBe(200);
            expect(body.serie).toHaveLength(6);
            expect(body.bucketSeconds).toBe(10);
            expect(body.ventana.bloques).toBe(3);
            expect(body.ventana.acunado).toBeCloseTo(36, 6);
            expect(body.red.altura).toBe(3);
            expect(body.cuenta).toBeNull();
        } finally {
            await cerrar();
        }
    });

    test('con una dirección añade lo que ha minado esa cuenta', async () => {
        const minero = generateKeyPair().address;
        const otro = generateKeyPair().address;
        const { pedir, cerrar } = await conCadena(4, minero);

        try {
            const { body } = await pedir(`/api/mining/series?bucket=10&buckets=6&address=${minero}`);
            expect(body.cuenta.address).toBe(minero.toLowerCase());
            expect(body.cuenta.minado).toBeCloseTo(48, 6);
            expect(body.cuenta.serie.reduce((total, tramo) => total + tramo.acunado, 0)).toBeCloseTo(48, 6);

            const ajeno = await pedir(`/api/mining/series?bucket=10&buckets=6&address=${otro}`);
            expect(ajeno.body.cuenta.minado).toBe(0);
        } finally {
            await cerrar();
        }
    });

    test('ajusta los límites pedidos y rechaza direcciones raras', async () => {
        const minero = generateKeyPair().address;
        const { pedir, cerrar } = await conCadena(2, minero);

        try {
            const corto = await pedir('/api/mining/series?bucket=1&buckets=1');
            expect(corto.body.bucketSeconds).toBe(5);
            expect(corto.body.serie).toHaveLength(5);

            const largo = await pedir('/api/mining/series?buckets=999');
            expect(largo.body.serie).toHaveLength(120);

            const malo = await pedir('/api/mining/series?address=0x1234');
            expect(malo.status).toBe(400);
        } finally {
            await cerrar();
        }
    });
});

describe('proyección de ganancia', () => {
    const { generateKeyPair } = require('../blockchain');

    test('estima día, mes, semestre y año con el halving incluido', async () => {
        const cadena = new Blockchain();
        cadena.minePendingTransactions(generateKeyPair().address);

        const app = express();
        app.use('/api', createAppApi({ blockchain: cadena }));
        const servidor = await new Promise((resolve) => {
            const s = app.listen(0, '127.0.0.1', () => resolve(s));
        });

        try {
            const url = `http://127.0.0.1:${servidor.address().port}/api/mining/series?buckets=5`;
            const { proyeccion } = await (await fetch(url)).json();

            // 17.280 bloques al día a 12 BLAST y sin halvings a la vista.
            expect(proyeccion.bloquesPorDia).toBe(17280);
            expect(proyeccion.blast.dia).toBe(207360);
            expect(proyeccion.blast.mes).toBe(6220800);
            expect(proyeccion.blast.semestre).toBe(37843200);

            // El año no puede pasar del tope de 42 M: el bloque de prueba ya emitió 12.
            expect(proyeccion.maxSupply).toBe(42_000_000);
            expect(proyeccion.blast.anio).toBe(42_000_000 - 12);
            expect(proyeccion.topeEnDias).toBeCloseTo(202.5, 1);
            expect(proyeccion.premioDespuesDelHalving).toBe(6);
            expect(proyeccion.halvingEnDias).toBeGreaterThan(360);
        } finally {
            await new Promise(resolve => servidor.close(resolve));
        }
    });
});
