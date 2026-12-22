const fs = require('fs');
const os = require('os');
const path = require('path');

const { DomainRegistry } = require('./registry');
const { reserveSystemDomains, RESERVED_NAMES } = require('./reserved');

const directorio = fs.mkdtempSync(path.join(os.tmpdir(), 'blast-reserved-'));
const DUEÑO = '0xb8AE095350e8B141204b4bD61894be08EFed54fc';

afterAll(() => fs.rmSync(directorio, { recursive: true, force: true }));

describe('dominios del sistema', () => {
    test('se reservan a nombre de la wallet madre', () => {
        const fichero = path.join(directorio, 'uno', 'domains.json');
        const { creados, omitidos } = reserveSystemDomains({ domainsFile: fichero, owner: DUEÑO });

        expect(omitidos).toHaveLength(0);
        expect(creados).toHaveLength(RESERVED_NAMES.length);

        const registry = new DomainRegistry(fichero);
        const principal = registry.getDomainInfo('blastnetwork.blast');

        expect(principal.owner).toBe(DUEÑO);
        expect(registry.getDomainInfo('blastwallet.blast').owner).toBe(DUEÑO);
    });

    test('no caducan a corto plazo', () => {
        const fichero = path.join(directorio, 'dos', 'domains.json');
        reserveSystemDomains({ domainsFile: fichero, owner: DUEÑO });

        const domain = new DomainRegistry(fichero).getDomainInfo('blastnetwork.blast');
        const años = (new Date(domain.expirationDate) - Date.now()) / (365 * 24 * 60 * 60 * 1000);

        expect(años).toBeGreaterThan(90);
    });

    test('es idempotente: no toca lo que ya existe', () => {
        const fichero = path.join(directorio, 'tres', 'domains.json');
        reserveSystemDomains({ domainsFile: fichero, owner: DUEÑO });

        const segunda = reserveSystemDomains({ domainsFile: fichero, owner: '0x1111111111111111111111111111111111111111' });

        expect(segunda.creados).toHaveLength(0);
        expect(segunda.omitidos).toHaveLength(RESERVED_NAMES.length);
        expect(new DomainRegistry(fichero).getDomainInfo('blastnetwork.blast').owner).toBe(DUEÑO);
    });

    test('sin dueño no reserva nada', () => {
        const { creados, omitidos } = reserveSystemDomains({ domainsFile: path.join(directorio, 'x.json'), owner: null });

        expect(creados).toHaveLength(0);
        expect(omitidos).toHaveLength(0);
    });
});

describe('liberación de dominios caducados', () => {
    function registroCon(nombre, expiracion) {
        const fichero = path.join(directorio, `cad-${Math.random()}`, 'domains.json');
        const registry = new DomainRegistry(fichero);
        registry.registerDomain(nombre, '0x2222222222222222222222222222222222222222');

        const domain = registry.getDomainInfo(nombre);
        domain.expirationDate = expiracion;
        registry.saveDomains();

        return { registry: new DomainRegistry(fichero), fichero };
    }

    const haceDias = (dias) => new Date(Date.now() - dias * 24 * 60 * 60 * 1000).toISOString();

    test('recién caducado sigue en gracia y no se puede reclamar', () => {
        const { registry } = registroCon('gracia.blast', haceDias(3));

        expect(registry.isExpired(registry.getDomainInfo('gracia.blast'))).toBe(true);
        expect(registry.isReleasable(registry.getDomainInfo('gracia.blast'))).toBe(false);
        expect(() => registry.registerDomain('gracia.blast', '0x3333333333333333333333333333333333333333'))
            .toThrow(/periodo de gracia/);
    });

    test('caducado fuera de gracia se puede reclamar', () => {
        const { registry } = registroCon('libre.blast', haceDias(60));
        const domain = registry.getDomainInfo('libre.blast');

        expect(registry.isReleasable(domain)).toBe(true);

        registry.registerDomain('libre.blast', '0x3333333333333333333333333333333333333333');

        expect(registry.getDomainInfo('libre.blast').owner).toBe('0x3333333333333333333333333333333333333333');
    });

    test('la fecha de liberación son 30 días tras la caducidad', () => {
        const { registry } = registroCon('plazo.blast', haceDias(1));
        const domain = registry.getDomainInfo('plazo.blast');

        const dias = (registry.getReleaseDate(domain) - new Date(domain.expirationDate)) / (24 * 60 * 60 * 1000);

        expect(Math.round(dias)).toBe(30);
    });

    test('un dominio vigente no se puede reclamar', () => {
        const { registry } = registroCon('vigente.blast', new Date(Date.now() + 86400000).toISOString());

        expect(registry.isExpired(registry.getDomainInfo('vigente.blast'))).toBe(false);
        expect(() => registry.registerDomain('vigente.blast', '0x3333333333333333333333333333333333333333'))
            .toThrow(/ya está registrado/);
    });
});
