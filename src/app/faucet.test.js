const fs = require('fs');
const os = require('os');
const path = require('path');

const { createFaucet } = require('./faucet');

const directorio = fs.mkdtempSync(path.join(os.tmpdir(), 'blast-faucet-'));
// Cada caso usa su propia carpeta: el libro del faucet vive junto a los dominios.
const carpetas = Array.from({ length: 20 }, (_, i) => String(i));

function registroFalso() {
    const saldos = new Map();
    const emitido = { total: 0 };

    return {
        saldos,
        emitido,
        mintFromFaucet(address, amount) {
            saldos.set(address, (saldos.get(address) || 0) + amount);
            emitido.total += amount;
            return saldos.get(address);
        }
    };
}

function nuevoFaucet(opciones = {}) {
    let instante = Date.parse('2026-01-01T00:00:00.000Z');
    const config = {
        enabled: true,
        amount: 10,
        perAddressMs: 24 * 60 * 60 * 1000,
        perIpMs: 6 * 60 * 60 * 1000,
        dailyCap: 500,
        ...opciones
    };
    const blockchain = opciones.blockchain || registroFalso();
    const faucet = createFaucet({
        domainsFile: path.join(directorio, `caso-${carpetas.shift()}`, 'domains.json'),
        blockchain,
        config,
        now: () => instante
    });

    return { faucet, blockchain, avanzar: (ms) => { instante += ms; } };
}

afterAll(() => fs.rmSync(directorio, { recursive: true, force: true }));

describe('faucet', () => {
    test('entrega la cantidad configurada y la anota como emisión', () => {
        const { faucet, blockchain } = nuevoFaucet();
        const resultado = faucet.drip({ address: '0xabc', ip: '1.1.1.1' });

        expect(resultado.ok).toBe(true);
        expect(resultado.amount).toBe(10);
        expect(blockchain.saldos.get('0xabc')).toBe(10);
        expect(blockchain.emitido.total).toBe(10);
    });

    test('la misma dirección no puede pedir dos veces seguidas', () => {
        const { faucet } = nuevoFaucet();
        faucet.drip({ address: '0xabc', ip: '1.1.1.1' });

        const segundo = faucet.drip({ address: '0xabc', ip: '2.2.2.2' });

        expect(segundo.ok).toBe(false);
        expect(segundo.status).toBe(429);
        expect(segundo.error).toContain('Espera');
    });

    test('la misma IP no puede pedir para varias direcciones', () => {
        const { faucet } = nuevoFaucet();
        faucet.drip({ address: '0xabc', ip: '9.9.9.9' });

        const segundo = faucet.drip({ address: '0xdef', ip: '9.9.9.9' });

        expect(segundo.ok).toBe(false);
        expect(segundo.error).toContain('conexión');
    });

    test('pasadas 24 horas la dirección puede volver a pedir', () => {
        const { faucet, avanzar } = nuevoFaucet();
        faucet.drip({ address: '0xabc', ip: '1.1.1.1' });
        avanzar(25 * 60 * 60 * 1000);

        expect(faucet.drip({ address: '0xabc', ip: '3.3.3.3' }).ok).toBe(true);
    });

    test('respeta el cupo diario global', () => {
        const { faucet } = nuevoFaucet({ dailyCap: 15 });

        expect(faucet.drip({ address: '0x1', ip: '1' }).ok).toBe(true);

        const segundo = faucet.drip({ address: '0x2', ip: '2' });
        expect(segundo.ok).toBe(false);
        expect(segundo.error).toContain('cupo de hoy');
    });

    test('desactivado no entrega nada', () => {
        const { faucet, blockchain } = nuevoFaucet({ enabled: false });
        const resultado = faucet.drip({ address: '0xabc', ip: '1.1.1.1' });

        expect(resultado.ok).toBe(false);
        expect(resultado.status).toBe(503);
        expect(blockchain.saldos.size).toBe(0);
    });

    test('los límites sobreviven a un reinicio', () => {
        const fichero = path.join(directorio, 'persistente', 'domains.json');
        const blockchain = registroFalso();
        const config = { enabled: true, amount: 10, perAddressMs: 86400000, perIpMs: 21600000, dailyCap: 500 };

        createFaucet({ domainsFile: fichero, blockchain, config }).drip({ address: '0xabc', ip: '1.1.1.1' });

        const reiniciado = createFaucet({ domainsFile: fichero, blockchain, config });
        expect(reiniciado.drip({ address: '0xabc', ip: '2.2.2.2' }).ok).toBe(false);
    });

    test('el estado informa cantidad, cupo y último premio', () => {
        const { faucet } = nuevoFaucet();
        faucet.drip({ address: '0xABC', ip: '1.1.1.1' });

        const estado = faucet.status('0xabc');

        expect(estado.amount).toBe(10);
        expect(estado.remainingToday).toBe(490);
        expect(estado.lastGrant.address).toBe('0xabc');
    });
});

describe('faucet y tope de suministro', () => {
    // Registro falso que se queda sin suministro: primero quedan 4 BLAST.
    function registroAlTope(restanteInicial) {
        const registro = registroFalso();
        let restante = restanteInicial;

        return {
            ...registro,
            getRemainingSupply: () => restante,
            mintFromFaucet(address, amount) {
                const entrega = Math.min(amount, restante);
                restante -= entrega;
                return registro.mintFromFaucet(address, entrega);
            }
        };
    }

    test('entrega solo lo que queda antes del tope', () => {
        const blockchain = registroAlTope(4);
        const { faucet } = nuevoFaucet({ blockchain });

        const resultado = faucet.drip({ address: '0xabc', ip: '1.1.1.1' });

        expect(resultado.ok).toBe(true);
        expect(resultado.amount).toBe(4);
        expect(blockchain.getRemainingSupply()).toBe(0);
    });

    test('con el tope alcanzado el faucet ya no acuña', () => {
        const { faucet } = nuevoFaucet({ blockchain: registroAlTope(0) });

        const resultado = faucet.drip({ address: '0xabc', ip: '1.1.1.1' });

        expect(resultado.ok).toBe(false);
        expect(resultado.status).toBe(503);
        expect(resultado.error).toMatch(/tope de 42 M/);
    });
});
