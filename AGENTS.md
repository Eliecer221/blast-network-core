# AGENTS.md

Contexto para futuras sesiones sobre este repo.

## Qué es (y qué no es)

Prototipo/simulación de blockchain en Node.js. No hay red P2P ni consenso real:
`eth_submitWork` no verifica el PoW, las firmas no se comprueban en el flujo de
bloques y los saldos viven en un `Map` en memoria. No presentarlo como una
blockchain operativa.

## Tokenomics: la rueda

Definidas en `src/blockchain/index.js` (`TOKENOMICS`) y replicadas en
`src/contracts/BLASTToken.sol`:

- Premine 0: el génesis no asigna saldo a nadie.
- Bloques de 5 s (17.280/día), máximo 10.000 tx por bloque.
- Emisión 12 BLAST/bloque, halving cada 6.307.200 bloques (1 año).
- Tope duro de 42 M BLAST (`TOKENOMICS.maxSupply`): la emisión se recorta a lo
  que queda, el último bloque acuña el resto y después solo se cobran comisiones.
- Cola mínima de 0,5 BLAST/bloque en el calendario. Con el ritmo actual (12
  BLAST cada 5 s) el tope llega en ~202 días, antes del primer halving.
- Dificultad: retarget cada 5 bloques, ±1, tope 4 (el PoW compara ceros
  hexadecimales: cada nivel cuesta 16x).
- Comisión 1 %: 50 % se quema (`totalBurned`), 50 % va al pozo y lo cobra el
  minero del bloque que incluye la transacción.
- Suministro neto = `totalEmitted - totalBurned`, con tope duro de 42 M.

Si cambias estas constantes, actualiza también el contrato, los tests, el
README, `docs/Whitepaper.md` y `config/genesis.json`.

## Red P2P (`src/p2p/`)

- `crypto.js`: identidad (secp256k1), handshake ECDH efímero + HKDF y sesión
  AES-256-GCM con contador por dirección.
- `peer.js`: framing por longitud, tope de 4 MB, cierre ante cualquier anomalía.
- `node.js`: handshake, gossip, sync por trabajo acumulado, rate limit y bans.
- `node-cli.js`: nodo ejecutable (`npm run p2p`).

Reglas que no se deben romper:

- El estado de consenso (saldos, nonces, emitido, quemado, dificultad) se
  **deriva** de los bloques. `recomputeState()` lo reconstruye; nunca se confía
  en el estado que manda un peer.
- El génesis es fijo (`GENESIS_TIMESTAMP`). Si cambia, cada nodo tiene una
  cadena distinta y no hay red.
- El reward de un bloque es `emisión + comisiones de las tx incluidas`, todo
  calculable por cualquier nodo. Las comisiones de la app (dominios, swap) se
  liquidan en local y **no** entran en el bloque.
- El fork-choice es por trabajo acumulado (`16^dificultad`), no por altura.

## Direcciones y compatibilidad EVM

- Las direcciones son EVM estándar: `0x` + últimos 40 hex de keccak(pubkey),
  con checksum EIP-55 (`src/blockchain/address.js`). MetaMask deriva la misma
  dirección desde la misma clave privada.
- Las transacciones pueden venir firmadas de dos formas: la propia
  (sha256 sobre `from|to|amount|nonce`) o crudas de una wallet EVM
  (`tx.raw`, RLP). `verifyExternalTransaction` recupera el firmante y lo
  compara con `from`; `validateBlock` acepta ambas.
- `eth_sendRawTransaction` soporta legacy EIP-155 y tipo 2 (EIP-1559).
- No hay EVM: no se despliegan contratos ni se importan tokens ERC-20.
  `eth_getCode` devuelve `0x` a propósito.


## Peers por WebSocket (lo que hace posible la red abierta)

El nodo público del hosting (Render/Cloudflare) **no puede recibir TCP crudo**:
solo se publica el 443. Por eso el nodo RPC levanta además una puerta P2P en
`wss://<host>/p2p`, sobre el mismo servidor HTTP, con el mismo protocolo y el
mismo cifrado. `src/p2p/ws-socket.js` adapta un WebSocket al contrato de socket
que espera `Peer`, así que ambos transportes comparten handshake y mensajes.

Variables: `P2P_SEEDS` (semillas separadas por coma, `wss://host/p2p` o
`host:puerto`), `P2P_SEED_INTERVAL_MS` (reintento, 30 s por defecto) y
`P2P_DISABLED=1` para apagar el P2P. `GET /api/p2p` publica nodeId, URL ws,
peers y altura: es lo que se copia como semilla en otro nodo.

Para levantar un segundo nodo:

```
node src/p2p/node-cli.js --ws-port 9345 --seeds wss://blast-network.vip/p2p
```

El CLI acepta `--ws-port` para recibir peers por proxy y `--seeds` con URLs
`ws://` o `wss://` además de `host:puerto`.

La cadena pública se guarda podada (`KEEP_BLOCKS`), así que un nodo nuevo no
puede validar desde el génesis: al pedir la cadena desde el bloque 0 el origen
manda también el estado del checkpoint y el receptor lo adopta solo si no tiene
historia propia (`Blockchain.replaceChain(blocks, snapshot)`). Ese tramo previo
al checkpoint es de confianza; el resto se valida entero (enlace, PoW, firmas y
calendario). El retarget de los primeros `RETARGET_WINDOW` bloques no es
verificable sin la ventana anterior. Una cadena que no mejora la nuestra se
ignora en silencio: no se expulsa al peer.

Varios mineros: cada nodo acuña con su propia `--miner` y `--interval`, y el intervalo lleva
jitter (20 %) para que dos nodos no acuñen siempre a la vez. Si coinciden, el
bloque competidor fuerza la comparación de cadenas y desempata el hash más bajo
(`esMejorCadena`), así que la red converge sola; el que va por detrás deja de
acuñar (`hayCadenaMejor`) hasta adoptar la cadena del otro. Ojo: el reward es por bloque, así que dos
mineros a 5 s duplican la emisión. Con dos mineros se pone el público a
`MINING_INTERVAL=10` y el segundo a `--interval 10`: la red sigue a un bloque
cada 5 s y el reward se reparte entre las dos direcciones.
## Descubrimiento de peers

- `hello` y `hello_ack` anuncian `listenPort`. Sin ese dato el puerto que se ve
  es el efímero de la conexión y reconectar con él no funciona.
- Al quedar listo un peer se envía `getaddr`; `onAddr` filtra auto-conexión,
  duplicados y baneados antes de conectar.

## Poda y despliegue

- `Blockchain.prune(n)` y `snapshot()/restore()` permiten correr meses sin
  crecer sin freno. `baseHeight`/`baseWork` sostienen el estado podado.
- Un nodo podado deshabilita `replaceChain`: no puede revalidar lo que no tiene.
- `Dockerfile` + `render.yaml` despliegan un proceso que sirve RPC, mina y
  persiste (`AUTO_MINE=1`, `CHAIN_FILE`, `KEEP_BLOCKS`).

## Devnet y contrato

- `create-devnet.js` (`npm run devnet`): mina hasta el suministro pedido y deja
  `devnet/chain.json` + `devnet/accounts.json`. Nada de premine: los fondos son
  emisión. Las transferencias de prueba van firmadas para que la cadena la
  acepte un nodo con `requireSignature`.
- `verify-contract.js` (`npm run verify-contract`): compila el contrato y
  compara sus constantes con `TOKENOMICS`. Si divergen, falla. Es la barrera que
  evita desplegar un token que reparte distinto que la cadena.
- `devnet/` no se versiona: contiene claves privadas de desarrollo.

## Comandos

```bash
npm test                  # jest, 16 tests del núcleo
node verify-integration.js  # comprueba emisión, quema y suministro
npm run rpc               # RPC en :8545 (chain id 8888)
npm run explorer          # explorador en :3000 (requiere ejs)
npm run wallet            # CLI de wallet
```

## Trampas conocidas

- `secp256k1` v4 **no** tiene `sign`/`verify`: usa `ecdsaSign`/`ecdsaVerify`,
  que devuelven `Uint8Array` (envolver con `Buffer.from(...)` antes de
  `.toString('hex')`). Igual con `publicKeyCreate`.
- El RPC habla wei; los saldos internos están en BLAST. Usa `toWeiHex` /
  `fromWeiToBlast` en `src/rpc/server.js`.
- `eth_submitWork` exige la dirección del minero como cuarto parámetro.
- `adjustDifficulty()` solo actúa cada 10 bloques; si se ajusta bloque a bloque
  en tests, la dificultad se dispara y el minado se cuelga.
- El explorador necesita `ejs` (está en `dependencies`).
- El cron de GitHub Actions no se ejecuta en este repositorio (0 ejecuciones
  programadas en 6 días con `*/15` y `*/5`). No confiar en `schedule` para nada
  crítico: el snapshot lo publica el nodo (`src/rpc/snapshotPublisher.js`) cada
  `SNAPSHOT_PUBLISH_MINUTES` con la API de Git, y también al recibir SIGTERM.
- `GET /` sirve el HTML salvo que el cliente pida `application/json` sin aceptar
  `text/html`. Los rastreadores piden `Accept: */*`: si vuelve a contestar la
  ficha JSON por defecto, se pierden las tarjetas al compartir y la indexación
  (los `og:` nunca llegan). `robots.txt` y `sitemap.xml` son estáticos en
  `src/app/public`, y el sitemap apunta al dominio de producción.
- Las direcciones se guardan en minúsculas (`clave()` en `src/blockchain/index.js`).
  MetaMask manda checksum: sin normalizar, el mismo saldo aparece como dos cuentas.
- El botón **Retirar todo** de la app (`app.js`) rellena el saldo completo, pero
  el nodo cobra `cantidad + 1 %`: con el saldo íntegro la transferencia falla por
  saldo insuficiente. El máximo real es `saldo / 1.01` (lo usa `/retirar`).

## Cartera de la app (estilo MetaMask)

- La interfaz vive en `src/app/public/index.html` + `app.js`. La pestaña Cartera
  es el inicio y cada acción abre **su propia pantalla** (`[data-screen]`:
  `enviar`, `recibir`, `retirar`, `ganancias`, `dominios`) con `abrirPantalla()`,
  que empuja `#pantalla` al historial para que el gesto de atrás del móvil cierre
  la ventana. Un enlace directo (`/  #retirar`) abre esa pantalla al cargar.
- "Ganancias" es dinero **que entró** (`income`: transferencias recibidas y
  minería) más el faucet. Retirar baja el saldo pero no el total: es historial.
  Se calcula en `getEarnings()`/`getActivity()` de `src/blockchain/index.js` y se
  sirve en `/api/earnings/:address` y `/api/activity/:address?limit=`.
- El QR de recibir lo genera el nodo en `/api/qr/:address` (dependencia `qrcode`,
  SVG con caché de un día). Sin cuenta conectada la pantalla no muestra un QR vacío.
- El hash que devuelve `/api/activity` va **sin** `0x`: el explorador exige
  `/explorer/tx/0x<hash>` (`const HASH = /^0x[0-9a-fA-F]{64}$/`). Si cambias uno,
  cambia el otro o los enlaces dan 404.
- El faucet guarda su libro en la carpeta de `DOMAINS_FILE`. `createAppApi` **no**
  acepta `domainsFile` por parámetro: lee la variable de entorno. En los tests hay
  que fijar `process.env.DOMAINS_FILE` a un directorio temporal o los límites por
  IP y el registro real se arrastran entre suites.
- Retirar reutiliza `enviarBlast()` (misma firma MetaMask que Enviar). La comisión
  del 1 % se cobra aparte: retirar 4 de 10 deja 5,96 disponibles.
- La app funciona **sin billetera**: `#manual-form` acepta una dirección pegada
  (`0x…`, 42 caracteres) y la guarda en `localStorage` como `blast:cuenta-manual`.
  En ese modo `state.manual` es `true`: se consulta saldo, ganancias y movimientos,
  pero `enviarBlast()` se corta antes de firmar con un aviso de solo lectura. La
  cuenta pegada manda sobre la billetera al recargar; conectar la reemplaza.
- `detectarBilletera()` prefiere Brave (`isBraveWallet`) sobre MetaMask y revisa
  `window.ethereum.providers` cuando conviven varias. El botón muestra el nombre
  elegido ("Brave Wallet conectada").
- Cada pestaña tiene su hash (`#cartera`, `#actividad`, `#red`) y `pantallaDesdeHash()`
  atiende el arranque y `hashchange` por igual. Los formularios llevan `novalidate`:
  los mensajes de validación son los de la app, en español.
- El limitador de peticiones va **solo** en `/api` y en el RPC (600/min por IP).
  Nunca lo pongas global: tumbaba la propia web y sus ficheros.
- El minado se enciende y se apaga desde la app (`POST /api/mining`), pero el
  **reward nunca cambia de destino**: `createMining()` en `src/rpc/mining.js`
  recibe la dirección una sola vez (`MINER_ADDRESS` o, si falta, `MOTHER_WALLET`).
  Sin `MINER_ADDRESS` el nodo paga a una clave aleatoria por arranque y esos BLAST
  se pierden al reiniciar: en producción hay que fijar la variable en Render.
- Pausar o reanudar exige **firma del minero** (`personal_sign` sobre el mensaje
  que sirve `GET /api/mining` en `mensajes.activar`/`mensajes.pausar`). Sin firma
  es 401; con la firma de otra cuenta, 403. Si el operador define
  `MINING_ADMIN_TOKEN`, un `x-mining-token` válido salta la firma (para curl).
  El limitador del endpoint es 20/min: no se puede usar para machacar la red.
- La tarjeta «Minado» vive en la cartera y se repinta en cada `refresh()`: badge
  verde con `blast_mining_activo`, altura, hace cuánto fue el último bloque y el
  destino del reward. El botón se pinta deshabilitado si la billetera conectada
  no es la del minero.
- La pestaña Minado (`#minado`) dibuja el acuñado con SVG hecho a mano en
  `app.js` (`graficoBarras`): sin librerías de gráficos, sin canvas y sin CDN
  extra. Cada refresco reemplaza las barras y la animación `blast-barra` las
  hace crecer, así el gráfico se mueve aunque los datos no cambien.
- La serie sale de `GET /api/mining/series?bucket=&buckets=&address=`. Agrupa la
  cadena que el nodo conserva (`KEEP_BLOCKS`), rellena los huecos con ceros (los
  parones se ven) y admite tramos de 5 s a 3600 s y 5–120 puntos. La app pide
  `bucket=7&buckets=40`: con bloques cada 5 s las barras alternan 1 y 2 bloques y
  el gráfico no sale plano. Con tramos de 10 s sale todo igual y parece muerto.
- El HTML de `/` se sirve con la fecha de `app.js` en el `src`
  (`paginaConVersion`). Sin eso, tras un despliegue la pestaña abierta sigue
  ejecutando el JS viejo y la pantalla nueva no aparece.
- La tarjeta «Proyección de ganancia» de `#minado` no hace cuentas en el
  navegador: el endpoint devuelve `proyeccion` ya resuelta para 24 h y un solo
  minero, contando los halvings era a era (`acunarEnBloques`), y la app solo
  reparte ese número entre las horas encendidas y los mineros elegidos. Los
  chips de horas y mineros se guardan en `localStorage` (`blast:proyeccion`).
- `TOKENOMICS.maxSupply` (42 M) es un tope duro y forma parte del consenso:
  `emissionAt()` recorta el calendario a lo que quede (`getRemainingSupply()`) y
  `validateBlock` exige esa misma emisión, así que un nodo no puede acuñar de
  más. Al llegar al tope el bloque solo paga comisiones y el faucet responde
  `Supply cap reached`. `blockRewardAt()` sigue siendo el calendario puro (12 →
  6 → 3 → 1,5 → 0,75 → cola 0,5) para tests y consultas. A 12 BLAST cada 5 s el
  tope se alcanza en ~202 días, antes del primer halving (~365), así que el
  suministro final son 42 M exactos y el halving solo se verá si el ritmo baja.
- `verify-contract.js` compila `BLASTToken.sol` con solc y compara constantes con
  `TOKENOMICS`; el contrato también recorta `blockReward()` con `MAX_SUPPLY`.


## Enlace de pago (`/pagar`)

`/pagar?to=<0x…|dominio.blast>&amount=<n>&concepto=<texto>` sirve la página
`src/app/public/pagar.html`. Resuelve el destino con `/api/resolve/`, cambia la
cadena antes de firmar y solo entonces pide `eth_sendTransaction` con
`value = amount` (el destino recibe la cantidad íntegra; la comisión del 1 % se
cobra aparte al pagador). La app genera el enlace con el botón "Copiar enlace de
cobro" de la pantalla Recibir.
## Modo retiro (`/retirar`)

La wallet se pone en la red 8888 al conectar: `wallet_switchEthereumChain` y, si la
billetera responde 4902 (cadena desconocida), `wallet_addEthereumChain` con los datos
de `datosRed()`. La app hace lo mismo con los botones "Cambiar a BLAST Network" y
"Añadir la red a mi billetera" de la pestaña Red; sin ese paso la firma se iría a
otra cadena.

Página aparte, sin tocar la app, para mover BLAST a otra billetera:

- `src/app/public/retirar.html`: HTML+JS autocontenido (sin Tailwind, sin build).
  Conecta la billetera, resuelve dominios `.blast` con `/api/resolve/:name` y
  firma con `eth_sendTransaction`; el historial vive en `localStorage`
  (`blast:retiros`).
- `GET /retirar` la sirve desde `src/rpc/server.js` **antes** de
  `express.static`, con `Cache-Control: no-store`.
- `POST /api/withdraw/quote` cotiza con `cotizarRetiro()` de
  `src/app/withdraw.js`: comisión aparte, `maximo = saldo / (1 + feeRate)` y
  errores de destino/cantidad. No escribe nada en la cadena.
- La app principal tiene su propia pantalla `retirar` (`[data-screen]`); esta
  página es el camino aislado y no la sustituye.
