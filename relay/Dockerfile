FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY relay/server.mjs ./relay/server.mjs
COPY plugins/builtin/remote-companion/src/protocol.ts ./plugins/builtin/remote-companion/src/protocol.ts
USER node
ENV HOST=0.0.0.0 PORT=8787
EXPOSE 8787
CMD ["node", "relay/server.mjs"]
