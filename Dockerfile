# syntax=docker/dockerfile:1
# titular-direto — imagem multi-stage, usuário não-root.
FROM node:26.14.0-bookworm-slim@sha256:c54438ba7af5c051f986abcbd084d07111a0c442343f3c27941806a4dddcb57c AS build
# Ferramentas de build: better-sqlite3/argon2 precisam compilar o módulo
# nativo quando não há prebuild para a versão do Node (node-gyp).
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:26.14.0-bookworm-slim@sha256:c54438ba7af5c051f986abcbd084d07111a0c442343f3c27941806a4dddcb57c AS runtime
ENV NODE_ENV=production
WORKDIR /app
# Remove o npm da imagem final: o npm não é usado em runtime (só
# `node dist/server.js`), e as dependências embutidas dele (tar,
# cross-spawn, glob...) acumulavam achados HIGH/CRITICAL no Trivy sem
# nenhuma utilidade no container. `apt-get upgrade` aplica as correções
# de segurança do Debian bookworm sobre a base pinada por digest (o
# Trivy HIGH/CRITICAL bloqueia o CI — auditoria integral 13/12 achou
# 16 HIGH na base sem upgrade).
RUN apt-get update && apt-get upgrade -y && rm -rf /var/lib/apt/lists/* \
  && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack
RUN groupadd -r app && useradd -r -g app app \
  && mkdir -p /app/data && chown -R app:app /app
USER app
COPY --from=build --chown=app:app /app/package.json /app/package-lock.json ./
COPY --from=build --chown=app:app /app/node_modules ./node_modules
COPY --from=build --chown=app:app /app/dist ./dist
COPY --from=build --chown=app:app /app/web/dist ./web/dist
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/health').then(r=>{process.exit(r.ok?0:1)}).catch(()=>process.exit(1))"
CMD ["node", "dist/server.js"]
