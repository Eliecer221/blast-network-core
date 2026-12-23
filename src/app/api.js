const fs = require('fs');
const path = require('path');
const express = require('express');
const QRCode = require('qrcode');

const { renderPage } = require('./explorer');
const { describeStorage } = require('../rpc/storage');
const { isValidAddress, TOKENOMICS, CHAIN_ID } = require('../blockchain');
const { DomainRegistry } = require('../domains/registry');
const { verifyOwner } = require('../domains/auth');
const { createFaucet } = require('./faucet');

// API de la app: lee del mismo proceso, sin saltos HTTP al RPC.
function createAppApi({ blockchain }) {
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
            peers: 0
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
