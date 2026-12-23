const http = require('http');
const { WebSocketServer } = require('ws');

const { P2PNode } = require('./node');
const { DEFAULT_PORT } = require('./node');
const { BLOCK_TIME, addressFromPrivateKey } = require('../blockchain');
const { readFileSync, writeFileSync, renameSync, existsSync } = require('fs');

function parseArgs(argv) {
    const args = { seeds: [], port: DEFAULT_PORT, mine: false, data: null, miner: null, key: null, keepBlocks: 0, wsPort: 0, interval: BLOCK_TIME };
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        const next = () => argv[++i];
        switch (arg) {
            case '--port': args.port = Number(next()); break;
            case '--seeds': args.seeds = String(next() || '').split(',').filter(Boolean); break;
            case '--mine': args.mine = true; break;
            case '--interval': args.interval = Math.max(1, Number(next()) || BLOCK_TIME); break;
            case '--miner': args.miner = next(); break;
            case '--key': args.key = next(); break;
            case '--data': args.data = next(); break;
            case '--keep-blocks': args.keepBlocks = Number(next()) || 0; break;
            case '--ws-port': args.wsPort = Number(next()) || 0; break;
            case '--help':
            case '-h':
                printHelp();
                process.exit(0);
                break;
            default:
                if (arg.startsWith('--')) {
                    console.error(`Opción desconocida: ${arg}`);
                    process.exit(1);
                }
        }
    }
    return args;
}

function printHelp() {
    console.log(`
Nodo P2P de BLAST

  node src/p2p/node-cli.js [opciones]

  --port <n>        puerto de escucha (por defecto ${DEFAULT_PORT})
  --seeds <lista>   peers iniciales separados por coma: host:puerto,host:puerto
  --mine            minar en bucle cada ${BLOCK_TIME} s
  --interval <n>    segundos entre bloques de este minero (por defecto ${BLOCK_TIME})
  --key <hex>       clave privada del minero (se deriva la dirección)
  --miner <addr>    dirección del minero (alternativa a --key)
  --data <archivo>  persistir la cadena en disco (snapshot)
  --keep-blocks <n> podar y conservar solo los últimos n bloques
  --ws-port <n>     aceptar peers por WebSocket en /p2p (para hostings tras proxy)
  -h, --help        esta ayuda
`);
}

function loadChain(node, file) {
    if (!file || !existsSync(file)) return false;
    try {
        const snapshot = JSON.parse(readFileSync(file, 'utf8'));
        if (!Array.isArray(snapshot.blocks) || snapshot.blocks.length < 2) return false;
        const adopted = node.chain.restore(snapshot);
        console.log(adopted
            ? `cadena cargada: altura ${node.chain.getHeight()}`
            : 'la cadena en disco no es válida; se ignora');
        return adopted;
    } catch (error) {
        console.error(`no se pudo cargar ${file}: ${error.message}`);
        return false;
    }
}

function saveChain(node, file, keepBlocks = 0) {
    if (!file) return;
    try {
        if (keepBlocks) node.chain.prune(keepBlocks);
        const payload = JSON.stringify(node.chain.snapshot());
        const tmp = `${file}.tmp`;
        writeFileSync(tmp, payload);
        renameSync(tmp, file);
    } catch (error) {
        console.error(`no se pudo guardar ${file}: ${error.message}`);
    }
}

async function main() {
    const args = parseArgs(process.argv.slice(2));

    const node = new P2PNode({
        log: message => console.log(`[${new Date().toISOString()}] ${message}`)
    });

    loadChain(node, args.data);

    await node.listen(args.port);

    if (args.wsPort) {
        const servidor = http.createServer((req, res) => {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ node: node.identity.nodeId, peers: node.peers.size, height: node.chain.getHeight() }));
        });
        const wss = new WebSocketServer({ server: servidor });

        wss.on('connection', (ws, req) => {
            if (String((req && req.url) || '').split('?')[0] !== '/p2p') {
                ws.close();
                return;
            }
            node.attachWebSocket(ws, {
                remoteAddress: req.socket && req.socket.remoteAddress,
                remotePort: req.socket && req.socket.remotePort
            });
        });

        await new Promise((listo, fallo) => {
            servidor.once('error', fallo);
            servidor.listen(args.wsPort, () => listo());
        });
        console.log(`peers por WebSocket en :${args.wsPort}/p2p`);
    }

    if (args.seeds.length) node.seed(args.seeds);

    let miner = args.miner || null;
    if (!miner && args.key) miner = addressFromPrivateKey(args.key);

    if (args.mine) {
        if (!miner) {
            console.error('--mine necesita --key o --miner');
            process.exit(1);
        }
        node.miner = miner;
        console.log(`minando para ${miner}`);
        node.startMining(miner, args.interval * 1000);
    }

    const persist = () => saveChain(node, args.data, args.keepBlocks);
    node.on('block', persist);
    node.on('chain:synced', persist);

    const status = setInterval(() => {
        const info = node.getInfo();
        console.log(
            `altura ${info.height} | trabajo ${info.work} | peers ${info.peers.length} | ` +
            `suministro ${info.supply.toFixed(4)} BLAST | bloques ok ${info.stats.blocksAccepted} ` +
            `| rechazados ${info.stats.blocksRejected} | baneados ${info.stats.banned}`
        );
    }, 10000);
    status.unref();

    const shutdown = async () => {
        console.log('\ncerrando nodo...');
        clearInterval(status);
        saveChain(node, args.data, args.keepBlocks);
        await node.close();
        process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
}

if (require.main === module) {
    main().catch(error => {
        console.error(error);
        process.exit(1);
    });
}

module.exports = { parseArgs, loadChain, saveChain };
