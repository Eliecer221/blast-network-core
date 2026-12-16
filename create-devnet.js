#!/usr/bin/env node
// Crea una devnet con suministro real: los BLAST salen de minar bloques, no de
// un premine. Sirve para tener fondos con los que probar wallet, RPC y contrato.
//
//   node create-devnet.js --supply 1000 --accounts 3 --out devnet

const { mkdirSync, writeFileSync, existsSync } = require('fs');
const path = require('path');

const { Blockchain, generateKeyPair, signTransaction, TOKENOMICS } = require('./src/blockchain');

function parseArgs(argv) {
    const args = { supply: 1000, accounts: 3, out: 'devnet', fixedDifficulty: false };
    for (let i = 0; i < argv.length; i++) {
        const next = () => argv[++i];
        switch (argv[i]) {
            case '--supply': args.supply = Number(next()); break;
            case '--accounts': args.accounts = Number(next()); break;
            case '--out': args.out = next(); break;
            case '--fixed-difficulty': args.fixedDifficulty = true; break;
            case '--help':
            case '-h':
                console.log('node create-devnet.js [--supply 1000] [--accounts 3] [--out devnet] [--fixed-difficulty]');
                process.exit(0);
                break;
        }
    }
    return args;
}

function main() {
    const args = parseArgs(process.argv.slice(2));

    // Por defecto se respeta el retarget, así la cadena vale para un nodo normal.
    const chain = new Blockchain({ retarget: !args.fixedDifficulty });
    const wallets = Array.from({ length: Math.max(1, args.accounts) }, () => generateKeyPair());

    let mined = 0;
    while (chain.getTotalSupply() < args.supply) {
        chain.minePendingTransactions(wallets[mined % wallets.length].address);
        mined += 1;
        if (mined > 1_000_000) throw new Error('no se alcanzó el suministro pedido');
    }

    // Un par de transferencias para que la cadena tenga comisiones y quema.
    for (let i = 0; i < wallets.length - 1; i++) {
        const from = wallets[i];
        const to = wallets[i + 1];
        const balance = chain.getBalance(from.address);
        const amount = Math.min(10, balance / 4);
        if (amount > 0.01) {
            const tx = {
                from: from.address,
                to: to.address,
                amount: Number(amount.toFixed(6)),
                nonce: chain.getTransactionCount(from.address),
                timestamp: Date.now()
            };
            tx.signature = signTransaction(tx, from.privateKey);
            tx.publicKey = from.publicKey;
            chain.addTransaction(tx);
        }
    }
    if (chain.pendingTransactions.length > 0) {
        chain.minePendingTransactions(wallets[0].address);
    }

    const outDir = path.resolve(args.out);
    mkdirSync(outDir, { recursive: true });

    const chainFile = path.join(outDir, 'chain.json');
    const accountsFile = path.join(outDir, 'accounts.json');
    if (existsSync(chainFile) || existsSync(accountsFile)) {
        console.error(`Ya existen ficheros en ${outDir}. Bórralos o usa otro --out.`);
        process.exit(1);
    }

    writeFileSync(chainFile, JSON.stringify({ blocks: chain.chain.map(block => block.toJSON()) }, null, 2));
    writeFileSync(accountsFile, JSON.stringify({
        warning: 'Claves de desarrollo. No usar en producción.',
        network: args.fixedDifficulty ? 'devnet (dificultad fija)' : 'devnet (retarget normal)',
        blockTime: TOKENOMICS.blockTime,
        supply: chain.getTotalSupply(),
        burned: chain.getTotalBurned(),
        accounts: wallets.map(wallet => ({
            address: wallet.address,
            publicKey: wallet.publicKey,
            privateKey: wallet.privateKey,
            balance: chain.getBalance(wallet.address)
        }))
    }, null, 2));

    console.log(`bloques minados: ${mined}`);
    console.log(`suministro:      ${chain.getTotalSupply().toFixed(4)} BLAST`);
    console.log(`quemado:         ${chain.getTotalBurned().toFixed(4)} BLAST`);
    console.log(`cadena válida:   ${chain.isValidChain()}`);
    console.log(`\ncuentas (${accountsFile}):`);
    wallets.forEach(wallet => {
        console.log(`  ${wallet.address}  ${chain.getBalance(wallet.address).toFixed(4)} BLAST`);
    });
    console.log(`\ncadena: ${chainFile}`);
}

if (require.main === module) main();

module.exports = { parseArgs };
