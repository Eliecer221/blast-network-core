const { cotizarRetiro } = require('./withdraw');

const DESTINO = '0x' + 'ab'.repeat(20);
const ORIGEN = '0x' + 'cd'.repeat(20);

describe('cotización de retiro', () => {
    test('separa la comisión del 1 % y deja la cantidad íntegra al destino', () => {
        const cotizacion = cotizarRetiro({
            saldo: 5000,
            cantidad: 1000,
            feeRate: 0.01,
            destino: DESTINO,
            origen: ORIGEN
        });

        expect(cotizacion.ok).toBe(true);
        expect(cotizacion.cantidad).toBe(1000);
        expect(cotizacion.comision).toBe(10);
        expect(cotizacion.total).toBe(1010);
    });

    test('rechaza el retiro si falta para la comisión', () => {
        const cotizacion = cotizarRetiro({
            saldo: 1000,
            cantidad: 1000,
            feeRate: 0.01,
            destino: DESTINO,
            origen: ORIGEN
        });

        expect(cotizacion.ok).toBe(false);
        expect(cotizacion.errores[0]).toContain('Faltan 10 BLAST');
    });

    test('el máximo deja hueco para la comisión', () => {
        const cotizacion = cotizarRetiro({
            saldo: 1010,
            cantidad: 1000,
            feeRate: 0.01,
            destino: DESTINO,
            origen: ORIGEN
        });

        expect(cotizacion.maximo).toBe(1000);
        expect(cotizacion.ok).toBe(true);
    });

    test('rechaza destinos inválidos, cantidades no positivas y el propio origen', () => {
        const invalido = cotizarRetiro({ saldo: 100, cantidad: 10, feeRate: 0.01, destino: '0x123', origen: ORIGEN });
        expect(invalido.ok).toBe(false);
        expect(invalido.errores.join(' ')).toContain('destino no es válida');

        const cero = cotizarRetiro({ saldo: 100, cantidad: 0, feeRate: 0.01, destino: DESTINO, origen: ORIGEN });
        expect(cero.ok).toBe(false);
        expect(cero.errores.join(' ')).toContain('mayor que cero');

        const mismo = cotizarRetiro({ saldo: 100, cantidad: 10, feeRate: 0.01, destino: ORIGEN, origen: ORIGEN });
        expect(mismo.ok).toBe(false);
        expect(mismo.errores.join(' ')).toContain('misma cuenta');
    });

    test('con saldo cero no se puede retirar nada', () => {
        const cotizacion = cotizarRetiro({ saldo: 0, cantidad: 1, feeRate: 0.01, destino: DESTINO, origen: ORIGEN });

        expect(cotizacion.ok).toBe(false);
        expect(cotizacion.maximo).toBe(0);
    });
});
