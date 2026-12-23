const { BLOCK_TIME } = require('../blockchain');

// Enciende y apaga el minero del nodo. El reward siempre va a la dirección
// configurada: la app solo puede pausar o reanudar, nunca redirigir el pago.
function createMining({
    blockchain,
    miner,
    blockTime = BLOCK_TIME,
    onBlock = () => {},
    activo = false,
    puedeMinar = () => true,
    jitter = 0.2
}) {
    let timer = null;
    let ultimoBloqueAt = null;
    let bloquesMinados = 0;

    function minar() {
        if (!puedeMinar()) return null;

        try {
            const block = blockchain.minePendingTransactions(miner);
            ultimoBloqueAt = Date.now();
            bloquesMinados += 1;
            onBlock(block);
            return block;
        } catch (error) {
            console.error(`fallo al minar: ${error.message}`);
            return null;
        }
    }

    // El bloque se acuña al instante, así que dos mineros con el mismo
    // intervalo chocarían siempre: un poco de ruido los reparte.
    function espera() {
        const base = blockTime * 1000;
        return Math.round(base * (1 - jitter + Math.random() * 2 * jitter));
    }

    function programar() {
        timer = setTimeout(() => {
            if (!timer) return;
            minar();
            programar();
        }, espera());
        if (timer.unref) timer.unref();
    }

    function activar() {
        if (timer) return estado();
        timer = true;
        programar();
        return estado();
    }

    function desactivar() {
        if (timer) clearTimeout(timer);
        timer = null;
        return estado();
    }

    function alternar(encender) {
        const quiereMinar = typeof encender === 'boolean' ? encender : !timer;
        return quiereMinar ? activar() : desactivar();
    }

    function estado() {
        const hace = ultimoBloqueAt ? Math.max(0, Math.round((Date.now() - ultimoBloqueAt) / 1000)) : null;

        return {
            activo: Boolean(timer),
            minero: miner,
            blockTime,
            altura: blockchain.getHeight(),
            ultimoBloqueHace: hace,
            bloquesMinados,
            reward: blockchain.getTokenomics().nextBlockReward
        };
    }

    const api = { activar, desactivar, alternar, estado, minar };
    if (activo) activar();
    return api;
}

module.exports = { createMining };
