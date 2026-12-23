const API = 'https://api.github.com';

// Publica el snapshot en la rama chain-state con la API de Git de GitHub.
// El nodo lo hace por su cuenta porque el cron de Actions no es fiable para
// intervalos cortos: en este repositorio no llegó a ejecutarse ni una vez, así
// que cada despliegue restauraba una cadena vieja.
//
// Cada publicación crea un commit huérfano y mueve la rama con force, igual que
// el workflow: la rama siempre tiene un único commit y no crece la historia.

async function llamar(fetchImpl, token, metodo, ruta, cuerpo) {
    const respuesta = await fetchImpl(`${API}${ruta}`, {
        method: metodo,
        headers: {
            authorization: `Bearer ${token}`,
            accept: 'application/vnd.github+json',
            'content-type': 'application/json',
            'user-agent': 'blast-network-core'
        },
        body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo)
    });

    const texto = await respuesta.text();
    const data = texto ? JSON.parse(texto) : null;

    if (respuesta.status === 404) return { status: 404, data: null };

    if (!respuesta.ok) {
        const motivo = (data && data.message) || texto || `HTTP ${respuesta.status}`;
        throw new Error(`GitHub ${metodo} ${ruta} → ${respuesta.status}: ${motivo}`);
    }

    return { status: respuesta.status, data };
}

async function publicarSnapshot({
    token,
    repo,
    branch = 'chain-state',
    snapshot,
    mensaje,
    fetchImpl = fetch
}) {
    if (!token) throw new Error('Falta el token de GitHub');
    if (!repo) throw new Error('Falta el repositorio');

    const contenido = JSON.stringify(snapshot);
    const altura = (snapshot.baseHeight || 0) + (snapshot.blocks || []).length;

    const blob = await llamar(fetchImpl, token, 'POST', `/repos/${repo}/git/blobs`, {
        content: contenido,
        encoding: 'utf-8'
    });

    const arbol = await llamar(fetchImpl, token, 'POST', `/repos/${repo}/git/trees`, {
        tree: [{ path: 'snapshot/chain.json', mode: '100644', type: 'blob', sha: blob.data.sha }]
    });

    const commit = await llamar(fetchImpl, token, 'POST', `/repos/${repo}/git/commits`, {
        message: mensaje || `snapshot altura ${altura} · ${new Date().toISOString()}`,
        tree: arbol.data.sha,
        parents: []
    });

    const existente = await llamar(fetchImpl, token, 'GET', `/repos/${repo}/git/ref/heads/${branch}`);

    if (existente.status === 404) {
        await llamar(fetchImpl, token, 'POST', `/repos/${repo}/git/refs`, {
            ref: `refs/heads/${branch}`,
            sha: commit.data.sha
        });
    } else {
        await llamar(fetchImpl, token, 'PATCH', `/repos/${repo}/git/refs/heads/${branch}`, {
            sha: commit.data.sha,
            force: true
        });
    }

    return { commit: commit.data.sha, altura, bytes: Buffer.byteLength(contenido) };
}

function iniciarPublicador({
    intervaloMs,
    token,
    repo,
    branch = 'chain-state',
    snapshot,
    fetchImpl = fetch,
    log = console.log
}) {
    if (!token) return null;

    let enCurso = false;
    let ultimoExito = null;
    let ultimaAltura = null;

    async function publicar() {
        if (enCurso) return null;
        enCurso = true;

        try {
            const datos = await snapshot();
            const resultado = await publicarSnapshot({ token, repo, branch, snapshot: datos, fetchImpl });

            ultimoExito = Date.now();
            ultimaAltura = resultado.altura;

            log(`snapshot publicado: altura ${resultado.altura} (${Math.round(resultado.bytes / 1024)} KB)`);
            return resultado;
        } catch (error) {
            log(`no se pudo publicar el snapshot: ${error.message}`);
            return null;
        } finally {
            enCurso = false;
        }
    }

    const temporizador = setInterval(publicar, intervaloMs);
    if (temporizador.unref) temporizador.unref();

    return {
        publicar,
        // Visible en /health: si el token caduca, el respaldo se para en silencio.
        estado: () => ({
            activa: true,
            ultimaAltura,
            haceSegundos: ultimoExito === null ? null : Math.round((Date.now() - ultimoExito) / 1000)
        }),
        detener: () => clearInterval(temporizador)
    };
}

module.exports = { publicarSnapshot, iniciarPublicador };
