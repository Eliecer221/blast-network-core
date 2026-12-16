const fs = require('fs');
const os = require('os');
const path = require('path');

const { isPersistentPath, describeStorage } = require('./storage');

describe('deteccion de almacenamiento persistente', () => {
    test('sin fichero configurado, todo vive en memoria', () => {
        expect(describeStorage(null)).toEqual({ mode: 'memory', path: null, persistent: false });
        expect(describeStorage('')).toEqual({ mode: 'memory', path: null, persistent: false });
    });

    test('una carpeta normal del contenedor no es persistente', () => {
        const file = path.join(os.tmpdir(), `blast-storage-${process.pid}`, 'chain.json');

        expect(isPersistentPath(file)).toBe(false);
        expect(describeStorage(file)).toEqual({ mode: 'ephemeral', path: file, persistent: false });
    });

    test('no revienta si el sistema no expone los montajes', () => {
        const original = fs.readFileSync;
        fs.readFileSync = () => { throw new Error('sin /proc'); };

        try {
            expect(isPersistentPath('/data/chain.json')).toBe(false);
        } finally {
            fs.readFileSync = original;
        }
    });
});
