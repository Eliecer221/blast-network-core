const crypto = require('crypto');
const express = require('express');

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const HASH = /^0x[0-9a-fA-F]{64}$/;

function txHash(tx) {
    if (tx.hash) return String(tx.hash).replace(/^0x/, '');
    return crypto.createHash('sha256').update(JSON.stringify(tx)).digest('hex');
}

function escape(value) {
    return String(value === undefined || value === null ? '' : value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function short(value, size = 10) {
    const text = String(value || '');
    return text.length <= size * 2 ? text : `${text.slice(0, size)}…${text.slice(-size)}`;
}

function ago(timestamp) {
    const seconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
    if (seconds < 60) return `hace ${seconds}s`;
    if (seconds < 3600) return `hace ${Math.floor(seconds / 60)}m`;
    if (seconds < 86400) return `hace ${Math.floor(seconds / 3600)}h`;
    return `hace ${Math.floor(seconds / 86400)}d`;
}

function amount(value) {
    return Number(value || 0).toLocaleString('es-ES', { maximumFractionDigits: 6 });
}

function page(title, body) {
    return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)} · BLAST Network</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #F8F9FA; color: #191C20;
         font: 15px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  header { background: #0037B0; color: #fff; padding: 14px 16px; }
  header a { color: #fff; text-decoration: none; font-weight: 700; }
  header span { opacity: .75; font-weight: 400; margin-left: 6px; }
  header nav { float: right; }
  header nav a { margin-left: 14px; font-weight: 500; opacity: .9; }
  main { padding: 16px; max-width: 720px; margin: 0 auto; }
  h1 { font-size: 18px; margin: 0 0 12px; }
  .card { background: #fff; border: 1px solid #DDE0E4; border-radius: 12px;
          padding: 14px 16px; margin-bottom: 12px; }
  dl { display: grid; grid-template-columns: 130px 1fr; gap: 8px 12px; margin: 0; }
  dt { color: #5B6169; }
  dd { margin: 0; font-family: ui-monospace, "SF Mono", Menlo, monospace; word-break: break-all; }
  table { width: 100%; border-collapse: collapse; }
  td { padding: 10px 4px; border-top: 1px solid #EDEFF2; vertical-align: top; }
  tr:first-child td { border-top: 0; }
  .mono { font-family: ui-monospace, "SF Mono", Menlo, monospace; }
  .muted { color: #5B6169; font-size: 13px; }
  a { color: #0037B0; }
  .tag { display: inline-block; padding: 2px 8px; border-radius: 999px;
         background: #E4F5E9; color: #146C2E; font-size: 12px; }
  .empty { color: #5B6169; padding: 12px 0; }
  .tag.warn { background: #FEF3C7; color: #78350F; }
</style>
</head>
<body>
<header><a href="/explorer">BLAST Network</a> <span>Explorador</span>
  <nav><a href="/explorer">Bloques</a><a href="/explorer/domains">Dominios</a></nav></header>
<main>${body}</main>
</body>
</html>`;
}

function createExplorer(blockchain, config = {}) {
    const router = express.Router();
    const chainId = config.chainId || 8888;

    function findTransaction(hash) {
        const wanted = String(hash || '').toLowerCase().replace(/^0x/, '');

        for (let index = blockchain.chain.length - 1; index >= 0; index--) {
            const block = blockchain.chain[index];
            const position = (block.transactions || []).findIndex(tx => txHash(tx) === wanted);

            if (position !== -1) {
                return { block, blockNumber: block.index, index: position, tx: block.transactions[position] };
            }
        }

        return null;
    }

    router.get('/', (req, res) => {
        const height = blockchain.getLatestBlock().index;
        const blocks = blockchain.chain.slice(-20).reverse();

        const rows = blocks.map(block => `
            <tr>
              <td class="mono"><a href="/explorer/block/${block.index}">#${block.index}</a></td>
              <td class="mono muted"><a href="/explorer/block/${block.index}">${escape(short(block.hash, 12))}</a>
                <div class="muted">${(block.transactions || []).length} tx · ${escape(ago(block.timestamp))}</div></td>
            </tr>`).join('');

        res.type('html').send(page('Explorador', `
            <h1>Explorador</h1>
            <div class="card">
              <dl>
                <dt>Altura</dt><dd>${height}</dd>
                <dt>Suministro</dt><dd>${escape(amount(blockchain.getTotalSupply ? blockchain.getTotalSupply() : 0))} BLAST</dd>
                <dt>Chain ID</dt><dd>${chainId}</dd>
                <dt>RPC</dt><dd>${escape(config.publicUrl || `https://${req.get('host') || ''}`)}</dd>
              </dl>
            </div>
            <div class="card">
              <h1>Últimos bloques</h1>
              <table>${rows || '<tr><td class="empty">Sin bloques todavía</td></tr>'}</table>
            </div>`));
    });

    // El registro de dominios es opcional: si el nodo no lo pasa, el explorador
    // sigue funcionando sin estas páginas.
    function registro() {
        try {
            return typeof config.domains === 'function' ? config.domains() : null;
        } catch (error) {
            return null;
        }
    }

    function estadoDominio(instance, domain) {
        if (instance && typeof instance.isReleasable === 'function' && instance.isReleasable(domain)) {
            return { texto: 'LIBRE', clase: 'tag warn' };
        }
        if (instance && typeof instance.isExpired === 'function' && instance.isExpired(domain)) {
            return { texto: 'GRACIA', clase: 'tag warn' };
        }
        return { texto: 'ACTIVO', clase: 'tag' };
    }

    router.get('/domains', (req, res) => {
        const instance = registro();
        const lista = instance ? instance.getAllDomains().slice().sort((a, b) => a.name.localeCompare(b.name)) : [];

        const filas = lista.map((domain) => {
            const estado = estadoDominio(instance, domain);
            return `
            <tr>
              <td class="mono"><a href="/explorer/domain/${encodeURIComponent(domain.name)}">${escape(domain.name)}</a>
                <div class="muted"><span class="${estado.clase}">${estado.texto}</span></div></td>
              <td class="mono muted"><a href="/explorer/address/${escape(domain.owner)}">${escape(short(domain.owner, 8))}</a>
                <div class="muted">expira ${escape(String(domain.expirationDate || '').slice(0, 10))}</div></td>
            </tr>`;
        }).join('');

        res.type('html').send(page('Dominios', `
            <h1>Dominios .blast</h1>
            <div class="card">
              <dl>
                <dt>Registrados</dt><dd>${lista.length}</dd>
                <dt>Precio</dt><dd>3 letras 100 · 4 letras 50 · 5 letras 25 · resto 10 BLAST</dd>
                <dt>Cómo registrar</dt><dd>desde la wallet de la app, firmando con tu cuenta</dd>
              </dl>
            </div>
            <div class="card">
              <table>${filas || '<tr><td class="empty">Todavía no hay dominios registrados</td></tr>'}</table>
            </div>`));
    });

    router.get('/domain/:name', (req, res) => {
        const instance = registro();
        const pedido = String(req.params.name || '').toLowerCase();
        const nombre = pedido.endsWith('.blast') ? pedido : `${pedido}.blast`;
        const domain = instance ? instance.getDomainInfo(nombre) : null;

        if (!domain) {
            const precio = instance && typeof instance.getDomainPrice === 'function'
                ? instance.getDomainPrice(nombre)
                : null;
            return res.status(404).type('html').send(page('Dominio libre', `
                <h1>${escape(nombre)}</h1>
                <div class="card"><dl>
                  <dt>Estado</dt><dd>libre</dd>
                  ${precio ? `<dt>Precio</dt><dd>${escape(amount(precio))} BLAST</dd>` : ''}
                </dl></div>
                <p><a href="/explorer/domains">Volver a dominios</a></p>`));
        }

        const estado = estadoDominio(instance, domain);
        const registros = Object.entries(domain.records || {})
            .filter(([, value]) => value)
            .map(([key, value]) => `<dt>${escape(key)}</dt><dd>${escape(value)}</dd>`)
            .join('');
        const liberacion = instance && typeof instance.getReleaseDate === 'function'
            ? instance.getReleaseDate(domain)
            : null;

        res.type('html').send(page(domain.name, `
            <h1>${escape(domain.name)}</h1>
            <div class="card"><dl>
              <dt>Estado</dt><dd><span class="${estado.clase}">${estado.texto}</span></dd>
              <dt>Dueño</dt><dd><a href="/explorer/address/${escape(domain.owner)}">${escape(domain.owner)}</a></dd>
              <dt>Resolvedor</dt><dd>${escape(domain.resolver)}</dd>
              <dt>Registrado</dt><dd>${escape(String(domain.registrationDate || '').slice(0, 10))}</dd>
              <dt>Expira</dt><dd>${escape(String(domain.expirationDate || '').slice(0, 10))}</dd>
              ${liberacion ? `<dt>Libre desde</dt><dd>${escape(liberacion.toISOString().slice(0, 10))}</dd>` : ''}
              <dt>Precio pagado</dt><dd>${escape(amount(domain.price))} BLAST</dd>
              ${registros}
            </dl></div>
            <p><a href="/explorer/domains">Volver a dominios</a> ·
               <a href="/explorer/address/${escape(domain.owner)}">Ver el dueño</a></p>`));
    });

    router.get('/block/:number', (req, res) => {
        const raw = String(req.params.number);
        const index = raw.startsWith('0x') ? parseInt(raw, 16) : parseInt(raw, 10);
        const block = Number.isNaN(index) ? null : blockchain.getBlockByNumber(index);

        if (!block) {
            return res.status(404).type('html').send(page('Bloque no encontrado', `
                <h1>Bloque no encontrado</h1>
                <div class="card"><p class="empty">No existe el bloque ${escape(raw)}.</p></div>`));
        }

        const rows = (block.transactions || []).map(tx => `
            <tr>
              <td class="mono"><a href="/explorer/tx/0x${escape(txHash(tx))}">${escape(short(txHash(tx), 10))}</a>
                <div class="muted">${escape(short(tx.from, 8))} → ${escape(short(tx.to, 8))}</div></td>
              <td class="mono">${escape(amount(tx.amount))} BLAST</td>
            </tr>`).join('');

        res.type('html').send(page(`Bloque ${block.index}`, `
            <h1>Bloque #${block.index}</h1>
            <div class="card">
              <dl>
                <dt>Hash</dt><dd>0x${escape(block.hash)}</dd>
                <dt>Anterior</dt><dd>${block.index === 0 ? '—' : `<a href="/explorer/block/${block.index - 1}">0x${escape(block.previousHash)}</a>`}</dd>
                <dt>Minero</dt><dd><a href="/explorer/address/${escape(block.miner)}">${escape(block.miner)}</a></dd>
                <dt>Fecha</dt><dd>${escape(new Date(block.timestamp).toISOString())}</dd>
                <dt>Dificultad</dt><dd>${block.difficulty}</dd>
                <dt>Transacciones</dt><dd>${(block.transactions || []).length}</dd>
              </dl>
            </div>
            <div class="card">
              <h1>Transacciones</h1>
              <table>${rows || '<tr><td class="empty">Este bloque no tiene transacciones</td></tr>'}</table>
            </div>`));
    });

    router.get('/tx/:hash', (req, res) => {
        const hash = String(req.params.hash || '').toLowerCase();
        const found = HASH.test(hash) ? findTransaction(hash) : null;

        if (!found) {
            return res.status(404).type('html').send(page('Transacción no encontrada', `
                <h1>Transacción no encontrada</h1>
                <div class="card"><p class="empty">No hay ninguna transacción con ese hash.</p></div>`));
        }

        res.type('html').send(page('Transacción', `
            <h1>Transacción</h1>
            <div class="card">
              <dl>
                <dt>Hash</dt><dd>${escape(hash)}</dd>
                <dt>Estado</dt><dd><span class="tag">Confirmada</span></dd>
                <dt>Bloque</dt><dd><a href="/explorer/block/${found.blockNumber}">#${found.blockNumber}</a></dd>
                <dt>De</dt><dd><a href="/explorer/address/${escape(found.tx.from)}">${escape(found.tx.from)}</a></dd>
                <dt>Para</dt><dd><a href="/explorer/address/${escape(found.tx.to)}">${escape(found.tx.to)}</a></dd>
                <dt>Valor</dt><dd>${escape(amount(found.tx.amount))} BLAST</dd>
                <dt>Nonce</dt><dd>${escape(found.tx.nonce)}</dd>
              </dl>
            </div>`));
    });

    router.get('/address/:address', (req, res) => {
        const address = String(req.params.address || '');

        if (!ADDRESS.test(address)) {
            return res.status(400).type('html').send(page('Dirección no válida', `
                <h1>Dirección no válida</h1>
                <div class="card"><p class="empty">Una dirección tiene 20 bytes: 0x seguido de 40 caracteres hex.</p></div>`));
        }

        const rows = [];

        for (let index = blockchain.chain.length - 1; index >= 0 && rows.length < 25; index--) {
            const block = blockchain.chain[index];

            (block.transactions || []).forEach(tx => {
                if (tx.from === address || tx.to === address) {
                    rows.push(`
                        <tr>
                          <td class="mono"><a href="/explorer/tx/0x${escape(txHash(tx))}">${escape(short(txHash(tx), 8))}</a>
                            <div class="muted">${tx.from === address ? 'salida' : 'entrada'} · bloque #${block.index}</div></td>
                          <td class="mono">${tx.from === address ? '-' : '+'}${escape(amount(tx.amount))} BLAST</td>
                        </tr>`);
                }
            });
        }

        res.type('html').send(page('Dirección', `
            <h1>Dirección</h1>
            <div class="card">
              <dl>
                <dt>Dirección</dt><dd>${escape(address)}</dd>
                <dt>Saldo</dt><dd>${escape(amount(blockchain.getBalance(address)))} BLAST</dd>
                <dt>Nonce</dt><dd>${blockchain.getTransactionCount(address)}</dd>
              </dl>
            </div>
            <div class="card">
              <h1>Movimientos</h1>
              <table>${rows.join('') || '<tr><td class="empty">Sin movimientos</td></tr>'}</table>
            </div>`));
    });

    return router;
}

module.exports = { createExplorer, txHash, renderPage: page };
