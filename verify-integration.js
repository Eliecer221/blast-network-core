const { Blockchain, TOKENOMICS } = require('./src/blockchain');

const TEST_WALLET = '0xTestWalletAddress123456789';
const RECIPIENT = '0xRecipient';

function check(label, condition, detail = '') {
    console.log(`   ${condition ? '✅' : '❌'} ${label}${detail ? ` (${detail})` : ''}`);
    return condition;
}

function verifyWheel() {
    console.log('🔍 Verificando el modelo de rueda (emisión perpetua + quema)...\n');
    const chain = new Blockchain();
    let ok = true;

    console.log('1️⃣ Génesis sin premine...');
    ok = check('Suministro inicial es 0', chain.getTotalSupply() === 0, `supply=${chain.getTotalSupply()}`) && ok;
    ok = check('Nadie tiene saldo inicial', chain.balances.size === 0) && ok;

    console.log('\n2️⃣ La emisión se acuña al minero...');
    chain.minePendingTransactions(TEST_WALLET);
    const firstReward = chain.getBalance(TEST_WALLET);
    ok = check(`Minero recibe ${TOKENOMICS.initialReward} BLAST`, firstReward === TOKENOMICS.initialReward, `balance=${firstReward}`) && ok;
    ok = check('Suministro = emitido', chain.getTotalSupply() === TOKENOMICS.initialReward) && ok;

    console.log('\n3️⃣ La comisión se parte 50% quema / 50% pozo...');
    chain.difficulty = 1;
    for (let i = 0; i < 10; i++) chain.minePendingTransactions(TEST_WALLET);
    chain.addTransaction({ from: TEST_WALLET, to: RECIPIENT, amount: 100, nonce: 0 });
    chain.minePendingTransactions(TEST_WALLET);

    const expectedFee = 100 * TOKENOMICS.feeRate;
    ok = check('Quema del 50% de la comisión',
        Math.abs(chain.getTotalBurned() - expectedFee * TOKENOMICS.burnShare) < 1e-9,
        `burned=${chain.getTotalBurned()}`) && ok;
    ok = check('El destinatario recibe el importe completo', chain.getBalance(RECIPIENT) === 100) && ok;

    const expectedMiner = TOKENOMICS.initialReward * 12 - 100 - expectedFee + expectedFee * TOKENOMICS.burnShare;
    ok = check('El minero cobra emisión + su mitad de la comisión',
        Math.abs(chain.getBalance(TEST_WALLET) - expectedMiner) < 1e-9,
        `balance=${chain.getBalance(TEST_WALLET)}`) && ok;

    console.log('\n4️⃣ Invariantes de suministro y cadena...');
    ok = check('Suministro = emitido - quemado',
        Math.abs(chain.getTotalSupply() - (chain.getTotalEmitted() - chain.getTotalBurned())) < 1e-9) && ok;
    ok = check('La cadena es válida', chain.isValidChain()) && ok;

    console.log('\n5️⃣ La cola de emisión nunca llega a 0...');
    ok = check('Bloque 31.536.000 (año 6) sigue emitiendo',
        chain.getBlockRewardAt(31536000) === TOKENOMICS.tailReward,
        `reward=${chain.getBlockRewardAt(31536000)}`) && ok;
    ok = check('Bloque 1.000.000.000 sigue emitiendo',
        chain.getBlockRewardAt(1e9) === TOKENOMICS.tailReward) && ok;

    console.log(`\n🏁 Verificación ${ok ? 'COMPLETADA' : 'CON ERRORES'}.`);
    process.exit(ok ? 0 : 1);
}

verifyWheel();
