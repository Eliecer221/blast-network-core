const fs = require('fs');
const path = require('path');
const express = require('express');
const rateLimit = require('express-rate-limit');
const QRCode = require('qrcode');

const { renderPage } = require('./explorer');
const { describeStorage } = require('../rpc/storage');
const { isValidAddress, TOKENOMICS, CHAIN_ID } = require('../blockchain');
const { cotizarRetiro } = require('./withdraw');
const { DomainRegistry } = require('../domains/registry');
const { verifyOwner, recoverSigner } = require('../domains/auth');
const { createFaucet } = require('./faucet');

// API de la app: lee del mismo proceso, sin saltos HTTP al RPC.
function createAppApi({ blockchain, mining, peers }) {
    const contarPeers = typeof peers === 'function' ? peers : () => 0;
    const router = express.Router();

    const domainsFile = process.env.DOMAINS_FILE || path.join(__dirname, '../../data/domains.json');
    const faucet = createFaucet({ domainsFile, blockchain });
    let registry = null;
    let loadedAt = -1;

    // El registro vive en disco: se recarga cuando cambia para no servir una
    // lista vieja si los dominios se registraron desde otro proceso.
    function domains() {
        try {
            const stamp = fs.existsSync(domainsFile) ? fs.statSync(domainsFile).mtimeMs : 0;
            if (!registry || stamp !== loadedAt) {
                registry = new DomainRegistry(domainsFile);
                loadedAt = stamp;
            }
        } catch (error) {
            registry = registry || null;
        }
        return registry;
    }

    function storageLabel() {
        const storage = describeStorage(process.env.CHAIN_FILE);

        if (storage.mode === 'memory') return 'en memoria: se pierde al reiniciar';
        return `${storage.path} · ${storage.mount ? 'sobre un montaje' : 'dentro del contenedor'}`;
    }

    function domainList() {
        const instance = domains();
        if (!instance) return [];
        try {
            return instance.getAllDomains();
        } catch (error) {
            return [];
        }
    }

    router.get('/status', (req, res) => {
        const info = blockchain.getTokenomics();
        const height = blockchain.getHeight();

        const status = {
            chainId: info.chainId,
            height,
            supply: info.totalSupply,
            maxSupply: info.maxSupply,
            remainingSupply: info.remainingSupply,
            emitted: info.totalEmitted,
            burned: info.totalBurned,
            difficulty: blockchain.difficulty,
            reward: info.nextBlockReward,
            blockTime: info.blockTime,
            halvingInterval: info.halvingInterval,
            nextHalving: Math.ceil((height + 1) / info.halvingInterval) * info.halvingInterval,
            pending: blockchain.pendingTransactions.length,
            domains: domainList().length,
            uptime: Math.floor(process.uptime()),
            peers: contarPeers()
        };

        if ((req.get('accept') || '').includes('text/html')) {
            const origin = `${req.protocol}://${req.get('host')}`;
            const row = (label, value) => `<dt>${label}</dt><dd>${value}</dd>`;

            return res.type('html').send(renderPage('Estado de la red', `
                <h1>BLAST Network</h1>
                <div class="card">
                  <dl>
                    ${row('Chain ID', status.chainId)}
                    ${row('Altura', status.height)}
                    ${row('Suministro', status.supply.toLocaleString('es-ES') + ' BLAST')}
                    ${row('Dificultad', status.difficulty)}
                    ${row('Bloque', status.blockTime + ' s')}
                    ${row('En memoria', status.pending + ' pendientes')}
                    ${row('Activa desde', Math.floor(status.uptime / 60) + ' min')}
                    ${row('Datos', storageLabel())}
                  </dl>
                </div>
                <div class="card">
                  <h1>Para añadir la red en MetaMask</h1>
                  <dl>
                    ${row('Nombre', 'BLAST Network')}
                    ${row('RPC', origin)}
                    ${row('Chain ID', status.chainId)}
                    ${row('Símbolo', 'BLAST')}
                    ${row('Explorador', `<a href="${origin}/explorer">${origin}/explorer</a>`)}
                  </dl>
                </div>`));
        }

        res.json(status);
    });

    router.get('/blocks', (req, res) => {
        const limit = Math.min(Math.max(Number(req.query.limit) || 8, 1), 50);
        const chain = blockchain.chain;
        const blocks = [];

        for (let i = chain.length - 1; i >= 0 && blocks.length < limit; i--) {
            const block = chain[i];
            blocks.push({
                height: blockchain.baseHeight + i,
                hash: block.hash,
                timestamp: block.timestamp,
                transactions: block.transactions.length,
                miner: block.miner,
                difficulty: block.difficulty
            });
        }

        res.json(blocks);
    });

    router.get('/domains', (req, res) => {
        const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
        res.json(domainList().slice(0, limit));
    });

    router.get('/domain/:name', (req, res) => {
        const name = String(req.params.name).toLowerCase().replace(/\.blast$/, '');
        const instance = domains();

        if (!instance) return res.json({ name: `${name}.blast`, available: true });

        try {
            const price = instance.getDomainPrice(`${name}.blast`);
            const info = instance.getDomainInfo(`${name}.blast`);
            if (!info) return res.json({ name: `${name}.blast`, available: true, price });

            const expired = instance.isExpired(info);
            const releasable = instance.isReleasable(info);

            return res.json({
                name: `${name}.blast`,
                available: releasable,
                price,
                expired,
                releasable,
                releaseDate: instance.getReleaseDate(info).toISOString(),
                ...info
            });
        } catch (error) {
            return res.json({ name: `${name}.blast`, available: true, price: 10 });
        }
    });

    const DOMAIN_NAME = /^[a-z0-9]{1,63}\.blast$/;
    const RECORD_TYPES = ['ETH', 'BTC', 'LTC', 'email', 'url', 'avatar'];

    function domainError(res, status, message) {
        return res.status(status).json({ error: message });
    }

    function checkSignature(req, res, action, extra) {
        const { name, owner, signature } = req.body || {};

        if (!DOMAIN_NAME.test(String(name || '').toLowerCase())) {
            domainError(res, 400, 'El dominio debe ser alfanumérico y terminar en .blast');
            return null;
        }
        if (!isValidAddress(owner)) {
            domainError(res, 400, 'Dirección de dueño no válida');
            return null;
        }

        try {
            verifyOwner({ action, name, owner, extra, chainId: CHAIN_ID, signature });
        } catch (error) {
            domainError(res, 401, error.message);
            return null;
        }

        return { name: String(name).toLowerCase(), owner };
    }

    router.post('/domains/register', (req, res) => {
        const request = checkSignature(req, res, 'registrar');
        if (!request) return;

        const instance = domains();
        const price = instance.getDomainPrice(request.name);
        const balance = blockchain.getBalance(request.owner);

        if (balance < price) {
            return domainError(res, 402, `Necesitas ${price} BLAST y tienes ${balance}`);
        }

        try {
            const domain = instance.registerDomain(request.name, request.owner);
            blockchain.burn(request.owner, price);

            res.json({ domain, price, burned: blockchain.getTotalBurned() });
        } catch (error) {
            domainError(res, 409, error.message);
        }
    });

    router.post('/domains/renew', (req, res) => {
        const years = Math.min(Math.max(parseInt(req.body && req.body.years, 10) || 1, 1), 10);
        const request = checkSignature(req, res, 'renovar', String(years));
        if (!request) return;

        const instance = domains();
        const price = instance.getDomainPrice(request.name) * years;

        if (blockchain.getBalance(request.owner) < price) {
            return domainError(res, 402, `Renovar ${years} año(s) cuesta ${price} BLAST`);
        }

        try {
            const domain = instance.renewDomain(request.name, years);
            blockchain.burn(request.owner, price);

            res.json({ domain, price, years });
        } catch (error) {
            domainError(res, 409, error.message);
        }
    });

    router.post('/domains/transfer', (req, res) => {
        const to = String((req.body && req.body.to) || '');

        if (!isValidAddress(to)) {
            return domainError(res, 400, 'Dirección de destino no válida');
        }

        const request = checkSignature(req, res, 'transferir', to.toLowerCase());
        if (!request) return;

        const instance = domains();
        const current = instance.getDomainInfo(request.name);

        if (!current) {
            return domainError(res, 404, 'El dominio no existe');
        }
        if (current.owner.toLowerCase() !== request.owner.toLowerCase()) {
            return domainError(res, 403, 'Solo el dueño puede transferir el dominio');
        }

        try {
            res.json({ domain: instance.transferDomain(request.name, to) });
        } catch (error) {
            domainError(res, 409, error.message);
        }
    });

    router.post('/domains/records', (req, res) => {
        const type = String((req.body && req.body.type) || '');
        const value = String((req.body && req.body.value) || '');

        if (!RECORD_TYPES.includes(type)) {
            return domainError(res, 400, `Registro no válido. Usa: ${RECORD_TYPES.join(', ')}`);
        }

        const request = checkSignature(req, res, 'registro', `${type}=${value}`);
        if (!request) return;

        const instance = domains();
        const current = instance.getDomainInfo(request.name);

        if (!current) {
            return domainError(res, 404, 'El dominio no existe');
        }
        if (current.owner.toLowerCase() !== request.owner.toLowerCase()) {
            return domainError(res, 403, 'Solo el dueño puede cambiar los registros');
        }

        try {
            res.json({ domain: instance.setDomainRecord(request.name, type, value) });
        } catch (error) {
            domainError(res, 409, error.message);
        }
    });

    router.get('/resolve/:name', (req, res) => {
        const name = String(req.params.name || '').toLowerCase();
        const instance = domains();
        const info = instance ? instance.getDomainInfo(name) : null;

        if (!info) {
            return res.json({ name, available: true, address: null });
        }

        res.json({
            name,
            available: false,
            address: info.owner,
            records: info.records || {},
            expires: info.expirationDate
        });
    });

    router.get('/address/:address', (req, res) => {
        const { address } = req.params;
        if (!isValidAddress(address)) {
            return res.status(400).json({ error: 'dirección no válida' });
        }

        res.json({
            address,
            balance: blockchain.getBalance(address),
            nonce: blockchain.getTransactionCount(address)
        });
    });

    // Ganancias de una cuenta: lo que ha entrado (transferencias y minería) y lo
    // que le dio el faucet, más lo que tiene disponible para retirar.
    router.get('/earnings/:address', (req, res) => {
        const address = String(req.params.address || '').toLowerCase();

        if (!isValidAddress(address)) {
            return domainError(res, 400, 'Dirección no válida');
        }

        const { received, mined } = blockchain.getEarnings(address);
        const delFaucet = faucet.grantsFor(address).reduce((total, g) => total + Number(g.amount || 0), 0);

        res.json({
            address,
            received,
            mined,
            faucet: delFaucet,
            total: received + mined + delFaucet,
            available: blockchain.getBalance(address)
        });
    });

    router.get('/activity/:address', (req, res) => {
        const address = String(req.params.address || '').toLowerCase();

        if (!isValidAddress(address)) {
            return domainError(res, 400, 'Dirección no válida');
        }

        const limite = Math.min(Math.max(Number(req.query.limit) || 20, 1), 100);

        const movimientos = blockchain.getActivity(address, limite);

        const delFaucet = faucet.grantsFor(address).slice(-limite).map((g) => ({
            type: 'faucet',
            direction: 'in',
            from: null,
            to: address,
            amount: Number(g.amount) || 0,
            height: null,
            timestamp: new Date(g.at).getTime()
        }));

        const todo = movimientos.concat(delFaucet)
            .sort((a, b) => Number(b.timestamp) - Number(a.timestamp))
            .slice(0, limite);

        res.json({ address, movements: todo });
    });

    // QR de una dirección para la pantalla de recibir.
    router.get('/qr/:address', async (req, res) => {
        const address = String(req.params.address || '').toLowerCase();

        if (!isValidAddress(address)) {
            return domainError(res, 400, 'Dirección no válida');
        }

        try {
            const svg = await QRCode.toString(address, { type: 'svg', margin: 1, width: 240 });
            res.type('image/svg+xml').set('Cache-Control', 'public, max-age=86400').send(svg);
        } catch (error) {
            domainError(res, 500, 'No se pudo generar el QR');
        }
    });

    router.get('/faucet', (req, res) => {
        const address = String(req.query.address || '').toLowerCase();
        res.json(faucet.status(isValidAddress(address) ? address : null));
    });

    router.post('/faucet', (req, res) => {
        const address = String((req.body && req.body.address) || '').toLowerCase();

        if (!isValidAddress(address)) {
            return domainError(res, 400, 'Dirección no válida');
        }

        const result = faucet.drip({ address, ip: req.ip });

        if (!result.ok) {
            return res.status(result.status).json({ error: result.error });
        }

        res.json({
            address,
            amount: result.amount,
            balance: result.balance,
            remainingToday: result.remainingToday
        });
    });

    // Serie de acuñación para la pantalla de minado. Se agrupa la cadena que el
    // nodo conserva en tramos y los huecos se rellenan con ceros: así la gráfica
    // enseña también los parones del minero.
    // Lo que se acuña en los próximos N bloques, contando los halvings: se salta
    // era a era en vez de bloque a bloque para no recorrer millones de índices.
    function acunarEnBloques(altura, bloques, tokenomia, disponible) {
        const hasta = altura + bloques;
        let suma = 0;
        let indice = altura + 1;
        let restante = disponible;

        while (indice <= hasta && restante > 0) {
            const era = Math.floor(indice / tokenomia.halvingInterval);
            const premio = Math.max(tokenomia.initialReward / Math.pow(2, era), tokenomia.tailReward);
            const finEra = Math.min(hasta, (era + 1) * tokenomia.halvingInterval);
            const acunado = Math.min((finEra - indice + 1) * premio, restante);

            suma += acunado;
            restante -= acunado;
            indice = finEra + 1;
        }

        return suma;
    }

    // Cuántos bloques hacen falta para agotar lo que queda del tope.
    function bloquesHastaElTope(altura, tokenomia, disponible) {
        let restante = disponible;
        let indice = altura + 1;
        let bloques = 0;

        while (restante > 0 && bloques < 100_000_000) {
            const era = Math.floor(indice / tokenomia.halvingInterval);
            const premio = Math.max(tokenomia.initialReward / Math.pow(2, era), tokenomia.tailReward);
            const finEra = (era + 1) * tokenomia.halvingInterval;
            const capacidad = finEra - indice;
            const necesarios = Math.ceil(restante / premio);

            if (necesarios <= capacidad) {
                bloques += necesarios;
                restante = 0;
            } else {
                bloques += capacidad;
                restante -= capacidad * premio;
            }

            indice = finEra;
        }

        return bloques;
    }

    function proyeccionMinado(altura, tokenomia) {
        const bloquesDia = Math.round(86400 / tokenomia.blockTime);
        const horizontes = {
            dia: bloquesDia,
            mes: bloquesDia * 30,
            semestre: Math.round(bloquesDia * 182.5),
            anio: bloquesDia * 365
        };

        const disponible = Math.max(0, tokenomia.maxSupply - tokenomia.totalEmitted);
        const blast = {};
        for (const [nombre, bloques] of Object.entries(horizontes)) {
            blast[nombre] = Number(acunarEnBloques(altura, bloques, tokenomia, disponible).toFixed(6));
        }

        const bloquesHastaHalving = Math.max(0, tokenomia.halvingInterval - altura);
        const bloquesTope = bloquesHastaElTope(altura, tokenomia, disponible);

        return {
            bloques: horizontes,
            blast,
            bloquesPorDia: bloquesDia,
            bloquesHastaHalving,
            halvingEnDias: Number((bloquesHastaHalving * tokenomia.blockTime / 86400).toFixed(1)),
            premioDespuesDelHalving: Math.max(tokenomia.initialReward / 2, tokenomia.tailReward),
            maxSupply: tokenomia.maxSupply,
            suministroRestante: disponible,
            topeEnBloques: bloquesTope,
            topeEnDias: Number((bloquesTope * tokenomia.blockTime / 86400).toFixed(1))
        };
    }

    function serieMinado({ bucketSeconds, limite, direccion }) {
        const bucketMs = bucketSeconds * 1000;
        const cadena = blockchain.chain;
        const ultimo = cadena[cadena.length - 1];
        const ultimoTramo = Math.floor((ultimo ? ultimo.timestamp : Date.now()) / bucketMs);
        const primeroTramo = ultimoTramo - limite + 1;

        const tramos = new Map();
        const tramosCuenta = new Map();
        let desdeBloque = null;
        let hastaBloque = null;

        for (let i = cadena.length - 1; i >= 1; i--) {
            const bloque = cadena[i];
            if (!bloque || !Number.isFinite(Number(bloque.timestamp))) continue;

            const indice = Math.floor(Number(bloque.timestamp) / bucketMs);
            if (indice < primeroTramo) break;
            if (indice > ultimoTramo) continue;

            hastaBloque = hastaBloque ?? bloque.index;
            desdeBloque = bloque.index;

            const acunado = (bloque.transactions || [])
                .filter(tx => tx.isReward)
                .reduce((total, tx) => total + (Number(tx.amount) || 0), 0);

            const tramo = tramos.get(indice) || { bloques: 0, acunado: 0 };
            tramo.bloques += 1;
            tramo.acunado += acunado;
            tramos.set(indice, tramo);

            if (direccion && String(bloque.miner || '').toLowerCase() === direccion) {
                const propio = tramosCuenta.get(indice) || { bloques: 0, acunado: 0 };
                propio.bloques += 1;
                propio.acunado += acunado;
                tramosCuenta.set(indice, propio);
            }
        }

        const rellenar = (mapa) => {
            const serie = [];
            for (let indice = primeroTramo; indice <= ultimoTramo; indice++) {
                const tramo = mapa.get(indice) || { bloques: 0, acunado: 0 };
                serie.push({ desde: indice * bucketMs, bloques: tramo.bloques, acunado: Number(tramo.acunado.toFixed(6)) });
            }
            return serie;
        };

        const serie = rellenar(tramos);
        const suma = serie.reduce((total, tramo) => ({
            bloques: total.bloques + tramo.bloques,
            acunado: total.acunado + tramo.acunado
        }), { bloques: 0, acunado: 0 });

        const respuesta = {
            bucketSeconds,
            desde: primeroTramo * bucketMs,
            hasta: ultimoTramo * bucketMs,
            serie,
            ventana: {
                bloques: suma.bloques,
                acunado: Number(suma.acunado.toFixed(6)),
                bloquesPorMinuto: Number((suma.bloques / (bucketSeconds * limite / 60)).toFixed(2))
            },
            red: {
                altura: blockchain.getHeight(),
                emitido: blockchain.getTotalEmitted(),
                quemado: blockchain.getTotalBurned(),
                suministro: blockchain.getTotalSupply(),
                reward: blockchain.getTokenomics().nextBlockReward,
                bloqueCada: blockchain.getTokenomics().blockTime,
                bloquesRetenidos: cadena.length,
                desdeBloque,
                hastaBloque,
                minero: mining ? mining.estado().minero : null
            },
            proyeccion: proyeccionMinado(blockchain.getHeight(), blockchain.getTokenomics()),
            cuenta: direccion
                ? {
                    address: direccion,
                    minado: blockchain.getEarnings(direccion).mined,
                    serie: rellenar(tramosCuenta)
                }
                : null
        };

        return respuesta;
    }

    router.get('/mining/series', (req, res) => {
        const pedido = Number(req.query.bucket);
        const bucketSeconds = Number.isFinite(pedido) ? Math.min(3600, Math.max(5, Math.round(pedido))) : 60;

        const pedidas = Number(req.query.buckets);
        const limite = Number.isFinite(pedidas) ? Math.min(120, Math.max(5, Math.round(pedidas))) : 30;

        const direccion = String(req.query.address || '').toLowerCase();
        if (direccion && !isValidAddress(direccion)) {
            return domainError(res, 400, 'Dirección no válida');
        }

        res.json(serieMinado({ bucketSeconds, limite, direccion: direccion || null }));
    });

    // El minero del nodo lo enciende y lo apaga la app. Sin `mining` (tests de
    // la API que no levantan el nodo) se responde 503 en vez de romper.
    const limitarMinado = rateLimit({
        windowMs: 60 * 1000,
        max: 20,
        standardHeaders: true,
        legacyHeaders: false,
        message: { error: 'Demasiados cambios de minado. Espera un minuto.' }
    });

    // El minero es quien manda: pausar o reanudar exige una firma de su wallet.
    // La cadena del mensaje la sirve el nodo para que el cliente no la invente.
    function mensajeMinado(activo) {
        return [
            'BLAST Network',
            'accion: minado',
            `estado: ${activo ? 'activar' : 'pausar'}`,
            `cadena: ${blockchain.getTokenomics().chainId}`
        ].join('\n');
    }

    function estadoMinado() {
        if (!mining) return null;
        return {
            ...mining.estado(),
            reward: blockchain.getTokenomics().nextBlockReward,
            mensajes: { activar: mensajeMinado(true), pausar: mensajeMinado(false) }
        };
    }

    router.get('/mining', (req, res) => {
        const estado = estadoMinado();
        if (!estado) return res.status(503).json({ error: 'Este nodo no expone el control de minado' });
        res.json(estado);
    });

    router.post('/mining', limitarMinado, (req, res) => {
        if (!mining) return res.status(503).json({ error: 'Este nodo no expone el control de minado' });

        const cuerpo = req.body || {};
        if (typeof cuerpo.activo !== 'boolean') {
            return res.status(400).json({ error: 'activo debe ser true o false' });
        }

        const minero = String(mining.estado().minero || '').toLowerCase();

        // Dos formas de autorizar: token de operador (curl) o firma del minero
        // (la app). Sin una de las dos, cualquiera podría parar la red.
        const exigido = process.env.MINING_ADMIN_TOKEN;
        const token = req.get('x-mining-token') || String(cuerpo.token || '');
        let autorizado = Boolean(exigido) && token === exigido;

        if (!autorizado && token) {
            return res.status(401).json({ error: 'Token de administración no válido' });
        }

        if (!autorizado) {
            if (!cuerpo.firma) {
                return res.status(401).json({
                    error: 'Firma la orden con la billetera del minero',
                    minero
                });
            }

            let firmante = null;
            try {
                firmante = recoverSigner(mensajeMinado(cuerpo.activo), cuerpo.firma);
            } catch (error) {
                return res.status(400).json({ error: 'La firma no se pudo leer' });
            }

            if (firmante.toLowerCase() !== minero) {
                return res.status(403).json({
                    error: 'Solo la billetera del minero puede cambiar el minado',
                    minero
                });
            }

            autorizado = true;
        }

        mining.alternar(cuerpo.activo);
        res.json(estadoMinado());
    });

    // Modo retiro: cotiza un envío sin tocar la cadena ni el estado del nodo.
    // La página /retirar lo usa para mostrar comisión, total y máximo.
    router.post('/withdraw/quote', (req, res) => {
        const { address, destino, cantidad } = req.body || {};
        const saldo = isValidAddress(address) ? blockchain.getBalance(address) : 0;

        res.json(cotizarRetiro({
            saldo,
            cantidad,
            feeRate: TOKENOMICS.feeRate,
            destino,
            origen: address
        }));
    });

    router.get('/config', (req, res) => {
        res.json({
            chainId: blockchain.getTokenomics().chainId,
            blockTime: TOKENOMICS.blockTime,
            feeRate: TOKENOMICS.feeRate,
            burnShare: TOKENOMICS.burnShare,
            tailReward: TOKENOMICS.tailReward,
            initialReward: TOKENOMICS.initialReward,
            domainPrices: { '3': 100, '4': 50, '5': 25, default: 10 },
            faucet: { enabled: faucet.config.enabled, amount: faucet.config.amount }
        });
    });

    return router;
}

module.exports = { createAppApi };
