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

function describeStorage(chainFile) {
    if (!chainFile) {
        return { mode: 'memory', path: null, persistent: false };
    }

    const persistent = isPersistentPath(chainFile);
    return {
        mode: persistent ? 'disk' : 'ephemeral',
        path: chainFile,
        persistent
    };
}

module.exports = { isPersistentPath, describeStorage };
