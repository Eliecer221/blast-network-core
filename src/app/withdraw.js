const { isValidAddress } = require('../blockchain');

const DECIMALES = 6;

function redondear(valor) {
    return Number(Number(valor || 0).toFixed(DECIMALES));
}

// Cotiza un retiro sin tocar la cadena. El destino recibe la cantidad íntegra y
// la comisión de red se suma aparte al cargo del origen, igual que en Enviar.
function cotizarRetiro({ saldo, cantidad, feeRate, destino, origen }) {
    const monto = Number(cantidad);
    const disponible = Number(saldo) || 0;
    const tasa = Number(feeRate) || 0;
    const errores = [];

    if (!isValidAddress(destino)) {
        errores.push('La dirección de destino no es válida.');
    } else if (isValidAddress(origen) && String(origen).toLowerCase() === String(destino).toLowerCase()) {
        errores.push('El destino es la misma cuenta que firma el retiro.');
    }

    const cantidadValida = Number.isFinite(monto) && monto > 0;
    if (!cantidadValida) {
        errores.push('La cantidad debe ser mayor que cero.');
    }

    const comision = cantidadValida ? monto * tasa : 0;
    const total = cantidadValida ? monto + comision : 0;

    if (cantidadValida && total > disponible) {
        errores.push(`Faltan ${redondear(total - disponible)} BLAST: la comisión del ${redondear(tasa * 100)} % se cobra aparte.`);
    }

    return {
        ok: errores.length === 0,
        errores,
        cantidad: redondear(cantidadValida ? monto : 0),
        comision: redondear(comision),
        total: redondear(total),
        maximo: redondear(disponible / (1 + tasa)),
        saldo: redondear(disponible),
        feeRate: tasa
    };
}

module.exports = { cotizarRetiro, redondear };
