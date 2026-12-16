const keccak = require('keccak');
const secp256k1 = require('secp256k1');

const { addressFromPublicKey, toChecksumAddress } = require('./address');

function asBuffer(value) {
    if (Buffer.isBuffer(value)) return value;
    if (ArrayBuffer.isView(value)) {
        return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
    }
    return null;
}

function keccak256(buffer) {
    const k = keccak('keccak256');
    k.update(asBuffer(buffer) || Buffer.from(buffer));
    return Buffer.from(k.digest());
}

// RLP mínimo: lo justo para leer transacciones firmadas por una wallet EVM.
function encodeLength(length, offset) {
    if (length < 56) return Buffer.from([offset + length]);
    const hex = length.toString(16);
    const bytes = Buffer.from(hex.length % 2 ? '0' + hex : hex, 'hex');
    return Buffer.concat([Buffer.from([offset + 55 + bytes.length]), bytes]);
}

function intToBuffer(value) {
    if (value === null || value === undefined) return Buffer.alloc(0);
    let hex = BigInt(value).toString(16);
    if (hex === '0') return Buffer.alloc(0);
    if (hex.length % 2) hex = '0' + hex;
    return Buffer.from(hex, 'hex');
}

function rlpEncode(item) {
    if (Array.isArray(item)) {
        const body = Buffer.concat(item.map(rlpEncode));
        return Buffer.concat([encodeLength(body.length, 0xc0), body]);
    }
    const buffer = asBuffer(item) || intToBuffer(item);
    if (buffer.length === 1 && buffer[0] < 0x80) return buffer;
    return Buffer.concat([encodeLength(buffer.length, 0x80), buffer]);
}

function decodeItem(buffer) {
    if (buffer.length === 0) throw new Error('RLP vacío');

    const prefix = buffer[0];

    if (prefix <= 0x7f) {
        return [buffer.subarray(0, 1), buffer.subarray(1)];
    }
    if (prefix <= 0xb7) {
        const length = prefix - 0x80;
        if (buffer.length < 1 + length) throw new Error('RLP truncado');
        return [buffer.subarray(1, 1 + length), buffer.subarray(1 + length)];
    }
    if (prefix <= 0xbf) {
        const lengthOfLength = prefix - 0xb7;
        const length = Number(BigInt('0x' + buffer.subarray(1, 1 + lengthOfLength).toString('hex')));
        const start = 1 + lengthOfLength;
        if (buffer.length < start + length) throw new Error('RLP truncado');
        return [buffer.subarray(start, start + length), buffer.subarray(start + length)];
    }
    if (prefix <= 0xf7) {
        const length = prefix - 0xc0;
        return decodeList(buffer.subarray(1, 1 + length), buffer.subarray(1 + length));
    }

    const lengthOfLength = prefix - 0xf7;
    const length = Number(BigInt('0x' + buffer.subarray(1, 1 + lengthOfLength).toString('hex')));
    const start = 1 + lengthOfLength;
    if (buffer.length < start + length) throw new Error('RLP truncado');
    return decodeList(buffer.subarray(start, start + length), buffer.subarray(start + length));
}

function decodeList(body, rest) {
    const items = [];
    let cursor = body;
    while (cursor.length > 0) {
        const [item, remainder] = decodeItem(cursor);
        items.push(item);
        cursor = remainder;
    }
    return [items, rest];
}

function rlpDecode(buffer) {
    const [item, rest] = decodeItem(buffer);
    if (rest.length !== 0) throw new Error('RLP con bytes sobrantes');
    return item;
}

function toNumber(buffer) {
    return buffer.length === 0 ? 0n : BigInt('0x' + buffer.toString('hex'));
}

function pad32(value) {
    const buffer = asBuffer(value) || Buffer.from(value);
    if (buffer.length > 32) throw new Error('componente de firma demasiado grande');
    return Buffer.concat([Buffer.alloc(32 - buffer.length), buffer]);
}

function recoverAddress(signingHash, r, s, recoveryId) {
    if (recoveryId !== 0 && recoveryId !== 1) throw new Error('v inválido');
    const signature = Buffer.concat([pad32(r), pad32(s)]);
    const publicKey = secp256k1.ecdsaRecover(signature, recoveryId, signingHash, false);
    return addressFromPublicKey(Buffer.from(publicKey));
}

// Acepta transacciones legacy (EIP-155) y tipo 2 (EIP-1559), que es lo que
// manda MetaMask. Devuelve los campos ya normalizados más el firmante.
function decodeRawTransaction(rawHex) {
    const raw = Buffer.from(String(rawHex).replace(/^0x/, ''), 'hex');
    if (raw.length === 0) throw new Error('transacción vacía');

    let fields;
    let type = 0;

    if (raw[0] === 0x02) {
        type = 2;
        fields = rlpDecode(raw.subarray(1));
        if (!Array.isArray(fields) || fields.length !== 12) throw new Error('tipo 2 mal formado');

        const [chainId, nonce, maxPriorityFee, maxFee, gasLimit, to, value, data, , yParity, r, s] = fields;
        const signingHash = keccak256(Buffer.concat([
            Buffer.from([0x02]),
            rlpEncode([chainId, nonce, maxPriorityFee, maxFee, gasLimit, to, value, data, fields[8]])
        ]));
        const from = recoverAddress(signingHash, r, s, Number(toNumber(yParity)));

        return {
            type,
            raw,
            hash: '0x' + keccak256(raw).toString('hex'),
            chainId: Number(toNumber(chainId)),
            nonce: Number(toNumber(nonce)),
            gasPrice: toNumber(maxFee),
            gasLimit: toNumber(gasLimit),
            to: to.length ? toChecksumAddress('0x' + to.toString('hex')) : null,
            value: toNumber(value),
            data: '0x' + data.toString('hex'),
            from
        };
    }

    fields = rlpDecode(raw);
    if (!Array.isArray(fields) || fields.length !== 9) {
        throw new Error('formato de transacción no soportado');
    }

    const [nonce, gasPrice, gasLimit, to, value, data, v, r, s] = fields;
    const vNumber = Number(toNumber(v));

    let chainId = null;
    let recoveryId;
    if (vNumber >= 35) {
        chainId = Math.floor((vNumber - 35) / 2);
        recoveryId = (vNumber - 35) % 2;
    } else {
        recoveryId = vNumber - 27;
    }

    const signingFields = chainId === null
        ? [nonce, gasPrice, gasLimit, to, value, data]
        : [nonce, gasPrice, gasLimit, to, value, data, intToBuffer(chainId), intToBuffer(0), intToBuffer(0)];

    const from = recoverAddress(keccak256(rlpEncode(signingFields)), r, s, recoveryId);

    return {
        type,
        raw,
        hash: '0x' + keccak256(raw).toString('hex'),
        chainId,
        nonce: Number(toNumber(nonce)),
        gasPrice: toNumber(gasPrice),
        gasLimit: toNumber(gasLimit),
        to: to.length ? toChecksumAddress('0x' + to.toString('hex')) : null,
        value: toNumber(value),
        data: '0x' + data.toString('hex'),
        from
    };
}

// Firma una transacción legacy EIP-155 lista para eth_sendRawTransaction.
// Sirve para scripts que no pasan por MetaMask.
function signLegacyTransaction({
    privateKey,
    nonce,
    to,
    value,
    chainId = 8888,
    gasPrice = 1n,
    gasLimit = 21000n,
    data = '0x'
}) {
    const fields = [
        intToBuffer(nonce),
        intToBuffer(gasPrice),
        intToBuffer(gasLimit),
        Buffer.from(String(to).replace(/^0x/, ''), 'hex'),
        intToBuffer(value),
        Buffer.from(String(data).replace(/^0x/, ''), 'hex')
    ];

    const signingHash = keccak256(rlpEncode([
        ...fields,
        intToBuffer(chainId),
        intToBuffer(0),
        intToBuffer(0)
    ]));

    const { signature, recid } = secp256k1.ecdsaSign(
        signingHash,
        Buffer.from(String(privateKey).replace(/^0x/, ''), 'hex')
    );

    const r = Buffer.from(signature.subarray(0, 32));
    const s = Buffer.from(signature.subarray(32, 64));
    const v = chainId * 2 + 35 + recid;

    return '0x' + rlpEncode([...fields, intToBuffer(v), r, s]).toString('hex');
}

module.exports = { decodeRawTransaction, signLegacyTransaction, rlpEncode, rlpDecode, keccak256 };
