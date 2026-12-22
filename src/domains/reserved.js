const { DomainRegistry } = (() => ({ DomainRegistry: require('./registry').DomainRegistry }))();

// Nombres del sistema que se reservan al primer arranque a nombre de la wallet
// madre. Se reservan desde el nodo (sin firma) porque el nodo es dueño del
// estado: pedir la clave privada de la wallet madre para esto no aporta nada.
const RESERVED_NAMES = [
    'blastnetwork',
    'blastpad',
    'blastwallet',
    'blastswap',
    'blastbridge',
    'blastnft',
    'blaststaking',
    'blastnode',
    'blastminer',
    'blastpool',
    'blastexplorer',
    'blast',
    'network',
    'node',
    'miner',
    'pool',
    'explorer',
    'wallet',
    'docs',
    'api',
    'rpc',
    'faucet'
];

const RESERVED_YEARS = 100;

function reserveSystemDomains({ domainsFile, owner, names = RESERVED_NAMES }) {
    const creados = [];
    const omitidos = [];

    if (!domainsFile || !owner) return { creados, omitidos };

    const registry = new DomainRegistry(domainsFile);

    for (const base of names) {
        const name = `${base}.blast`;
        const actual = registry.getDomainInfo(name);

        if (actual) {
            omitidos.push(name);
            continue;
        }

        try {
            registry.registerDomain(name, owner);
            const domain = registry.getDomainInfo(name);
            domain.expirationDate = new Date(Date.now() + RESERVED_YEARS * 365 * 24 * 60 * 60 * 1000).toISOString();
            registry.saveDomains();
            creados.push(name);
        } catch (error) {
            omitidos.push(name);
        }
    }

    return { creados, omitidos };
}

module.exports = { RESERVED_NAMES, RESERVED_YEARS, reserveSystemDomains };
