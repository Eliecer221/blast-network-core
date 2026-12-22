const fs = require('fs');
const os = require('os');
const path = require('path');

const { isPersistentPath, describeStorage } = require('./storage');

describe('deteccion de almacenamiento persistente', () => {
    test('sin fichero configurado, todo vive en memoria', () => {
        expect(describeStorage(null)).toEqual({ mode: 'memory', path: null, mount: false, restoredBlocks: 0, lastSaveAt: null, domains: 0 });
        expect(describeStorage('')).toEqual({ mode: 'memory', path: null, mount: false, restoredBlocks: 0, lastSaveAt: null, domains: 0 });
    });

    test('una carpeta normal del contenedor no es persistente', () => {
        const file = path.join(os.tmpdir(), `blast-storage-${process.pid}`, 'chain.json');

        expect(isPersistentPath(file)).toBe(false);
        expect(describeStorage(file, { restoredBlocks: 7, lastSaveAt: '2026-01-01T00:00:00.000Z' })).toEqual({
            mode: 'file',
            path: file,
            mount: false,
            restoredBlocks: 7,
            lastSaveAt: '2026-01-01T00:00:00.000Z',
            domains: 0
        });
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
