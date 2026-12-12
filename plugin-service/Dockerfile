FROM node:24-bookworm-slim
WORKDIR /app
RUN mkdir /data && chown node:node /data
COPY server.mjs package.mjs admin.html admin.js admin.css ./
USER node
ENV YIERBUBU_PLUGIN_HOST=0.0.0.0 \
    YIERBUBU_PLUGIN_PORT=8788 \
    YIERBUBU_PLUGIN_DATA_DIR=/data
EXPOSE 8788
CMD ["node", "server.mjs"]
