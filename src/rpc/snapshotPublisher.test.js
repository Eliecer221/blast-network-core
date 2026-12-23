const { publicarSnapshot, iniciarPublicador } = require('./snapshotPublisher');

const SNAPSHOT = { baseHeight: 10, blocks: [{ index: 11 }, { index: 12 }], domains: [{ name: 'blastnetwork.blast' }] };

function githubFalso({ ramaExiste = true } = {}) {
    const llamadas = [];

    const fetchImpl = async (url, opciones) => {
        const ruta = url.replace('https://api.github.com', '');
        llamadas.push({ metodo: opciones.method, ruta, cuerpo: opciones.body ? JSON.parse(opciones.body) : null });

        const responder = (status, data) => ({
            ok: status < 400,
            status,
            text: async () => (data === null ? '' : JSON.stringify(data))
        });

        if (ruta.endsWith('/git/blobs')) return responder(201, { sha: 'blob-1' });
        if (ruta.endsWith('/git/trees')) return responder(201, { sha: 'arbol-1' });
        if (ruta.endsWith('/git/commits')) return responder(201, { sha: 'commit-1' });
        if (ruta.startsWith('/repos/x/y/git/ref/heads/')) {
            return ramaExiste ? responder(200, { ref: 'refs/heads/chain-state' }) : responder(404, { message: 'Not Found' });
        }
        if (ruta.endsWith('/git/refs')) return responder(201, { ref: 'refs/heads/chain-state' });
        if (ruta.includes('/git/refs/heads/')) return responder(200, { ref: 'refs/heads/chain-state' });

        return responder(500, { message: `ruta inesperada: ${ruta}` });
    };

    return { fetchImpl, llamadas };
}

describe('publicación del snapshot en GitHub', () => {
    test('crea blob, árbol y commit huérfano, y mueve la rama con force', async () => {
        const { fetchImpl, llamadas } = githubFalso();

        const resultado = await publicarSnapshot({
            token: 'token', repo: 'x/y', branch: 'chain-state', snapshot: SNAPSHOT, fetchImpl
        });

        expect(resultado).toEqual({ commit: 'commit-1', altura: 12, bytes: JSON.stringify(SNAPSHOT).length });
        expect(llamadas.map((l) => l.metodo)).toEqual(['POST', 'POST', 'POST', 'GET', 'PATCH']);

        const commit = llamadas.find((l) => l.ruta.endsWith('/git/commits')).cuerpo;
        expect(commit.parents).toEqual([]);
        expect(commit.tree).toBe('arbol-1');

        const arbol = llamadas.find((l) => l.ruta.endsWith('/git/trees')).cuerpo;
        expect(arbol.tree[0].path).toBe('snapshot/chain.json');

        const movimiento = llamadas.find((l) => l.metodo === 'PATCH').cuerpo;
        expect(movimiento).toEqual({ sha: 'commit-1', force: true });
    });

    test('si la rama no existe, la crea', async () => {
        const { fetchImpl, llamadas } = githubFalso({ ramaExiste: false });

        await publicarSnapshot({ token: 'token', repo: 'x/y', branch: 'chain-state', snapshot: SNAPSHOT, fetchImpl });

        const creacion = llamadas.find((l) => l.ruta.endsWith('/git/refs'));
        expect(creacion.metodo).toBe('POST');
        expect(creacion.cuerpo.ref).toBe('refs/heads/chain-state');
    });

    test('un error de GitHub se explica, no se traga', async () => {
        const fetchImpl = async () => ({
            ok: false,
            status: 401,
            text: async () => JSON.stringify({ message: 'Bad credentials' })
        });

        await expect(publicarSnapshot({ token: 'malo', repo: 'x/y', snapshot: SNAPSHOT, fetchImpl }))
            .rejects.toThrow('Bad credentials');
    });

    test('sin token no se publica', async () => {
        await expect(publicarSnapshot({ token: '', repo: 'x/y', snapshot: SNAPSHOT }))
            .rejects.toThrow('token');
    });
});

describe('publicador periódico', () => {
    test('sin token no se activa', () => {
        expect(iniciarPublicador({ intervaloMs: 1000, token: '', repo: 'x/y', snapshot: () => SNAPSHOT })).toBeNull();
    });

    test('publica y avisa; si falla, no tumba el nodo', async () => {
        const avisos = [];
        const { fetchImpl } = githubFalso();
        const publicador = iniciarPublicador({
            intervaloMs: 60000,
            token: 'token',
            repo: 'x/y',
            snapshot: () => SNAPSHOT,
            fetchImpl,
            log: (mensaje) => avisos.push(mensaje)
        });

        const resultado = await publicador.publicar();
        publicador.detener();

        expect(resultado.altura).toBe(12);
        expect(avisos[0]).toContain('snapshot publicado');

        const roto = iniciarPublicador({
            intervaloMs: 60000,
            token: 'token',
            repo: 'x/y',
            snapshot: () => SNAPSHOT,
            fetchImpl: async () => { throw new Error('sin red'); },
            log: (mensaje) => avisos.push(mensaje)
        });

        await expect(roto.publicar()).resolves.toBeNull();
        roto.detener();
        expect(avisos[avisos.length - 1]).toContain('sin red');
    });
});

describe('estado del publicador', () => {
    test('informa la última publicación y cuánto hace', async () => {
        const publicador = iniciarPublicador({
            intervaloMs: 60000,
            token: 'token',
            repo: 'x/y',
            snapshot: async () => SNAPSHOT,
            fetchImpl: githubFalso().fetchImpl,
            log: () => {}
        });

        expect(publicador.estado()).toEqual({ activa: true, ultimaAltura: null, haceSegundos: null });

        await publicador.publicar();
        const estado = publicador.estado();

        expect(estado.activa).toBe(true);
        expect(estado.ultimaAltura).toBe(12);
        expect(estado.haceSegundos).toBeGreaterThanOrEqual(0);
        expect(estado.haceSegundos).toBeLessThan(5);

        publicador.detener();
    });

    test('sin token no hay publicador', () => {
        expect(iniciarPublicador({ intervaloMs: 1000, token: null, repo: 'x/y', snapshot: async () => ({}) })).toBeNull();
    });
});
