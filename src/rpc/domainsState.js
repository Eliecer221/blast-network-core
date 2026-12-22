const fs = require('fs');
const path = require('path');

// Los dominios viajan en el mismo snapshot que la cadena: en el plan free no hay
// disco, y un dominio pagado no puede evaporarse en el siguiente deploy.

function readDomains(domainsFile) {
    try {
        if (!domainsFile || !fs.existsSync(domainsFile)) return [];
        const data = JSON.parse(fs.readFileSync(domainsFile, 'utf8'));
        return Array.isArray(data.domains) ? data.domains : [];
    } catch (error) {
        console.error(`no se pudieron leer los dominios de ${domainsFile}: ${error.message}`);
        return [];
    }
}

function writeDomains(domainsFile, domains) {
    if (!domainsFile || !Array.isArray(domains) || domains.length === 0) return false;

    try {
        const directorio = path.dirname(domainsFile);
        if (!fs.existsSync(directorio)) fs.mkdirSync(directorio, { recursive: true });
        fs.writeFileSync(`${domainsFile}.tmp`, JSON.stringify({ domains }, null, 2));
        fs.renameSync(`${domainsFile}.tmp`, domainsFile);
        return true;
    } catch (error) {
        console.error(`no se pudieron guardar los dominios en ${domainsFile}: ${error.message}`);
        return false;
    }
}

module.exports = { readDomains, writeDomains };
