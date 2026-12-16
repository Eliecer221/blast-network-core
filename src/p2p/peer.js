const { EventEmitter } = require('events');
const { MAX_FRAME_BYTES } = require('./crypto');

const HANDSHAKE_TIMEOUT_MS = 5000;
const MAX_BUFFER_BYTES = MAX_FRAME_BYTES + 64 * 1024;

// Una conexión: framing por longitud, cifrado opcional (a partir del
// handshake) y corte limpio ante cualquier anomalía.
class Peer extends EventEmitter {
    constructor(socket, role) {
        super();
        this.socket = socket;
        this.role = role;
        this.remote = `${socket.remoteAddress}:${socket.remotePort}`;
        this.address = socket.remoteAddress;

        this.session = null;
        this.nodeId = null;
        this.ready = false;
        this.closed = false;

        this.buffer = Buffer.alloc(0);
        this.messagesIn = 0;
        this.windowStart = Date.now();
        this.height = 0;
        this.work = 0n;
        this.lastSyncRequest = 0;
        this.chainBuffer = null;
        this.handshake = null;

        socket.setNoDelay(true);
        socket.setTimeout(HANDSHAKE_TIMEOUT_MS);

        socket.on('data', chunk => this.onData(chunk));
        socket.on('timeout', () => this.close('timeout'));
        socket.on('error', () => this.close('error de socket'));
        socket.on('close', () => this.close('cerrado'));
    }

    onData(chunk) {
        if (this.closed) return;

        this.buffer = Buffer.concat([this.buffer, chunk]);
        if (this.buffer.length > MAX_BUFFER_BYTES) {
            return this.close('buffer demasiado grande');
        }

        while (this.buffer.length >= 4) {
            const length = this.buffer.readUInt32BE(0);
            if (length > MAX_FRAME_BYTES) return this.close('frame demasiado grande');
            if (this.buffer.length < 4 + length) return;

            const payload = this.buffer.subarray(4, 4 + length);
            this.buffer = this.buffer.subarray(4 + length);

            let message;
            try {
                const plaintext = this.session ? this.session.open(payload) : payload;
                message = JSON.parse(plaintext.toString('utf8'));
            } catch (error) {
                return this.close(`frame inválido: ${error.message}`);
            }

            if (!message || typeof message.type !== 'string') {
                return this.close('mensaje sin tipo');
            }
            this.emit('message', message);
        }
    }

    send(message) {
        if (this.closed) return false;

        const plaintext = Buffer.from(JSON.stringify(message));
        if (plaintext.length > MAX_FRAME_BYTES) return false;

        const payload = this.session ? this.session.seal(plaintext) : plaintext;
        const header = Buffer.alloc(4);
        header.writeUInt32BE(payload.length, 0);

        try {
            this.socket.write(Buffer.concat([header, payload]));
            return true;
        } catch (error) {
            this.close('error de escritura');
            return false;
        }
    }

    close(reason) {
        if (this.closed) return;
        this.closed = true;
        try {
            this.socket.destroy();
        } catch (error) {
            // el socket ya estaba roto
        }
        this.emit('close', reason);
    }
}

module.exports = { Peer, HANDSHAKE_TIMEOUT_MS };
