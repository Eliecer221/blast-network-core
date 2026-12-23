const { EventEmitter } = require('events');

// El protocolo P2P habla con un socket de net: 'data', 'write', 'destroy' y
// 'timeout'. Un WebSocket cumple ese contrato y además atraviesa los proxies
// de los hostings, que solo publican el 443 y no dejan entrar TCP crudo.
class WsSocket extends EventEmitter {
    constructor(ws, info = {}) {
        super();

        this.ws = ws;
        this.remoteAddress = info.remoteAddress || 'ws';
        this.remotePort = Number(info.remotePort) || 0;
        this.timer = null;

        ws.on('message', (data) => {
            this.emit('data', Buffer.isBuffer(data) ? data : Buffer.from(data));
        });
        ws.on('close', () => {
            this.clearTimer();
            this.emit('close');
        });
        ws.on('error', () => {
            this.clearTimer();
            this.emit('error');
        });
    }

    setNoDelay() {}

    setTimeout(ms) {
        this.clearTimer();
        if (ms > 0) this.timer = setTimeout(() => this.emit('timeout'), ms);
    }

    clearTimer() {
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
    }

    write(buffer) {
        if (this.ws.readyState !== 1) return false;
        this.ws.send(buffer, { binary: true });
        return true;
    }

    destroy() {
        this.clearTimer();
        try {
            this.ws.terminate();
        } catch (error) {
            // el socket ya estaba cerrado
        }
    }
}

module.exports = { WsSocket };
