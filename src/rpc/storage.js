const fs = require('fs');
const path = require('path');

// Un fichero solo es persistente si vive en un montaje distinto de la raíz.
// En Render el disco se monta en /data; sin disco, /data es una carpeta del
// contenedor y se borra en cada despliegue.
function isPersistentPath(file) {
    if (!file) return false;

    try {
        const target = path.resolve(path.dirname(file));
        const mounts = fs.readFileSync('/proc/self/mountinfo', 'utf8').split('\n');

        return mounts.some((line) => {
            const point = line.split(' ')[4];
            if (!point || point === '/') return false;
            return target === point || target.startsWith(`${point}/`);
        });
    } catch (error) {
        return false;
    }
}

// Un montaje no garantiza que sobreviva a un despliegue (puede ser un volumen
// temporal). El dato que no engaña es cuántos bloques se cargaron al arrancar.
function describeStorage(chainFile, { restoredBlocks = 0, lastSaveAt = null, domains = 0 } = {}) {
    if (!chainFile) {
        return { mode: 'memory', path: null, mount: false, restoredBlocks, lastSaveAt, domains };
    }

    return {
        mode: 'file',
        path: chainFile,
        mount: isPersistentPath(chainFile),
        restoredBlocks,
        lastSaveAt,
        domains
    };
}

module.exports = { isPersistentPath, describeStorage };
