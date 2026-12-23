const http = require('http');

const { app, server, blockchain } = require('./server');
const { generateKeyPair, signLegacyTransaction, CHAIN_ID } = require('../blockchain');

let baseUrl;

function rpc(method, params = []) {
    return new Promise((resolve, reject) => {
        const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method, params });
        const request = http.request(`${baseUrl}/`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
        }, (response) => {
            let data = '';
            response.on('data', chunk => { data += chunk; });
            response.on('end', () => {
                try {
                    resolve(JSON.parse(data));
                } catch (error) {
                    reject(new Error(`respuesta no JSON: ${data.slice(0, 80)}`));
                }
            });
        });
        request.on('error', reject);
        request.end(body);
    });
}

function getRaw(path) {
    return new Promise((resolve, reject) => {
        http.get(`${baseUrl}${path}`, (response) => {
            let data = '';
            response.on('data', chunk => { data += chunk; });
            response.on('end', () => resolve(data));
        }).on('error', reject);
    });
}

async function get(path) {
    return JSON.parse(await getRaw(path));
}

const wei = (blast) => BigInt(Math.round(blast * 1e6)) * 10n ** 12n;

beforeAll((done) => {
    server.listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        done();
    });
});

afterAll((done) => {
    server.close(done);
});

describe('RPC compatible con MetaMask', () => {
    test('identifica la red', async () => {
        expect((await rpc('eth_chainId')).result).toBe('0x' + CHAIN_ID.toString(16));
        expect((await rpc('net_version')).result).toBe(String(CHAIN_ID));
        expect((await rpc('web3_clientVersion')).result).toMatch(/BLAST/);
    });

    test('/health responde con altura y suministro', async () => {
        const health = await get('/health');
        expect(health.status).toBe('ok');
        expect(typeof health.blockNumber).toBe('number');
        expect(typeof health.supply).toBe('number');
    });

    test('/metrics expone el estado en formato Prometheus', async () => {
        const metrics = await getRaw('/metrics');
        expect(metrics).toMatch(/^# TYPE blast_block_height gauge$/m);
        expect(metrics).toMatch(/^blast_block_height \d+$/m);
        expect(metrics).toMatch(/^blast_supply_total [\d.]+$/m);
        expect(metrics).toMatch(/^blast_burned_total [\d.]+$/m);
        expect(metrics).toMatch(/^blast_difficulty \d+$/m);
    });

    test('una cuenta desconocida tiene saldo cero', async () => {
        const unknown = generateKeyPair().address;
        expect((await rpc('eth_getBalance', [unknown, 'latest'])).result).toBe('0x0');
        expect((await rpc('eth_getTransactionCount', [unknown, 'latest'])).result).toBe('0x0');
    });

    test('métodos de comisión y código', async () => {
        expect((await rpc('eth_gasPrice')).result).toBe('0x1');
        expect((await rpc('eth_maxPriorityFeePerGas')).result).toBe('0x1');
        expect((await rpc('eth_getCode', ['0x' + '11'.repeat(20), 'latest'])).result).toBe('0x');
        expect((await rpc('eth_syncing')).result).toBe(false);
    });

    test('un método inexistente devuelve -32601', async () => {
        const response = await rpc('eth_doesNotExist');
        expect(response.error.code).toBe(-32601);
    });
});

describe('envío y confirmación de transacciones', () => {
    const miner = generateKeyPair();
    const recipient = generateKeyPair().address;

    test('el minero recibe el reward de un bloque', async () => {
        await rpc('eth_submitWork', ['0x0', '0x' + '0'.repeat(64), '0x' + '0'.repeat(64), miner.address]);

        const balance = await rpc('eth_getBalance', [miner.address, 'latest']);
        expect(BigInt(balance.result)).toBe(wei(12));
    });

    test('eth_sendTransaction sin firma se rechaza', async () => {
        const response = await rpc('eth_sendTransaction', [{
            from: miner.address,
            to: recipient,
            value: '0xde0b6b3a7640000'
        }]);

        expect(response.error).toBeDefined();
        expect(response.error.message).toMatch(/firma/i);
    });

    test('una transacción cruda se acepta, se mina y deja recibo', async () => {
        const nonce = Number((await rpc('eth_getTransactionCount', [miner.address, 'latest'])).result);
        const raw = signLegacyTransaction({
            privateKey: miner.privateKey,
            nonce,
            to: recipient,
            value: 5n * 10n ** 18n,
            chainId: CHAIN_ID
        });

        const sent = await rpc('eth_sendRawTransaction', [raw]);
        expect(sent.error).toBeUndefined();
        expect(sent.result).toMatch(/^0x[0-9a-f]{64}$/);

        await rpc('eth_submitWork', ['0x0', '0x' + '0'.repeat(64), '0x' + '0'.repeat(64), miner.address]);

        const receipt = (await rpc('eth_getTransactionReceipt', [sent.result])).result;
        expect(receipt).not.toBeNull();
        expect(receipt.status).toBe('0x1');
        expect(receipt.from).toBe(miner.address);
        expect(receipt.to).toBe(recipient);

        const balance = await rpc('eth_getBalance', [recipient, 'latest']);
        expect(BigInt(balance.result)).toBe(wei(5));
    });

    test('rechaza una transacción firmada para otra red', async () => {
        const raw = signLegacyTransaction({
            privateKey: miner.privateKey,
            nonce: 99,
            to: recipient,
            value: 1n,
            chainId: 1
        });

        const response = await rpc('eth_sendRawTransaction', [raw]);
        expect(response.error.message).toMatch(/chainId/);
    });

    test('rechaza bytes que no son una transacción', async () => {
        const response = await rpc('eth_sendRawTransaction', ['0xdeadbeef']);
        expect(response.error).toBeDefined();
    });

    test('eth_getBlockByNumber acepta las etiquetas latest y earliest', async () => {
        const height = Number((await rpc('eth_blockNumber')).result);

        const latest = (await rpc('eth_getBlockByNumber', ['latest', false])).result;
        expect(latest).not.toBeNull();
        expect(Number(latest.number)).toBe(height);

        const earliest = (await rpc('eth_getBlockByNumber', ['earliest', false])).result;
        expect(earliest.number).toBe('0x0');

        const byHex = (await rpc('eth_getBlockByNumber', [latest.number, false])).result;
        expect(byHex.hash).toBe(latest.hash);

        expect((await rpc('eth_getBlockByNumber', ['0xffffff', false])).result).toBeNull();
    });

    test('el bloque devuelve hashes o transacciones según el flag', async () => {
        const hashOnly = (await rpc('eth_getBlockByNumber', ['latest', false])).result;
        const full = (await rpc('eth_getBlockByNumber', ['latest', true])).result;

        hashOnly.transactions.forEach(tx => expect(typeof tx).toBe('string'));
        full.transactions.forEach(tx => {
            expect(tx.hash).toMatch(/^0x[0-9a-f]{64}$/);
            expect(tx.blockHash).toBe(full.hash);
            expect(tx.value).toMatch(/^0x/);
        });
    });

    test('eth_getTransactionByHash devuelve la transacción minada', async () => {
        const block = (await rpc('eth_getBlockByNumber', ['latest', true])).result;
        const tx = block.transactions[0];

        const found = (await rpc('eth_getTransactionByHash', [tx.hash])).result;
        expect(found.hash).toBe(tx.hash);
        expect(found.blockNumber).toBe(block.number);
        expect(found.from).toBe(tx.from);

        expect((await rpc('eth_getTransactionByHash', ['0x' + 'ab'.repeat(32)])).result).toBeNull();
    });

    test('el estado de la cadena sigue siendo válido tras todo esto', () => {
        expect(blockchain.isValidChain()).toBe(true);
    });
});

describe('límite de peticiones', () => {
    function getHtml(path) {
        return new Promise((resolve, reject) => {
            http.get(`${baseUrl}${path}`, { headers: { Accept: 'text/html' } }, (response) => {
                let data = '';
                response.on('data', chunk => { data += chunk; });
                response.on('end', () => resolve({ status: response.statusCode, body: data }));
            }).on('error', reject);
        });
    }

    test('la web no se limita por muchas visitas', async () => {
        for (let i = 0; i < 130; i += 1) {
            const { status, body } = await getHtml('/');
            expect(status).toBe(200);
            expect(body).toContain('<!DOCTYPE html>');
            expect(body).not.toContain('Too many requests');
        }
    }, 60000);

    test('los ficheros de la app tampoco se limitan', async () => {
        for (let i = 0; i < 120; i += 1) {
            const script = await getRaw('/app.js');
            expect(script).toContain('CHAIN_ID');
        }
    }, 60000);

    test('la api aguanta el sondeo de varias pestañas', async () => {
        for (let i = 0; i < 90; i += 1) {
            const config = await get('/api/config');
            expect(config.feeRate).toBeGreaterThan(0);
        }
    }, 60000);
});

describe('app servida', () => {
    function pagina() {
        return new Promise((resolve, reject) => {
            http.get(`${baseUrl}/`, { headers: { Accept: 'text/html' } }, (response) => {
                let data = '';
                response.on('data', chunk => { data += chunk; });
                response.on('end', () => resolve(data));
            }).on('error', reject);
        });
    }

    test('la cartera trae el botón de minado y el manual', async () => {
        const html = await pagina();
        expect(html).toContain('btn-mining-toggle');
        expect(html).toContain('mining-badge');
        expect(html).toContain('Activa o pausa el minado');
    });

    test('la pestaña de minado trae los gráficos', async () => {
        const html = await pagina();
        expect(html).toContain('view-minado');
        expect(html).toContain('chart-minado');
        expect(html).toContain('Movimiento de acuñación');
    });

    test('la cartera trae el manual rápido y el modo consulta', async () => {
        const html = await pagina();
        expect(html).toContain('id="manual-rapido"');
        expect(html).toContain('Manual rápido');
        expect(html).toContain('id="manual-form"');
        expect(html).toContain('Usar una dirección sin conectar');
    });
});

describe('botón de minado', () => {
    const secp256k1 = require('secp256k1');
    const { hashMessage } = require('../domains/auth');
    const { generateKeyPair } = require('../blockchain');

    function firmar(mensaje, privateKey) {
        const clave = Buffer.from(String(privateKey).replace(/^0x/, ''), 'hex');
        const firma = secp256k1.ecdsaSign(hashMessage(mensaje), clave);
        return '0x' + Buffer.from(firma.signature).toString('hex') + (firma.recid + 27).toString(16);
    }

    function json(method, path, body, headers = {}) {
        const payload = body === undefined ? null : JSON.stringify(body);
        return new Promise((resolve, reject) => {
            const request = http.request(`${baseUrl}${path}`, {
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
            request.on('error', reject);
            if (payload) request.write(payload);
            request.end();
        });
    }

    test('el estado del minado dice si está activo y a quién paga', async () => {
        const { status, body } = await json('GET', '/api/mining');
        expect(status).toBe(200);
        expect(typeof body.activo).toBe('boolean');
        expect(body.blockTime).toBe(5);
        expect(body.reward).toBeGreaterThan(0);
        expect(body.mensajes.activar).toContain('accion: minado');
        expect(body.mensajes.pausar).toContain('pausar');
    });

    test('sin firma responde 401 y no cambia nada', async () => {
        const { status, body } = await json('POST', '/api/mining', { activo: false });
        expect(status).toBe(401);
        expect(body.minero).toMatch(/^0x[0-9a-f]{40}$/);
    });

    test('la firma de una cuenta ajena responde 403', async () => {
        const { body: estado } = await json('GET', '/api/mining');
        const intruso = generateKeyPair();
        const { status } = await json('POST', '/api/mining', {
            activo: !estado.activo,
            firma: firmar(estado.mensajes[estado.activo ? 'pausar' : 'activar'], intruso.privateKey)
        });
        expect(status).toBe(403);
    });

    test('rechaza un valor que no es booleano', async () => {
        const { status, body } = await json('POST', '/api/mining', { activo: 'sí' });
        expect(status).toBe(400);
        expect(body.error).toContain('activo');
    });

    test('con el token del operador se apaga y se enciende', async () => {
        process.env.MINING_ADMIN_TOKEN = 'token-de-prueba';
        try {
            const apagado = await json('POST', '/api/mining', { activo: false }, { 'x-mining-token': 'token-de-prueba' });
            expect(apagado.status).toBe(200);
            expect(apagado.body.activo).toBe(false);

            const encendido = await json('POST', '/api/mining', { activo: true }, { 'x-mining-token': 'token-de-prueba' });
            expect(encendido.body.activo).toBe(true);
        } finally {
            delete process.env.MINING_ADMIN_TOKEN;
        }
    });
});

describe('indexación y rastreadores', () => {
    function pedir(path, headers) {
        return new Promise((resolve, reject) => {
            http.get(`${baseUrl}${path}`, { headers }, (response) => {
                let data = '';
                response.on('data', chunk => { data += chunk; });
                response.on('end', () => resolve({
                    status: response.statusCode,
                    tipo: response.headers['content-type'] || '',
                    body: data
                }));
            }).on('error', reject);
        });
    }

    test('un rastreador que pide */* recibe el HTML con sus og:', async () => {
        const { status, tipo, body } = await pedir('/', {
            Accept: '*/*',
            'User-Agent': 'Twitterbot/1.0'
        });

        expect(status).toBe(200);
        expect(tipo).toContain('text/html');
        expect(body).toContain('<meta property="og:image"');
        expect(body).toContain('blast-network.vip/og-image.png');
    });

    test('quien pide JSON de forma explícita recibe la ficha', async () => {
        const { tipo, body } = await pedir('/', { Accept: 'application/json' });
        const ficha = JSON.parse(body);

        expect(tipo).toContain('application/json');
        expect(ficha.chainId).toBe(CHAIN_ID);
        expect(ficha.name).toBe('BLAST Network');
    });

    test('robots.txt anuncia el sitemap', async () => {
        const { status, body } = await pedir('/robots.txt', { Accept: '*/*' });

        expect(status).toBe(200);
        expect(body).toContain('Sitemap: https://blast-network.vip/sitemap.xml');
        expect(body).toContain('Disallow: /api/');
    });

    test('sitemap.xml lista las páginas públicas', async () => {
        const { status, tipo, body } = await pedir('/sitemap.xml', { Accept: '*/*' });

        expect(status).toBe(200);
        expect(tipo).toContain('xml');
        expect(body).toContain('<loc>https://blast-network.vip/</loc>');
        expect(body).toContain('https://blast-network.vip/explorer</loc>');
    });
});
