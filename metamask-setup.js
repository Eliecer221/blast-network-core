#!/usr/bin/env node
const fs = require('fs');
const path = require('path');

const { CHAIN_ID } = require('./src/blockchain');

const SHOW_KEYS = process.argv.includes('--show-keys');
const FILE = path.join(__dirname, 'devnet', 'accounts.json');
const PORT = process.env.PORT || 8545;

function mask(key) {
    return `${key.slice(0, 6)}…${key.slice(-4)}`;
}

async function rpcBalance(address) {
    try {
        const response = await fetch(`http://127.0.0.1:${PORT}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                jsonrpc: '2.0', id: 1, method: 'eth_getBalance', params: [address, 'latest']
            }),
            signal: AbortSignal.timeout(2000)
        });
        const data = await response.json();
        if (!data.result) return null;
        return Number(BigInt(data.result) / 10n ** 12n) / 1e6;
    } catch (error) {
        return null;
    }
}

async function main() {
    if (!fs.existsSync(FILE)) {
        console.error(`No existe ${FILE}. Genera la devnet primero:`);
        console.error('  npm run devnet');
        process.exit(1);
    }

    const devnet = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    const online = (await rpcBalance(devnet.accounts[0].address)) !== null;

    console.log('\n========================================');
    console.log('   AÑADIR BLAST A METAMASK');
    console.log('========================================\n');

    console.log('1) Arranca el nodo (en otra terminal):');
    console.log(`     AUTO_MINE=1 CHAIN_FILE=devnet/chain.json npm run rpc\n`);

    console.log('2) MetaMask → Configuración → Redes → Añadir red manualmente:');
    const row = (label, value) => console.log(`   │ ${label.padEnd(14)} │ ${String(value).padEnd(28)} │`);
    console.log('   ┌────────────────┬──────────────────────────────┐');
    row('Nombre', 'BLAST Network');
    row('URL RPC', `http://localhost:${PORT}`);
    row('Chain ID', CHAIN_ID);
    row('Símbolo', 'BLAST');
    console.log('   └────────────────┴──────────────────────────────┘\n');

    console.log('3) Importa una cuenta: MetaMask → Cuentas → Importar cuenta →');
    console.log('   pega la clave privada de una de estas.\n');

    console.log(`   ${'dirección'.padEnd(44)} ${'saldo'.padStart(12)}   clave privada`);
    console.log(`   ${'-'.repeat(44)} ${'-'.repeat(12)}   ${'-'.repeat(20)}`);

    for (const account of devnet.accounts) {
        const balance = await rpcBalance(account.address);
        const shown = balance === null ? '— (nodo off)' : `${balance.toFixed(2)} BLAST`;
        const key = SHOW_KEYS ? account.privateKey : mask(account.privateKey);
        console.log(`   ${account.address.padEnd(44)} ${shown.padStart(12)}   ${key}`);
    }

    console.log('\n   BLAST es la moneda nativa: no hay que importar ningún token.');
    console.log('   El saldo aparece solo al seleccionar la red.\n');

    if (!SHOW_KEYS) {
        console.log(`   Claves completas: npm run metamask -- --show-keys`);
        console.log(`   (o en ${path.relative(process.cwd(), FILE)}, campo privateKey)\n`);
    }

    if (!online) {
        console.log('   El nodo no responde todavía: arranca el paso 1 y vuelve a ejecutar.\n');
    }
}

main();
