const crypto = require('crypto');
const secp256k1 = require('secp256k1');

const PROTOCOL = 'blast-p2p-v1';
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

// Un frame mayor que esto se rechaza antes de reservar memoria: un peer no
// puede pedirnos que alojemos lo que quiera.
const MAX_FRAME_BYTES = 4 * 1024 * 1024;

function sha256(data) {
    return crypto.createHash('sha256').update(data).digest();
}

function randomPrivateKey() {
    let key = crypto.randomBytes(32);
    while (!secp256k1.privateKeyVerify(key)) key = crypto.randomBytes(32);
    return key;
}

function createIdentity() {
    const privateKey = randomPrivateKey();
    const publicKey = Buffer.from(secp256k1.publicKeyCreate(privateKey, true));
    return {
        privateKey,
        publicKey,
        nodeId: sha256(publicKey).toString('hex')
    };
}

function createEphemeral() {
    const privateKey = randomPrivateKey();
    const publicKey = Buffer.from(secp256k1.publicKeyCreate(privateKey, true));
    return { privateKey, publicKey };
}

// Ambos lados deben construir exactamente la misma transcripción; ahí se ata
// la identidad a las claves efímeras de esta sesión.
function transcript(networkId, clientNodeId, clientEphemeral, clientNonce, serverNodeId, serverEphemeral, serverNonce) {
    return sha256([
        PROTOCOL,
        String(networkId),
        clientNodeId,
        Buffer.from(clientEphemeral).toString('hex'),
        Buffer.from(clientNonce).toString('hex'),
        serverNodeId,
        Buffer.from(serverEphemeral).toString('hex'),
        Buffer.from(serverNonce).toString('hex')
    ].join('|'));
}

function deriveSessionKey(privateKey, peerEphemeral, clientNonce, serverNonce) {
    const shared = Buffer.from(secp256k1.ecdh(Buffer.from(peerEphemeral), privateKey));
    const salt = sha256(Buffer.concat([Buffer.from(clientNonce), Buffer.from(serverNonce)]));
    const key = crypto.hkdfSync('sha256', shared, salt, Buffer.from(PROTOCOL), KEY_BYTES);
    return Buffer.from(key);
}

function signDigest(digest, privateKey) {
    const { signature } = secp256k1.ecdsaSign(digest, privateKey);
    return Buffer.from(signature);
}

function verifyDigest(digest, signature, publicKey) {
    try {
        return secp256k1.ecdsaVerify(Buffer.from(signature), digest, Buffer.from(publicKey));
    } catch (error) {
        return false;
    }
}

// AES-256-GCM con IV = contador. Cada dirección lleva su propio contador, así
// que un frame repetido o reordenado se detecta y corta la conexión.
class Session {
    constructor(key) {
        this.key = key;
        this.txCounter = 0n;
        this.rxCounter = 0n;
    }

    seal(plaintext) {
        const iv = Buffer.alloc(IV_BYTES);
        iv.writeBigUInt64BE(this.txCounter, 4);
        this.txCounter += 1n;

        const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
        const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
        return Buffer.concat([iv, body, cipher.getAuthTag()]);
    }

    open(payload) {
        if (payload.length < IV_BYTES + TAG_BYTES) {
            throw new Error('frame cifrado demasiado corto');
        }
        const iv = payload.subarray(0, IV_BYTES);
        const tag = payload.subarray(payload.length - TAG_BYTES);
        const body = payload.subarray(IV_BYTES, payload.length - TAG_BYTES);

        const counter = iv.readBigUInt64BE(4);
        if (counter !== this.rxCounter) {
            throw new Error('contador de sesión fuera de orden');
        }

        const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, iv);
        decipher.setAuthTag(tag);
        const plaintext = Buffer.concat([decipher.update(body), decipher.final()]);
        this.rxCounter += 1n;
        return plaintext;
    }
}

module.exports = {
    PROTOCOL,
    MAX_FRAME_BYTES,
    createIdentity,
    createEphemeral,
    transcript,
    deriveSessionKey,
    signDigest,
    verifyDigest,
    sha256,
    Session
};
