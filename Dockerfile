FROM node:22-alpine

WORKDIR /app

# Dependencias primero: así el cache de capas no se invalida al tocar el código.
COPY package*.json ./
RUN npm ci --omit=dev

COPY src ./src
COPY config ./config

# Sin PORT fijo: Render inyecta el suyo y el código ya usa 8545 por defecto.
ENV NODE_ENV=production \
    AUTO_MINE=1 \
    CHAIN_FILE=/data/chain.json \
    KEEP_BLOCKS=2000

RUN mkdir -p /data
VOLUME ["/data"]

EXPOSE 8545

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
    CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8545)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/rpc/server.js"]
