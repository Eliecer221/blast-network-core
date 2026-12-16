const secp256k1 = require('secp256k1');

const { keccak256 } = require('../blockchain/evm-tx');

// Las operaciones de dominio las autoriza el dueño con una firma de wallet
// (personal_sign). El nodo no guarda contraseñas: comprueba la firma y listo.

function normalizeAddress(address) {
    return String(address || '').toLowerCase();
}

function messageFor({ action, name, owner, extra = '', chainId }) {
    return [
        'BLAST Network',
        `accion: ${action}`,
        `dominio: ${String(name).toLowerCase()}`,
        `dueno: ${normalizeAddress(owner)}`,
        ...(extra ? [`detalle: ${extra}`] : []),
        `cadena: ${chainId}`
    ].join('\n');
}

function hashMessage(message) {
    const body = Buffer.from(message, 'utf8');
    const prefix = Buffer.from(`\x19Ethereum Signed Message:\n${body.length}`, 'utf8');
    return keccak256(Buffer.concat([prefix, body]));
}

function splitSignature(signature) {
    const hex = String(signature || '').replace(/^0x/, '');

    if (!/^[0-9a-fA-F]{130}$/.test(hex)) {
        throw new Error('La firma debe tener 65 bytes');
    }

    return {
        r: Buffer.from(hex.slice(0, 64), 'hex'),
        s: Buffer.from(hex.slice(64, 128), 'hex'),
        v: parseInt(hex.slice(128, 130), 16)
    };
}

function recoverSigner(message, signature) {
    const { r, s, v } = splitSignature(signature);
    const recoveryId = v >= 27 ? v - 27 : v;
    const publicKey = secp256k1.ecdsaRecover(
        Buffer.concat([r, s]),
        recoveryId,
        hashMessage(message),
        false
    );

    const body = Buffer.from(publicKey).slice(1);
    return '0x' + keccak256(body).slice(12).toString('hex');
}

function verifyOwner({ action, name, owner, extra, chainId, signature }) {
    const message = messageFor({ action, name, owner, extra, chainId });
    const signer = recoverSigner(message, signature);

    if (signer !== normalizeAddress(owner)) {
        throw new Error('La firma no corresponde al dueño indicado');
    }

    return { signer, message };
}

module.exports = { messageFor, hashMessage, recoverSigner, verifyOwner };
