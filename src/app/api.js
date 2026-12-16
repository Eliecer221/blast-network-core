const fs = require('fs');
const path = require('path');
const express = require('express');

const { renderPage } = require('./explorer');
const { isValidAddress, TOKENOMICS } = require('../blockchain');
const { DomainRegistry } = require('../domains/registry');

// API de la app: lee del mismo proceso, sin saltos HTTP al RPC.
function createAppApi({ blockchain }) {
    const router = express.Router();

    const domainsFile = process.env.DOMAINS_FILE || path.join(__dirname, '../../data/domains.json');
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
            const info = instance.getDomainInfo(`${name}.blast`);
            if (!info) return res.json({ name: `${name}.blast`, available: true });
            return res.json({ name: `${name}.blast`, available: false, ...info });
        } catch (error) {
            return res.json({ name: `${name}.blast`, available: true });
        }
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

    router.get('/config', (req, res) => {
        res.json({
            chainId: blockchain.getTokenomics().chainId,
            blockTime: TOKENOMICS.blockTime,
            feeRate: TOKENOMICS.feeRate,
            burnShare: TOKENOMICS.burnShare,
            tailReward: TOKENOMICS.tailReward,
            initialReward: TOKENOMICS.initialReward
        });
    });

    return router;
}

module.exports = { createAppApi };
