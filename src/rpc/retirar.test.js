const http = require('http');

const { app, server } = require('./server');

let baseUrl;

function pedir(ruta, opciones = {}) {
    return new Promise((resolve, reject) => {
        const request = http.request(`${baseUrl}${ruta}`, opciones, (response) => {
            let datos = '';
            response.on('data', (trozo) => { datos += trozo; });
            response.on('end', () => resolve({ estado: response.statusCode, tipo: response.headers['content-type'], cuerpo: datos }));
        });
        request.on('error', reject);
        if (opciones.body) request.write(opciones.body);
        request.end();
    });
}

beforeAll((done) => {
    server.listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        done();
    });
});

afterAll((done) => {
    server.close(done);
});

describe('modo retiro', () => {
    test('sirve la página en /retirar', async () => {
        const respuesta = await pedir('/retirar');

        expect(respuesta.estado).toBe(200);
        expect(respuesta.tipo).toContain('text/html');
        expect(respuesta.cuerpo).toContain('Modo retiro');
        expect(respuesta.cuerpo).toContain('No convierte a euros, USDT ni MATIC');
    });

    test('la app sigue igual en la raíz', async () => {
        const respuesta = await pedir('/', { headers: { Accept: 'text/html' } });

        expect(respuesta.estado).toBe(200);
        expect(respuesta.cuerpo).toContain('id="view-minado"');
        expect(respuesta.cuerpo).not.toContain('Modo retiro');
    });

    test('cotiza sin tocar el estado del nodo', async () => {
        const cuerpo = JSON.stringify({
            address: '0x' + 'cd'.repeat(20),
            destino: '0x' + 'ab'.repeat(20),
            cantidad: 100
        });

        const respuesta = await pedir('/api/withdraw/quote', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(cuerpo) },
            body: cuerpo
        });

        const datos = JSON.parse(respuesta.cuerpo);
        expect(respuesta.estado).toBe(200);
        expect(datos.comision).toBe(1);
        expect(datos.total).toBe(101);
        // Sin saldo en la cuenta de prueba, no se puede retirar.
        expect(datos.ok).toBe(false);
        expect(datos.errores.join(' ')).toContain('Faltan');
    });
});
