const CHAIN_ID = 8888;
const CHAIN_ID_HEX = '0x' + CHAIN_ID.toString(16);

const state = {
    account: null,
    status: null
};

async function api(path) {
    const response = await fetch(path, { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
}

function formatBlast(value) {
    const number = Number(value) || 0;
    if (number >= 1e9) return `${(number / 1e9).toFixed(2)}B`;
    if (number >= 1e6) return `${(number / 1e6).toFixed(2)}M`;
    if (number >= 1e4) return `${(number / 1e3).toFixed(1)}K`;
    return number.toLocaleString('es-ES', { maximumFractionDigits: 2 });
}

function short(hex, size = 4) {
    if (!hex) return '—';
    return `${hex.slice(0, 2 + size)}…${hex.slice(-size)}`;
}

function duration(seconds) {
    if (seconds < 60) return `${seconds}s`;
    if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
    return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
}

function blastToWei(amount) {
    const [whole, fraction = ''] = String(amount).split('.');
    const decimals = (fraction + '0'.repeat(18)).slice(0, 18);
    return BigInt(whole || '0') * 10n ** 18n + BigInt(decimals || '0');
}

function ago(timestamp) {
    const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000));
    if (seconds < 60) return `hace ${seconds}s`;
    if (seconds < 3600) return `hace ${Math.round(seconds / 60)}m`;
    return `hace ${Math.round(seconds / 3600)}h`;
}

function setText(id, value) {
    const node = document.getElementById(id);
    if (node) node.textContent = value;
}

function showView(name) {
    document.querySelectorAll('[data-app-view]').forEach(section => {
        section.hidden = section.dataset.appView !== name;
    });

    document.querySelectorAll('[data-nav-jump]').forEach(button => {
        const active = button.dataset.navJump === name;
        if (button.closest('nav')) {
            button.classList.toggle('text-light-primary', active);
            button.classList.toggle('text-light-on-surface-variant', !active);
        }
    });

    const titles = { resumen: 'Resumen', wallet: 'Wallet', red: 'Red' };
    setText('topbar-subtitle', `${titles[name]} · ID ${CHAIN_ID}`);
    window.scrollTo({ top: 0, behavior: 'smooth' });
}

function renderStatus(status) {
    state.status = status;

    setText('kpi-height', `#${status.height.toLocaleString('es-ES')}`);
    setText('kpi-height-day', `${Math.round(86400 / status.blockTime).toLocaleString('es-ES')} / día`);
    setText('kpi-supply', `${formatBlast(status.supply)} BLAST`);
    setText('kpi-burned', `${formatBlast(status.burned)} quemados`);
    setText('kpi-domains', status.domains.toLocaleString('es-ES'));
    setText('kpi-mempool', status.pending.toLocaleString('es-ES'));

    setText('tok-reward', `${status.reward.toFixed(2)} BLAST`);
    setText('tok-blocktime', `${status.blockTime.toFixed(1)} s`);
    setText('tok-fee', '50% quema');
    setText('tok-difficulty', `Nivel ${status.difficulty}`);
    setText('tok-halving', `Bloque #${status.nextHalving.toLocaleString('es-ES')}`);

    setText('net-height', `#${status.height.toLocaleString('es-ES')}`);
    setText('net-peers', String(status.peers));
    setText('net-uptime', duration(status.uptime));
    setText('net-mempool', String(status.pending));
    setText('net-chainid', String(status.chainId));
    setText('wallet-network', `BLAST (${status.chainId})`);

    setBadge(true);
}

function setBadge(online) {
    const badge = document.getElementById('badge-status');
    const dot = document.getElementById('badge-dot');

    badge.classList.toggle('bg-success-container', online);
    badge.classList.toggle('text-on-success-container', online);
    badge.classList.toggle('bg-light-error-container', !online);
    badge.classList.toggle('text-light-on-error-container', !online);
    dot.classList.toggle('bg-success', online);
    dot.classList.toggle('bg-light-error', !online);
    setText('badge-text', online ? 'Activa' : 'Sin conexión');
}

function renderBlocks(blocks) {
    const list = document.getElementById('blocks-list');
    if (!blocks.length) {
        list.innerHTML = '<li class="px-gutter-md py-3 font-body text-body-sm text-light-on-surface-variant">Sin bloques todavía.</li>';
        return;
    }

    list.innerHTML = blocks.map(block => `
        <li class="px-gutter-md py-2.5 flex items-center justify-between gap-2">
            <div class="flex flex-col gap-0.5 min-w-0">
                <span class="font-mono text-mono-md text-light-on-surface tabular-nums">#${block.height.toLocaleString('es-ES')}</span>
                <span class="font-mono text-mono-sm text-light-on-surface-variant truncate">${short(block.hash, 6)}</span>
            </div>
            <div class="flex flex-col items-end gap-0.5 shrink-0">
                <span class="font-body text-body-sm text-light-on-surface-variant tabular-nums">${block.transactions} tx</span>
                <span class="font-body text-label-sm text-light-on-surface-variant">${ago(block.timestamp)}</span>
            </div>
        </li>
    `).join('');

    setText('blocks-updated', new Date().toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
}

async function refresh() {
    try {
        const [status, blocks] = await Promise.all([api('/api/status'), api('/api/blocks?limit=8')]);
        renderStatus(status);
        renderBlocks(blocks);
        if (state.account) await refreshAccount();
    } catch (error) {
        setBadge(false);
    }
}

async function refreshAccount() {
    if (!state.account) return;
    try {
        const info = await api(`/api/address/${state.account}`);
        setText('wallet-balance', `${formatBlast(info.balance)} BLAST`);
        setText('wallet-nonce', String(info.nonce));
        setText('wallet-address', info.address);
        setText('account-chip-label', short(info.address, 4));
    } catch (error) {
        setText('wallet-balance', '—');
    }
}

function metamaskDeepLink() {
    const { host, pathname } = window.location;
    return `https://metamask.app.link/dapp/${host}${pathname}`;
}

function showWalletHelp() {
    const help = document.getElementById('wallet-help');
    document.getElementById('wallet-deeplink').href = metamaskDeepLink();
    setText('wallet-rpc', window.location.origin);
    setText('wallet-explorer', `${window.location.origin}/explorer`);
    help.hidden = false;
}

async function connectWallet() {
    const status = document.getElementById('send-status');

    if (!window.ethereum) {
        status.textContent = 'Abre esta app dentro de MetaMask para conectar.';
        showWalletHelp();
        return;
    }

    let accounts;
    try {
        accounts = await window.ethereum.request({ method: 'eth_requestAccounts' });
    } catch (error) {
        status.textContent = error && error.code === 4001
            ? 'Cancelaste la conexión en MetaMask.'
            : 'MetaMask no completó la conexión. Inténtalo otra vez.';
        return;
    }

    state.account = accounts[0];
    document.getElementById('wallet-help').hidden = true;

    const chainId = await window.ethereum.request({ method: 'eth_chainId' });
    if (chainId !== CHAIN_ID_HEX) {
        try {
            await window.ethereum.request({
                method: 'wallet_switchEthereumChain',
                params: [{ chainId: CHAIN_ID_HEX }]
            });
        } catch (error) {
            await window.ethereum.request({
                method: 'wallet_addEthereumChain',
                params: [{
                    chainId: CHAIN_ID_HEX,
                    chainName: 'BLAST Network',
                    nativeCurrency: { name: 'BLAST', symbol: 'BLAST', decimals: 18 },
                    rpcUrls: [window.location.origin],
                    blockExplorerUrls: [`${window.location.origin}/explorer`]
                }]
            });
        }
    }

    setText('btn-connect', 'Wallet conectada');
    await refreshAccount();
}

function domainMessage({ action, name, owner, extra }) {
    const lines = [
        'BLAST Network',
        `accion: ${action}`,
        `dominio: ${name.toLowerCase()}`,
        `dueno: ${owner.toLowerCase()}`
    ];
    if (extra) lines.push(`detalle: ${extra}`);
    lines.push(`cadena: ${CHAIN_ID}`);
    return lines.join('\n');
}

function utf8Hex(text) {
    return '0x' + Array.from(new TextEncoder().encode(text))
        .map(byte => byte.toString(16).padStart(2, '0'))
        .join('');
}

async function signDomain(action, name, extra) {
    if (!window.ethereum || !state.account) {
        throw new Error('Conecta MetaMask primero.');
    }

    const message = domainMessage({ action, name, owner: state.account, extra });
    return window.ethereum.request({
        method: 'personal_sign',
        params: [utf8Hex(message), state.account]
    });
}

function domainName() {
    return document.getElementById('domain-input').value.trim().toLowerCase();
}

async function requestFaucet() {
    const out = document.getElementById('faucet-result');
    out.hidden = false;

    if (!state.account) {
        out.textContent = 'Conecta MetaMask primero: el faucet envía a tu dirección.';
        return;
    }

    try {
        out.textContent = 'Pidiendo BLAST…';
        const response = await fetch('/api/faucet', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ address: state.account })
        });
        const data = await response.json();

        if (!response.ok) {
            out.textContent = data.error || 'El faucet no pudo enviarte BLAST.';
            return;
        }

        out.textContent = `Recibiste ${data.amount} BLAST. Tu saldo es ${data.balance} BLAST.`;
        await refreshAccount();
    } catch (error) {
        out.textContent = 'No se pudo contactar con el faucet.';
    }
}

async function checkDomain() {
    const name = domainName();
    const out = document.getElementById('domain-result');
    const register = document.getElementById('domain-register');
    const transferBox = document.getElementById('domain-transfer-box');

    register.hidden = true;
    transferBox.hidden = true;

    if (!/^[a-z0-9]{1,63}\.blast$/.test(name)) {
        out.textContent = 'El nombre solo admite letras minúsculas y números, y debe terminar en .blast.';
        return;
    }

    try {
        const info = await fetch(`/api/domain/${encodeURIComponent(name)}`).then(res => res.json());

        if (info.available) {
            out.textContent = `${name} está disponible por ${info.price || 10} BLAST.`;
            register.hidden = false;
            return;
        }

        const mine = state.account && info.owner.toLowerCase() === state.account.toLowerCase();
        out.textContent = `${name} es de ${info.owner}${mine ? ' (tuya)' : ''}.`;
        transferBox.hidden = !mine;
    } catch (error) {
        out.textContent = 'No se pudo consultar el dominio.';
    }
}

async function registerDomain() {
    const name = domainName();
    const out = document.getElementById('domain-result');

    try {
        out.textContent = 'Firma en MetaMask para registrar…';
        const signature = await signDomain('registrar', name);
        const response = await fetch('/api/domains/register', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ name, owner: state.account, signature })
        });
        const data = await response.json();

        if (!response.ok) {
            out.textContent = data.error || 'No se pudo registrar.';
            return;
        }

        out.textContent = `${name} registrado. Pagaste ${data.price} BLAST (quemados).`;
        document.getElementById('domain-register').hidden = true;
        loadDomains();
    } catch (error) {
        out.textContent = error.message || 'No se pudo registrar.';
    }
}

async function transferDomain() {
    const name = domainName();
    const to = document.getElementById('domain-to').value.trim();
    const out = document.getElementById('domain-result');

    if (!/^0x[0-9a-fA-F]{40}$/.test(to)) {
        out.textContent = 'Escribe una dirección 0x… válida como nuevo dueño.';
        return;
    }

    try {
        out.textContent = 'Firma en MetaMask para transferir…';
        const signature = await signDomain('transferir', name, to.toLowerCase());
        const response = await fetch('/api/domains/transfer', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ name, owner: state.account, to, signature })
        });
        const data = await response.json();

        out.textContent = response.ok
            ? `${name} transferido a ${data.domain.owner}.`
            : (data.error || 'No se pudo transferir.');
    } catch (error) {
        out.textContent = error.message || 'No se pudo transferir.';
    }
}

async function resolveDestination() {
    const input = document.getElementById('send-to');
    const value = input.value.trim().toLowerCase();

    if (!value.endsWith('.blast')) return;

    try {
        const data = await fetch(`/api/resolve/${encodeURIComponent(value)}`).then(res => res.json());
        if (data.address) {
            input.value = data.address;
            setText('send-status', `${value} resuelve a ${short(data.address, 6)}`);
        } else {
            setText('send-status', `${value} no está registrado.`);
        }
    } catch (error) {
        setText('send-status', 'No se pudo resolver el dominio.');
    }
}

async function sendTransaction(event) {
    event.preventDefault();

    const to = document.getElementById('send-to').value.trim();
    const amount = Number(document.getElementById('send-amount').value);
    const status = document.getElementById('send-status');

    if (!state.account || !window.ethereum) {
        status.textContent = 'Conecta MetaMask primero.';
        return;
    }
    if (!/^0x[0-9a-fA-F]{40}$/.test(to)) {
        status.textContent = 'La dirección de destino no es válida.';
        return;
    }
    if (!(amount > 0)) {
        status.textContent = 'La cantidad debe ser mayor que cero.';
        return;
    }

    try {
        status.textContent = 'Esperando firma…';
        const value = '0x' + blastToWei(amount).toString(16);

        const hash = await window.ethereum.request({
            method: 'eth_sendTransaction',
            params: [{ from: state.account, to, value }]
        });

        status.textContent = `Enviada ${short(hash, 8)}. Esperando confirmación…`;
        await waitForReceipt(hash);
        status.textContent = `Confirmada ${short(hash, 8)}.`;
        document.getElementById('send-form').reset();
        await refresh();
    } catch (error) {
        status.textContent = error.message || 'No se pudo enviar.';
    }
}

async function waitForReceipt(hash, timeoutMs = 30000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        const response = await fetch(window.location.origin, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getTransactionReceipt', params: [hash] })
        });
        const data = await response.json();
        if (data.result) return data.result;
        await new Promise(resolve => setTimeout(resolve, 1500));
    }
    return null;
}

async function runSearch(event) {
    if (event) event.preventDefault();

    try {
        await search();
    } catch (error) {
        document.getElementById('search-result-box').hidden = false;
        setText('search-result-title', document.getElementById('search-input').value);
        setText('search-result-desc', 'No se pudo consultar. ¿Sigue el nodo en marcha?');
        setText('search-result-badge', 'Error');
    }
}

async function search() {

    const query = document.getElementById('search-input').value.trim();
    const box = document.getElementById('search-result-box');
    const title = document.getElementById('search-result-title');
    const desc = document.getElementById('search-result-desc');
    const badge = document.getElementById('search-result-badge');

    if (!query) return;

    box.hidden = false;

    if (query === '#latest') {
        const blocks = await api('/api/blocks?limit=1');
        const block = blocks[0];
        title.textContent = `#${block.height}`;
        desc.textContent = `${block.transactions} tx · ${short(block.hash, 6)} · ${ago(block.timestamp)}`;
        badge.textContent = 'Confirmado';
        return;
    }

    if (/^#\d+$/.test(query)) {
        const height = Number(query.slice(1));
        const blocks = await api('/api/blocks?limit=50');
        const block = blocks.find(item => item.height === height);
        if (block) {
            title.textContent = `#${block.height}`;
            desc.textContent = `${block.transactions} tx · ${short(block.hash, 6)} · ${ago(block.timestamp)}`;
            badge.textContent = 'Confirmado';
        } else {
            title.textContent = query;
            desc.textContent = 'Bloque fuera de la ventana reciente.';
            badge.textContent = 'Desconocido';
        }
        return;
    }

    if (/^0x[0-9a-fA-F]{40}$/.test(query)) {
        const info = await api(`/api/address/${query}`);
        title.textContent = short(info.address, 8);
        desc.textContent = `${formatBlast(info.balance)} BLAST · nonce ${info.nonce}`;
        badge.textContent = 'Cuenta';
        return;
    }

    const name = query.endsWith('.blast') ? query : `${query}.blast`;
    const domain = await api(`/api/domain/${encodeURIComponent(name)}`);
    title.textContent = domain.name;
    desc.textContent = domain.available ? 'Nadie lo ha registrado' : `Propietario ${short(domain.owner, 6)}`;
    badge.textContent = domain.available ? 'Disponible' : 'Registrado';
    badge.classList.toggle('bg-success-container', domain.available);
    badge.classList.toggle('text-on-success-container', domain.available);
    badge.classList.toggle('bg-accent-container', !domain.available);
    badge.classList.toggle('text-on-accent-container', !domain.available);
}

function tickClock() {
    const now = new Date();
    setText('clock', now.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' }));
}

function loadDomains() {
    api('/api/domains').then(list => {
        const node = document.getElementById('domains-list');
        if (!list.length) return;
        node.innerHTML = list.slice(0, 20).map(domain => `
            <li class="px-gutter-md py-2.5 flex items-center justify-between gap-2">
                <span class="font-mono text-mono-md text-light-on-surface truncate">${domain.name}</span>
                <span class="font-mono text-mono-sm text-light-on-surface-variant">${short(domain.owner, 4)}</span>
            </li>
        `).join('');
    }).catch(() => {});
}

document.addEventListener('DOMContentLoaded', () => {
    tickClock();
    setInterval(tickClock, 30000);

    document.querySelectorAll('[data-nav-jump]').forEach(button => {
        button.addEventListener('click', () => showView(button.dataset.navJump));
    });

    document.querySelectorAll('[data-quick-query]').forEach(button => {
        button.addEventListener('click', () => {
            document.getElementById('search-input').value = button.dataset.quickQuery;
            runSearch();
        });
    });

    document.getElementById('hub-search-form').addEventListener('submit', runSearch);
    document.getElementById('btn-connect').addEventListener('click', connectWallet);
    document.getElementById('send-form').addEventListener('submit', sendTransaction);
    document.getElementById('btn-faucet').addEventListener('click', requestFaucet);
    document.getElementById('domain-check').addEventListener('click', checkDomain);
    document.getElementById('domain-register').addEventListener('click', registerDomain);
    document.getElementById('domain-transfer').addEventListener('click', transferDomain);
    document.getElementById('send-to').addEventListener('blur', resolveDestination);

    document.getElementById('btn-copy-address').addEventListener('click', async () => {
        if (!state.account) return;
        await navigator.clipboard.writeText(state.account);
        setText('send-status', 'Dirección copiada.');
    });

    api('/api/config').then(config => {
        setText('net-rpc', window.location.origin);
        setText('net-client', `BLAST/1.0.0 · fee ${(config.feeRate * 100).toFixed(0)}%`);
    });

    loadDomains();
    refresh();
    setInterval(refresh, 5000);

    if (window.ethereum) {
        window.ethereum.request({ method: 'eth_accounts' }).then(accounts => {
            if (accounts.length) {
                state.account = accounts[0];
                setText('btn-connect', 'Wallet conectada');
                refreshAccount();
            }
        });
    }
});
