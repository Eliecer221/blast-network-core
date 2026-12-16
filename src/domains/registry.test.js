const fs = require('fs');
const os = require('os');
const path = require('path');

const { DomainRegistry } = require('./registry');

describe('registro de dominios en disco', () => {
    const directory = path.join(os.tmpdir(), `blast-domains-${process.pid}`, 'nested');
    const file = path.join(directory, 'domains.json');

    afterAll(() => {
        fs.rmSync(path.dirname(directory), { recursive: true, force: true });
    });

    test('guarda en la ruta configurada, aunque la carpeta no exista', () => {
        const registry = new DomainRegistry(file);
        registry.registerDomain('ana.blast', '0x1111111111111111111111111111111111111111');

        expect(fs.existsSync(file)).toBe(true);

        const reloaded = new DomainRegistry(file);
        expect(reloaded.getDomainInfo('ana.blast').owner).toBe('0x1111111111111111111111111111111111111111');
    });

    test('un segundo registro se acumula en el mismo fichero', () => {
        const registry = new DomainRegistry(file);
        registry.registerDomain('otro.blast', '0x2222222222222222222222222222222222222222');

        const reloaded = new DomainRegistry(file);
        expect(reloaded.getAllDomains()).toHaveLength(2);
    });
});
