const fs = require('fs');
const os = require('os');
const path = require('path');

const { readDomains, writeDomains } = require('./domainsState');

const directorio = fs.mkdtempSync(path.join(os.tmpdir(), 'blast-domains-state-'));

afterAll(() => fs.rmSync(directorio, { recursive: true, force: true }));

describe('dominios dentro del snapshot', () => {
    test('sin fichero no hay dominios', () => {
        expect(readDomains(path.join(directorio, 'no-existe.json'))).toEqual([]);
        expect(readDomains(null)).toEqual([]);
    });

    test('lo escrito se vuelve a leer igual', () => {
        const fichero = path.join(directorio, 'ida-y-vuelta.json');
        const dominios = [{ name: 'prueba.blast', owner: '0xabc', records: { ETH: '0xabc' } }];

        expect(writeDomains(fichero, dominios)).toBe(true);
        expect(readDomains(fichero)).toEqual(dominios);
    });

    test('crea el directorio si falta', () => {
        const fichero = path.join(directorio, 'sub', 'carpeta', 'domains.json');
        expect(writeDomains(fichero, [{ name: 'a.blast' }])).toBe(true);
        expect(readDomains(fichero)).toHaveLength(1);
    });

    test('no escribe nada si la lista viene vacía', () => {
        expect(writeDomains(path.join(directorio, 'vacio.json'), [])).toBe(false);
        expect(fs.existsSync(path.join(directorio, 'vacio.json'))).toBe(false);
    });

    test('un fichero corrupto no tumba el arranque', () => {
        const fichero = path.join(directorio, 'corrupto.json');
        fs.writeFileSync(fichero, '{ esto no es json');

        expect(readDomains(fichero)).toEqual([]);
    });

    test('un JSON válido sin lista de dominios devuelve vacío', () => {
        const fichero = path.join(directorio, 'sin-lista.json');
        fs.writeFileSync(fichero, JSON.stringify({ otra: 'cosa' }));

        expect(readDomains(fichero)).toEqual([]);
    });
});
