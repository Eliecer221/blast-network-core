const secp256k1 = require('secp256k1');

const { decodeRawTransaction, rlpEncode, keccak256 } = require('./evm-tx');
const { generateKeyPair, addressFromPublicKey, Blockchain, CHAIN_ID, ZERO_ADDRESS } = require('./index');

function intToBuffer(value) {
    if (!value) return Buffer.alloc(0);
    let hex = BigInt(value).toString(16);
    if (hex.length % 2) hex = '0' + hex;
    return Buffer.from(hex, 'hex');
}

function signDigest(digest, privateKeyHex) {
    const { signature, recid } = secp256k1.ecdsaSign(digest, Buffer.from(privateKeyHex, 'hex'));
    return {
        r: signature.subarray(0, 32),
        s: signature.subarray(32, 64),
        recid
    };
}

function signLegacy({ privateKey, nonce, gasPrice = 1n, gasLimit = 21000n, to, value, data = '0x', chainId = CHAIN_ID }) {
    const fields = [
        intToBuffer(nonce), intToBuffer(gasPrice), intToBuffer(gasLimit),
        Buffer.from(to.replace(/^0x/, ''), 'hex'), intToBuffer(value),
        Buffer.from(data.replace(/^0x/, ''), 'hex')
    ];
    const signingHash = keccak256(rlpEncode([...fields, intToBuffer(chainId), intToBuffer(0), intToBuffer(0)]));
    const { r, s, recid } = signDigest(signingHash, privateKey);
    const v = chainId * 2 + 35 + recid;
    return '0x' + rlpEncode([...fields, intToBuffer(v), r, s]).toString('hex');
}

function signType2({ privateKey, nonce, maxPriorityFee = 0n, maxFee = 1n, gasLimit = 21000n, to, value, data = '0x', chainId = CHAIN_ID }) {
    const fields = [
        intToBuffer(chainId), intToBuffer(nonce), intToBuffer(maxPriorityFee), intToBuffer(maxFee),
        intToBuffer(gasLimit), Buffer.from(to.replace(/^0x/, ''), 'hex'), intToBuffer(value),
        Buffer.from(data.replace(/^0x/, ''), 'hex'), []
    ];
    const signingHash = keccak256(Buffer.concat([Buffer.from([0x02]), rlpEncode(fields)]));
    const { r, s, recid } = signDigest(signingHash, privateKey);
    const payload = [...fields, intToBuffer(recid), r, s];
    return '0x02' + rlpEncode(payload).toString('hex');
}

describe('transacciones firmadas por wallets EVM', () => {
    const wallet = generateKeyPair();
    const other = generateKeyPair();

    test('decodifica una transacción legacy y recupera el firmante', () => {
        const raw = signLegacy({ privateKey: wallet.privateKey, nonce: 0, to: other.address, value: 10n ** 18n });
        const decoded = decodeRawTransaction(raw);

        expect(decoded.from).toBe(wallet.address);
        expect(decoded.to).toBe(other.address);
        expect(decoded.value).toBe(10n ** 18n);
        expect(decoded.nonce).toBe(0);
        expect(decoded.chainId).toBe(CHAIN_ID);
    });

    test('decodifica una transacción tipo 2 (EIP-1559)', () => {
        const raw = signType2({ privateKey: wallet.privateKey, nonce: 3, to: other.address, value: 5n * 10n ** 17n });
        const decoded = decodeRawTransaction(raw);

        expect(decoded.type).toBe(2);
        expect(decoded.from).toBe(wallet.address);
        expect(decoded.value).toBe(5n * 10n ** 17n);
        expect(decoded.nonce).toBe(3);
    });

    test('el firmante no se puede falsificar cambiando el from', () => {
        const raw = signLegacy({ privateKey: wallet.privateKey, nonce: 0, to: other.address, value: 1n });
        const decoded = decodeRawTransaction(raw);
        expect(decoded.from).not.toBe(other.address);
        expect(addressFromPublicKey(Buffer.from(other.publicKey, 'hex'))).toBe(other.address);
    });

    test('rechaza bytes corruptos', () => {
        expect(() => decodeRawTransaction('0xdeadbeef')).toThrow();
        expect(() => decodeRawTransaction('0x')).toThrow();
    });

    test('un bloque con una transacción de MetaMask valida en una cadena estricta', () => {
        const chain = new Blockchain({ requireSignature: true, retarget: false });
        chain.minePendingTransactions(wallet.address);

        const raw = signLegacy({ privateKey: wallet.privateKey, nonce: 0, to: other.address, value: 10n ** 18n });
        const decoded = decodeRawTransaction(raw);

        chain.addTransaction({
            from: decoded.from,
            to: decoded.to,
            amount: Number(decoded.value) / 1e18,
            nonce: decoded.nonce,
            timestamp: Date.now(),
            raw,
            hash: decoded.hash
        });

        chain.minePendingTransactions(ZERO_ADDRESS);

        expect(chain.getBalance(other.address)).toBe(1);
        expect(chain.isValidChain()).toBe(true);

        // Un nodo que recibe la cadena entera la acepta y recalcula el estado.
        const peer = new Blockchain({ requireSignature: true, retarget: false });
        expect(peer.replaceChain(chain.chain)).toBe(true);
        expect(peer.getBalance(other.address)).toBe(1);
    });

    test('rechaza una transacción con firma EVM de otra cuenta', () => {
        const chain = new Blockchain({ requireSignature: true, retarget: false });
        chain.minePendingTransactions(wallet.address);

        const raw = signLegacy({ privateKey: wallet.privateKey, nonce: 0, to: other.address, value: 1n });
        expect(() => chain.addTransaction({
            from: other.address,
            to: wallet.address,
            amount: 1,
            nonce: 0,
            timestamp: Date.now(),
            raw
        })).toThrow(/Invalid raw signature/);
    });
});
