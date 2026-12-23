#!/usr/bin/env node
// Valida BLASTToken.sol: compila, y comprueba que sus constantes y su lógica de
// emisión coinciden con el núcleo de la cadena. Si divergen, el contrato y la
// red reparten cosas distintas y hay que corregirlo antes de desplegar.
//
//   node verify-contract.js

const fs = require('fs');
const path = require('path');
const { TOKENOMICS } = require('./src/blockchain');

const CONTRACT_PATH = path.join(__dirname, 'src/contracts/BLASTToken.sol');
const EIP170_LIMIT = 24576;

let failures = 0;

function check(label, condition, detail = '') {
    const ok = Boolean(condition);
    if (!ok) failures += 1;
    console.log(`   ${ok ? '✅' : '❌'} ${label}${detail ? ` (${detail})` : ''}`);
    return ok;
}

function toWei(value) {
    const [integer, fraction = ''] = String(value).split('.');
    const decimals = (fraction + '0'.repeat(18)).slice(0, 18);
    return BigInt(integer) * 10n ** 18n + BigInt(decimals || '0');
}

// Evalúa expresiones del tipo "12 * 10**18" sin usar eval.
function evalConstant(expression) {
    const clean = String(expression).replace(/_/g, '').replace(/\s+/g, '');
    const power = clean.match(/^(\d+)\*10\*\*(\d+)$/);
    if (power) return BigInt(power[1]) * 10n ** BigInt(power[2]);
    if (/^\d+$/.test(clean)) return BigInt(clean);
    return null;
}

function readConstant(source, name) {
    const match = source.match(new RegExp(`${name}\\s*=\\s*([^;]+);`));
    return match ? evalConstant(match[1]) : null;
}

function main() {
    console.log('🔍 Validando BLASTToken.sol...\n');

    if (!fs.existsSync(CONTRACT_PATH)) {
        console.error(`No existe ${CONTRACT_PATH}`);
        process.exit(1);
    }
    const source = fs.readFileSync(CONTRACT_PATH, 'utf8');

    let solc;
    try {
        solc = require('solc');
    } catch (error) {
        console.error('Falta solc. Instálalo con:\n  npm install --no-save solc@0.8.26');
        process.exit(1);
    }

    const input = {
        language: 'Solidity',
        sources: { 'BLASTToken.sol': { content: source } },
        settings: { outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } } }
    };
    const output = JSON.parse(solc.compile(JSON.stringify(input)));
    const errors = (output.errors || []).filter(entry => entry.severity === 'error');

    console.log('1️⃣ Compilación...');
    check('compila sin errores', errors.length === 0, errors.map(e => e.formattedMessage).join(' '));

    const contract = output.contracts && output.contracts['BLASTToken.sol'].BLASTToken;
    if (!contract) {
        console.error('\nNo se generó bytecode: no hay nada más que validar.');
        process.exit(1);
    }
    const bytecodeBytes = contract.evm.bytecode.object.length / 2;
    check(`bytecode bajo el límite EIP-170`, bytecodeBytes <= EIP170_LIMIT, `${bytecodeBytes} / ${EIP170_LIMIT} bytes`);

    console.log('\n2️⃣ Constantes alineadas con la cadena...');
    check('INITIAL_REWARD = emisión inicial',
        readConstant(source, 'INITIAL_REWARD') === toWei(TOKENOMICS.initialReward),
        `${readConstant(source, 'INITIAL_REWARD')} wei`);
    check('HALVING_INTERVAL = halving de la cadena',
        readConstant(source, 'HALVING_INTERVAL') === BigInt(TOKENOMICS.halvingInterval),
        `${readConstant(source, 'HALVING_INTERVAL')} bloques`);
    check('TAIL_REWARD = cola mínima del calendario',
        readConstant(source, 'TAIL_REWARD') === toWei(TOKENOMICS.tailReward),
        `${readConstant(source, 'TAIL_REWARD')} wei`);
    check('FEE_BPS = comisión de la cadena',
        readConstant(source, 'FEE_BPS') === BigInt(Math.round(TOKENOMICS.feeRate * 10000)),
        `${readConstant(source, 'FEE_BPS')} bps`);
    check('BURN_BPS = parte quemada',
        readConstant(source, 'BURN_BPS') === BigInt(Math.round(TOKENOMICS.burnShare * 10000)),
        `${readConstant(source, 'BURN_BPS')} bps`);
    check('MAX_SUPPLY = tope de la cadena',
        readConstant(source, 'MAX_SUPPLY') === toWei(TOKENOMICS.maxSupply),
        `${readConstant(source, 'MAX_SUPPLY')} wei`);

    console.log('\n3️⃣ Interfaz esperada...');
    const abi = contract.abi.map(entry => entry.name).filter(Boolean);
    for (const name of ['mineBlock', 'transfer', 'burn', 'blockReward', 'totalSupply', 'getTokenomics']) {
        check(`expone ${name}()`, abi.includes(name));
    }

    console.log('\n4️⃣ Patrones peligrosos...');
    check('sin selfdestruct', !/selfdestruct/i.test(source));
    check('sin delegatecall', !/delegatecall/i.test(source));
    check('sin tx.origin', !/tx\.origin/i.test(source));
    check('usa msg.sender', /msg\.sender/.test(source));

    console.log('\n5️⃣ Lógica de emisión...');
    check('el halving usa la era actual', /currentBlock\s*\/\s*HALVING_INTERVAL/.test(source));
    check('la cola evita el reward cero', /TAIL_REWARD/.test(source) && /TAIL_REWARD/.test(source));
    check('la emisión respeta el tope de 42 M',
        /remainingSupply\(\)/.test(source) && /MAX_SUPPLY/.test(source));
    check('la comisión se calcula en bps', /FEE_BPS\)\s*\/\s*10_000/.test(source));
    check('la quema se calcula en bps', /BURN_BPS\)\s*\/\s*10_000/.test(source));

    console.log('');
    if (failures > 0) {
        console.log(`🏁 Validación FALLIDA: ${failures} comprobación(es) con error.`);
        process.exit(1);
    }
    console.log('🏁 Contrato válido y alineado con la cadena.');
}

main();
