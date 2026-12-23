# BLAST Network

Blockchain Layer 1 con emisión perpetua y economía circular ("rueda").

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/Eliecer221/blast-network-core)

## Especificaciones

| Parámetro | Valor |
|-----------|-------|
| Chain ID | 8888 |
| Símbolo | BLAST |
| Decimales | 18 |
| Premine | 0 (todo nace de la minería) |
| Block Time | 5 segundos (17.280 bloques/día) |
| Emisión inicial | 12 BLAST por bloque |
| Halving | cada 6.307.200 bloques (1 año) |
| Cola perpetua | 0,5 BLAST por bloque (nunca llega a 0) |
| Suministro | Sin tope: neto = emitido − quemado |
| Comisión | 1 % (50 % se quema, 50 % va al minero) |
| Bloque | máx. 10.000 tx; dificultad con retarget cada 5 bloques |
| Algoritmo | BlastHash |
| Consenso | PoW (prototipo) |

## Tokenomics: la rueda

Cada bloque **acuña** su emisión y cada comisión **destruye** una parte:

```
suministro(t+1) = suministro(t) + emisión(bloque) − quema(bloque)
```

- quema < emisión → inflación
- quema = emisión → equilibrio
- quema > emisión → deflación

| Año | Emisión/bloque | Emitido ese año | Acumulado |
|---|---|---|---|
| 1 | 12 | 75,69 M | 75,69 M |
| 2 | 6 | 37,84 M | 113,53 M |
| 3 | 3 | 18,92 M | 132,45 M |
| 4 | 1,5 | 9,46 M | 141,91 M |
| 5 | 0,75 | 4,73 M | 146,64 M |
| 6+ | 0,5 | 3,15 M/año | → |

El primer año emite 207.360 BLAST al día: mucho para atraer mineros pronto,
poco por bloque (12 BLAST cada 5 s) para que los pagos sean frecuentes y un
minero pequeño cobre varias veces por hora. A partir del año 6 la cola emite
3,15 M al año, un 2,1 % que baja cada año.

Sin uso de la red no hay comisiones que quemar, así que la emisión es
puramente inflacionaria. El equilibrio depende de la demanda real de dominios,
NFTs, swaps y transferencias.

## Instalación

```bash
npm install
```

## Comandos

### Tests

```bash
npm test
```

### Iniciar Nodo RPC

```bash
npm run rpc
```

### Crear Wallet

```bash
npm run wallet
```

### Iniciar Minero

```bash
npm run miner -- --wallet TU_DIRECCION --threads 8
```

### Iniciar Explorador

```bash
npm run explorer
```

### Iniciar un nodo P2P

```bash
# nodo 1: escucha y mina cada 5 s
npm run p2p -- --port 9333 --mine --key <clave_privada> --data chain.json

# nodo 2: se conecta al primero y sincroniza
npm run p2p -- --port 9334 --seeds 127.0.0.1:9333 --data chain2.json
```

### Crear una devnet con fondos

```bash
npm run devnet -- --supply 1000 --accounts 3
```

Mina bloques hasta superar el suministro pedido y deja el resultado en
`devnet/`: `chain.json` (la cadena completa) y `accounts.json` (direcciones,
claves y saldos). Los BLAST salen de minar, no de un premine: si pides 1000,
el script mina 84 bloques y acaba con 1019,9 BLAST, de los que 0,1 están
quemados por las transferencias de prueba.

La cadena usa el retarget normal, así que un nodo la carga tal cual:

```bash
npm run p2p -- --port 9333 --data devnet/chain.json
```

`devnet/` está en `.gitignore` porque contiene claves privadas de desarrollo.

### Validar el contrato

```bash
npm run verify-contract
```

Compila `src/contracts/BLASTToken.sol` y comprueba que sus constantes
(emisión inicial, halving, cola perpetua, comisión y quema) coinciden con las
del núcleo, que expone la interfaz esperada, que no usa `selfdestruct`,
`delegatecall` ni `tx.origin`, y que el bytecode cabe en el límite EIP-170.
Si el contrato y la cadena divergen, el script falla: es la comprobación que
evita desplegar un token que reparte distinto que la red.

## Red P2P

Cada nodo valida por su cuenta: no hay un servidor de confianza. La cadena se
elige por **trabajo acumulado**, no por longitud, y el estado (saldos, nonces,
emitido, quemado) se recalcula desde los bloques en lugar de aceptarse.

### Transporte

El canal va cifrado de extremo a extremo desde el primer mensaje:

1. El cliente abre la conexión y manda `hello` con su identidad (clave
   pública), una clave efímera y un nonce.
2. El servidor responde `hello_ack` con lo mismo y una firma sobre la
   transcripción del handshake.
3. El cliente verifica esa firma, deriva la clave de sesión y responde `auth`
   firmado; el servidor lo verifica y la conexión queda establecida.

La clave de sesión sale de un ECDH efímero (curva secp256k1) pasado por HKDF, así
que hay confidencialidad y forward secrecy. El cifrado es AES-256-GCM con un
contador por dirección: un frame repetido o reordenado rompe la autenticación y
se corta la conexión. Las firmas de identidad impiden que alguien en medio se
haga pasar por un nodo aunque intercepte el tráfico.

### Límites

| Defensa | Valor |
|---|---|
| Tamaño máximo de frame | 4 MB (se rechaza antes de reservar memoria) |
| Peers simultáneos | 16 |
| Timeout de handshake | 5 s |
| Rate limit | 400 mensajes / 10 s por peer |
| Ban por peer inválido | 10 min |
| Bloque máximo | 10.000 transacciones |

Un peer que manda un bloque con PoW inválido, un reward que no toca, una firma
falsa o una cadena inválida se desconecta y se banea.

### Consenso

Antes de aceptar un bloque se comprueba: índice, `previousHash`, ventana de
reloj (±2 min), dificultad esperada, PoW, que haya exactamente un reward al
final, que la emisión siga el calendario, que el reward sea emisión + comisiones,
firmas de todas las transacciones, secuencia de nonces y saldo suficiente.

Un bloque que llega fuera de secuencia dispara una petición de cadena; si la
cadena recibida tiene más trabajo y es válida de principio a fin, se adopta y se
recalcula el estado. Una cadena con menos trabajo se ignora.

### Poda y snapshots

Con bloques cada 5 s la cadena crece ~10 MB/día. `--keep-blocks N` (o
`KEEP_BLOCKS=N`) conserva solo los últimos N bloques y guarda el estado en un
snapshot: saldos, nonces, emitido, quemado y trabajo acumulado. El nodo sigue
minando y validando sobre esa base.

Un nodo podado no puede revalidar la historia que ya no tiene, así que
`replaceChain` (sincronización completa desde génesis) queda deshabilitado: se
sincroniza hacia adelante con los bloques nuevos. Es el precio de no crecer sin
freno.

### Lo que todavía no hace

Los nodos intercambian direcciones al conectarse (`getaddr`/`addr`), así que un
nodo nuevo descubre al resto de la red con una sola semilla. Falta NAT
traversal para que eso funcione entre máquinas detrás de un router, y
checkpoints firmados.

## API RPC

Métodos estándar (`eth_chainId`, `eth_getBalance`, `eth_sendTransaction`,
`eth_getWork`, `eth_submitWork`) más los propios de la red:

| Método | Descripción |
|---|---|
| `blast_getTokenomics` | Parámetros de emisión y estado de la rueda |
| `blast_getSupply` | Emitido, quemado, suministro neto y pozo de comisiones |

`eth_submitWork` requiere la dirección del minero como cuarto parámetro: el
reward se acuña a su favor.

## App unificada

El nodo sirve la app en la raíz: abre `http://localhost:8545` en el navegador.
Es la misma pieza que atiende el RPC, así que la interfaz y MetaMask comparten
origen y no hay CORS ni un segundo servicio que desplegar.

Tres vistas:

| Vista | Qué muestra |
|---|---|
| Resumen | Búsqueda de dominios `.blast`, bloques y direcciones; tokenomics en vivo; KPIs de altura, suministro, dominios y mempool; últimos bloques |
| Wallet | Saldo de la cuenta, conectar MetaMask (añade la red si falta), envío firmado, nonce y registro o transferencia de dominios `.blast` |
| Red | Altura, peers, uptime, mempool, chain ID, enlace a `/metrics` y dominios registrados |

Todo se refresca cada 5 segundos contra la cadena real. La búsqueda entiende
`nombre.blast`, `#altura`, `#latest` y direcciones `0x` de 40 hex.

Endpoints que usa la interfaz:

```
GET  /api/status        altura, suministro, emitido, quemado, dificultad, reward
GET  /api/blocks        últimos bloques (limit hasta 50)
GET  /api/domains       dominios registrados
GET  /api/domain/:name  disponible o propietario, con precio, caducidad y liberación
GET  /api/faucet        estado del faucet (cantidad, cupo restante, último envío)
POST /api/faucet        {address} entrega BLAST de prueba con límites
GET  /api/address/:addr saldo y nonce
GET  /api/config        parámetros de la red
GET  /api/resolve/:name dueño y registros del dominio
```

### Dominios `.blast`

Registrar un dominio cuesta BLAST según su longitud (3 letras 100, 4 letras 50,
5 letras 25, el resto 10), dura un año y el importe se quema: sale de circulación
como las comisiones. El dueño puede renovarlo, transferirlo y escribir registros
(`ETH`, `BTC`, `LTC`, `email`, `url`, `avatar`).

Caducidad: al año el dominio deja de estar activo. El dueño conserva
`DOMAIN_GRACE_DAYS` días de gracia (30 por defecto) para renovarlo, y solo
después queda libre para que cualquiera lo registre pagando su precio. Antes de
esto la fecha de caducidad no liberaba nunca el nombre.

Los dominios del sistema (`blastnetwork.blast`, `blastwallet.blast`, `blastpad.blast`,
`faucet.blast`…) se reservan al arrancar a nombre de `MOTHER_WALLET`, sin cobro y
por 100 años. Se reservan desde el nodo porque es dueño del estado: no hace falta
la clave privada de la wallet madre. `RESERVE_SYSTEM_DOMAINS=0` lo desactiva.

El listado y el detalle de cada dominio están también en el explorador:
`/explorer/domains` y `/explorer/domain/:name`.

Ninguna de estas operaciones usa contraseñas ni sesiones: el dueño firma un
mensaje con su wallet (`personal_sign`) y el nodo recupera la dirección desde la
firma. El mensaje incluye la acción, el dominio, el dueño y el chain ID, así que
una firma no sirve para otra operación ni para otra cadena.

```
POST /api/domains/register  {name, owner, signature}          cobra el precio
POST /api/domains/renew     {name, owner, years, signature}   cobra precio × años
POST /api/domains/transfer  {name, owner, to, signature}      solo el dueño
POST /api/domains/records   {name, owner, type, value, signature}
```

La wallet resuelve nombres: si escribes `algo.blast` en Destino, lo convierte a
la dirección del dueño antes de enviar.

`GET /` responde HTML al navegador y JSON a quien pida `application/json`, así
que `curl http://localhost:8545/` sigue devolviendo la ficha del nodo.

## Persistencia

### Sin disco persistente (plan free de Render)

El plan free no admite discos: el contenedor arranca vacío en cada deploy, reinicio
o spin-down. Para no perder la cadena hay dos piezas:

- `GET /internal/snapshot` publica el snapshot completo (cadena y dominios) en JSON.
- El propio nodo publica ese snapshot en la rama `chain-state` cada
  `SNAPSHOT_PUBLISH_MINUTES` minutos (5 por defecto) con la API de Git de GitHub
  (`src/rpc/snapshotPublisher.js`). Lo hace el nodo porque el cron de Actions no
  llegó a ejecutarse nunca en este repositorio: el horario estaba configurado y
  no se disparaba, así que cada despliegue restauraba una cadena vieja.
  Necesita `SNAPSHOT_PUBLISH_TOKEN` (token con permiso de escritura de contenido)
  en el entorno del servicio; sin él el nodo funciona igual, pero un reinicio
  recupera el último snapshot publicado a mano.
- `.github/workflows/chain-snapshot.yml` queda como disparo manual desde la
  pestaña Actions para forzar una copia en el momento.
- Al arrancar, si no existe `CHAIN_FILE`, el nodo restaura desde `SNAPSHOT_URL`
  (por defecto apunta al `chain.json` de esa rama); si no existe `DOMAINS_FILE`,
  restaura también los dominios registrados. Sin esto un dominio pagado se perdía
  en el siguiente deploy.

Consecuencia: un reinicio recupera la cadena con hasta 5 minutos de retraso (y al
apagar, el nodo intenta publicar una última copia). Para
persistencia exacta hace falta un disco (plan Starter en Render) montado en `/data`.


La cadena se guarda en un fichero JSON con escritura atómica (`.tmp` + rename):
tras cada bloque, cada 30 segundos y al recibir `SIGTERM`. Los dominios van a su
propio fichero. Rutas:

```
CHAIN_FILE    /data/chain.json     cadena, saldos, quemado
DOMAINS_FILE  /data/domains.json   dominios, registros y libro del faucet
```

`GET /health` informa dónde están los datos, sin adornos:

```json
"storage": {
  "mode": "file",
  "path": "/data/chain.json",
  "mount": true,
  "restoredBlocks": 22,
  "lastSaveAt": "2026-12-16T18:30:00.000Z"
}
```

- `mode: "memory"` no hay `CHAIN_FILE`: todo vive en RAM.
- `mode: "file"` hay fichero en `path`.
- `mount` dice si la carpeta es un punto de montaje. **No garantiza nada**: un
  volumen temporal también es un montaje.
- `restoredBlocks` es el dato que no engaña: cuántos bloques se cargaron del
  fichero en este arranque. Si tras un despliegue sigue siendo mayor que cero,
  la persistencia funciona. Si vuelve a cero, los datos se perdieron.
- `lastSaveAt` es la última escritura correcta.

En Render el disco exige una instancia de pago: el plan free no los admite.
`render.yaml` ya declara `plan: starter`, un disco de 1 GB en `/data` y las dos
rutas (`CHAIN_FILE`, `DOMAINS_FILE`). Si el servicio se creó desde el blueprint,
el siguiente despliegue lo aplica; si se creó a mano, hay que añadir el disco en
Settings → Disks y la variable `DOMAINS_FILE` en Environment.

El estado reconstruido desde los bloques no incluye los cambios hechos por la
app (quemas de dominios, comisión al minero). Se guardan como deltas por
dirección y se reaplican al restaurar, para que el suministro no se infle tras
un reinicio.

## Operación en producción

Servicio: Render `blast-network-core` (Docker, plan free, región oregon), repo
`Eliecer221/blast-network-core`, rama `main`, autoDeploy activo. Dominio:
`blast-network.vip`.

Variables de entorno del servicio:

```
CHAIN_FILE    /data/chain.json
DOMAINS_FILE  /data/domains.json
AUTO_MINE     1
SNAPSHOT_URL  https://raw.githubusercontent.com/Eliecer221/blast-network-core/chain-state/snapshot/chain.json
MINER_ADDRESS 0xb8AE095350e8B141204b4bD61894be08EFed54fc   (tesorería, solo dirección pública)
KEEP_BLOCKS   2000
```

`MINER_ADDRESS` es obligatorio en producción: sin él el nodo genera una wallet
aleatoria en cada arranque y las recompensas de minado quedan en direcciones que
nadie puede gastar.

Endpoints públicos:

```
GET  /                     app (con Accept: text/html) o ficha JSON
GET  /health               estado, altura, suministro y storage
GET  /metrics              métricas Prometheus
GET  /explorer/            explorador (bloques, txs, direcciones, dominios)
GET  /api/status|blocks|domains|address/:addr|config
POST /api/domains/register|renew|transfer|records
POST /                     RPC JSON-RPC (eth_*, net_*, blast_*)
GET  /internal/snapshot    snapshot de la cadena en JSON
```

`eth_sendTransaction` rechaza cualquier transacción sin firma; `eth_sendRawTransaction`
recupera el firmante con `ecdsaRecover` y valida nonce, saldo y duplicados.

Para reiniciar la cadena desde el bloque 0: borrar la rama `chain-state` y
redesplegar (el contenedor arranca sin `chain.json` ni snapshot). El workflow la
recrea con la cadena nueva en su siguiente ejecución.

## Dominios y contratos

La cadena no ejecuta contratos: `eth_call` y `eth_getCode` devuelven `0x`, y no
hay máquina virtual. Los dominios son estado nativo del nodo, como los saldos,
no un contrato inteligente. Si algún día se integra un EVM habrá que añadir
`code` y `storage` por cuenta, ejecutar en el minado y devolver recibos con logs.

## Estructura del Proyecto

```
src/
├── blockchain/     # Núcleo: estado derivado, validación y fork-choice
├── p2p/            # Red P2P: handshake cifrado, gossip y sincronización
├── wallet/         # Sistema de wallet CLI
├── miner/          # Software de minería
├── rpc/            # Servidor RPC
├── explorer/       # Explorador de bloques
├── contracts/      # Smart contract BLASTToken (misma rueda)
├── domains/        # Sistema de dominios .BLAST
└── utils/          # Utilidades
```

## Configuración de Red

### Metamask

El comando `npm run metamask` imprime la ficha de conexión y las cuentas con
saldo de la devnet (`npm run metamask -- --show-keys` muestra las claves).

1. Arranca el nodo con RPC y minado:

   ```bash
   AUTO_MINE=1 CHAIN_FILE=./chain.json npm run rpc
   ```

2. MetaMask → Configuración → Redes → Añadir red manualmente:

   | Campo | Valor |
   |---|---|
   | Nombre | BLAST Network |
   | URL RPC | `http://localhost:8545` |
   | Chain ID | `8888` |
   | Símbolo | BLAST |

3. Importa una cuenta con su clave privada (por ejemplo una de
   `devnet/accounts.json`, o la que imprima el nodo al minar).

El saldo aparece solo: BLAST es la moneda nativa de la red, no un token
ERC-20, así que no hay que "importar token". Las direcciones son EVM
estándar (`0x` + 40 hex con checksum EIP-55), las mismas que deriva MetaMask
de la clave privada.

Para enviar, MetaMask firma en local y manda los bytes por
`eth_sendRawTransaction`; el nodo recupera el firmante, comprueba la firma y
la encola como cualquier otra transacción. La comisión de red es el 1 % del
importe (50 % se quema), además del gas simbólico que pide MetaMask.

### Desplegar en un servidor

Con Docker:

```bash
docker build -t blast-node .
docker run -d -p 8545:8545 -v blast-data:/data blast-node
```

Variables de entorno:

| Variable | Efecto |
|---|---|
| `PORT` | puerto HTTP (por defecto 8545) |
| `AUTO_MINE=1` | mina un bloque cada 5 s |
| `MINER_ADDRESS` | dirección que recibe el reward (si falta, se genera una) |
| `CHAIN_FILE` | snapshot en disco; sin él, la cadena vive solo en memoria |
| `KEEP_BLOCKS` | poda: conserva solo los últimos N bloques |

`GET /health` devuelve altura, suministro y uptime, y el `HEALTHCHECK` del
contenedor lo usa. `GET /metrics` sirve el mismo estado en formato Prometheus
(altura, suministro, emitido, quemado, dificultad, mempool, memoria), listo
para un panel o una alerta.

**En marcha:** https://blast-network-core.onrender.com — nodo, RPC y app
unificada en el mismo servicio (`GET /health`, `POST /` JSON-RPC, `GET /`
la app).

El mismo servicio hace de explorador: `GET /explorer` lista los bloques,
y cada bloque, transacción y dirección tiene su página
(`/explorer/block/:n`, `/explorer/tx/:hash`, `/explorer/address/:addr`).
Es la URL que se le pasa a MetaMask al añadir la red:

| Campo | Valor |
|---|---|
| Nombre | BLAST Network |
| RPC | `https://blast-network-core.onrender.com` |
| Chain ID | `8888` |
| Símbolo | `BLAST` |
| Explorador | `https://blast-network-core.onrender.com/explorer` |

En Render hay un `render.yaml` listo (`plan: free`). Con el plan free el
servicio duerme tras ~15 min sin tráfico y no tiene disco: la cadena se
reinicia en cada arranque. Para que crezca de verdad, usa una instancia de
pago y descomenta el bloque `disk:` del `render.yaml`.

## Author

Yozhy Matmo Shigkito
