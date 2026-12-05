FROM node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS build
WORKDIR /app
COPY package*.json ./
RUN npm_config_registry=https://registry.npmjs.org npm_config_replace_registry_host=always npm ci --no-audit --no-fund
COPY index.html support.html vite.config.js ./
COPY src ./src
COPY server/wechat-notification-sources.json server/wechat-template-defaults.mjs server/wechat-semantic-plan.mjs ./server/
COPY server/presentation/motion-v1.css ./server/presentation/motion-v1.css
RUN npm run build

FROM node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS runtime-deps
WORKDIR /app
COPY package*.json ./
RUN npm_config_registry=https://registry.npmjs.org npm_config_replace_registry_host=always npm ci --no-audit --no-fund --omit=dev

FROM node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f
WORKDIR /app
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node server ./server
COPY --chown=node:node src/sms-notice-catalog.js ./src/sms-notice-catalog.js
COPY --chown=node:node scripts ./scripts
COPY --chown=node:node package.json ./package.json
COPY --from=runtime-deps --chown=node:node /app/node_modules ./node_modules
RUN mkdir -p /app/data && chown node:node /app/data
USER node
ENV DATA_DIR=/app/data AUTHORITY_ENV_FILE=/app/data/operator.env
EXPOSE 17441
CMD ["node", "server/index.mjs"]
