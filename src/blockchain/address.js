const keccak = require('keccak');
const secp256k1 = require('secp256k1');
const { randomBytes } = require('crypto');

// Checksum EIP-55: mayúsculas según el hash. Es el formato que espera
// cualquier herramienta EVM (MetaMask incluida).
function toChecksumAddress(address) {
    const lower = String(address).toLowerCase().replace(/^0x/, '');
    const k = keccak('keccak256');
    k.update(lower);
    const hash = k.digest('hex');

    let checksummed = '0x';
    for (let i = 0; i < lower.length; i++) {
        checksummed += parseInt(hash[i], 16) >= 8 ? lower[i].toUpperCase() : lower[i];
    }
    return checksummed;
}

function isValidAddress(address) {
    return typeof address === 'string' && /^0x[0-9a-fA-F]{40}$/.test(address);
}

function addressFromPublicKey(publicKeyBytes) {
    const k = keccak('keccak256');
    k.update(Buffer.from(publicKeyBytes).slice(-64));
    return toChecksumAddress('0x' + k.digest('hex').slice(-40));
}

function addressFromPrivateKey(privateKeyHex) {
    const privateKey = Buffer.from(String(privateKeyHex).replace(/^0x/, ''), 'hex');
    if (privateKey.length !== 32 || !secp256k1.privateKeyVerify(privateKey)) {
        throw new Error('clave privada inválida');
    }
    const publicKey = Buffer.from(secp256k1.publicKeyCreate(privateKey, false)).slice(1);
    return addressFromPublicKey(publicKey);
}

function generateKeyPair() {
    const privateKey = randomBytes(32);
    const publicKey = Buffer.from(secp256k1.publicKeyCreate(privateKey, false)).slice(1);

    return {
        privateKey: privateKey.toString('hex'),
        publicKey: publicKey.toString('hex'),
        address: addressFromPrivateKey(privateKey.toString('hex'))
    };
}

module.exports = {
    toChecksumAddress,
    isValidAddress,
    addressFromPublicKey,
    addressFromPrivateKey,
    generateKeyPair
};
