const fs = require('fs');
const path = require('path');

// Faucet: sin esto un usuario nuevo tiene 0 BLAST y no puede pagar un dominio.
// Emite BLAST de verdad (sube el suministro) con tres límites para que nadie lo
// vacíe: por dirección, por IP y un tope diario global.

const HORA = 60 * 60 * 1000;
const DIA = 24 * HORA;

const CONFIG = Object.freeze({
    enabled: process.env.FAUCET_ENABLED !== '0',
    amount: Number(process.env.FAUCET_AMOUNT || 10),
    perAddressMs: Number(process.env.FAUCET_ADDRESS_HOURS || 24) * HORA,
    perIpMs: Number(process.env.FAUCET_IP_HOURS || 6) * HORA,
    dailyCap: Number(process.env.FAUCET_DAILY_CAP || 500)
});

function ledgerPath(domainsFile) {
    if (!domainsFile) return null;
    return path.join(path.dirname(domainsFile), 'faucet.json');
}

function readLedger(file) {
    try {
        if (!file || !fs.existsSync(file)) return [];
        const data = JSON.parse(fs.readFileSync(file, 'utf8'));
        return Array.isArray(data.grants) ? data.grants : [];
    } catch (error) {
        return [];
    }
}

function writeLedger(file, grants) {
    if (!file) return false;

    try {
        const directorio = path.dirname(file);
        if (!fs.existsSync(directorio)) fs.mkdirSync(directorio, { recursive: true });
        fs.writeFileSync(`${file}.tmp`, JSON.stringify({ grants }, null, 2));
        fs.renameSync(`${file}.tmp`, file);
        return true;
    } catch (error) {
        console.error(`no se pudo guardar el faucet en ${file}: ${error.message}`);
        return false;
    }
}

function espera(ms) {
    const horas = Math.ceil(ms / HORA);
    return horas <= 1 ? '1 hora' : `${horas} horas`;
}

function createFaucet({ domainsFile, blockchain, config = CONFIG, now = () => Date.now() }) {
    const file = ledgerPath(domainsFile);

    function grants() {
        return readLedger(file);
    }

    function status(address) {
        const instante = now();
        const historial = grants();
        const delDia = historial.filter((g) => instante - new Date(g.at).getTime() < DIA);

        return {
            enabled: config.enabled,
            amount: config.amount,
            cooldownHours: Math.round(config.perAddressMs / HORA),
            remainingToday: Math.max(0, config.dailyCap - delDia.reduce((sum, g) => sum + Number(g.amount || 0), 0)),
            lastGrant: address
                ? historial.filter((g) => g.address === address.toLowerCase()).pop() || null
                : null
        };
    }

    function drip({ address, ip }) {
        if (!config.enabled) {
            return { ok: false, status: 503, error: 'El faucet está desactivado.' };
        }

        const instante = now();
        const historial = grants();
        const objetivo = String(address || '').toLowerCase();

        const porDireccion = historial.filter((g) => g.address === objetivo).pop();
        if (porDireccion && instante - new Date(porDireccion.at).getTime() < config.perAddressMs) {
            const falta = config.perAddressMs - (instante - new Date(porDireccion.at).getTime());
            return { ok: false, status: 429, error: `Esta dirección ya recibió BLAST. Espera ${espera(falta)}.` };
        }

        if (ip) {
            const porIp = historial.filter((g) => g.ip === ip).pop();
            if (porIp && instante - new Date(porIp.at).getTime() < config.perIpMs) {
                const falta = config.perIpMs - (instante - new Date(porIp.at).getTime());
                return { ok: false, status: 429, error: `Ya se pidió desde esta conexión. Espera ${espera(falta)}.` };
            }
        }

        const delDia = historial.filter((g) => instante - new Date(g.at).getTime() < DIA);
        const usadoHoy = delDia.reduce((sum, g) => sum + Number(g.amount || 0), 0);
        if (usadoHoy + config.amount > config.dailyCap) {
            return { ok: false, status: 429, error: 'El faucet ha repartido su cupo de hoy. Vuelve mañana.' };
        }

        // El faucet acuña del suministro: si el tope de 42 M está cerca, se
        // entrega solo lo que quede y, si no queda nada, no se acuña.
        const restante = typeof blockchain.getRemainingSupply === 'function'
            ? blockchain.getRemainingSupply()
            : config.amount;
        if (restante <= 0) {
            return { ok: false, status: 503, error: 'El suministro llegó a su tope de 42 M: el faucet ya no acuña.' };
        }

        const entrega = Math.min(config.amount, restante);
        const balance = blockchain.mintFromFaucet(objetivo, entrega);

        historial.push({ address: objetivo, ip: ip || null, amount: entrega, at: new Date(instante).toISOString() });

        const recientes = historial.filter((g) => instante - new Date(g.at).getTime() < 7 * DIA);
        writeLedger(file, recientes);

        return { ok: true, status: 200, amount: entrega, balance, remainingToday: Math.max(0, config.dailyCap - usadoHoy - entrega) };
    }

    // Entregas ya hechas a una dirección: la pantalla de ganancias las suma.
    function grantsFor(address) {
        const objetivo = String(address || '').toLowerCase();
        return grants().filter((g) => g.address === objetivo);
    }

    return { status, drip, grantsFor, config };
}

module.exports = { createFaucet, CONFIG };
