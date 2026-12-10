FROM node:22-bookworm-slim AS build

WORKDIR /app
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*

COPY client/package*.json ./client/
COPY server/package*.json ./server/
RUN npm ci --prefix client && npm ci --prefix server

COPY client ./client
COPY server ./server
RUN npm --prefix client run build \
  && npm --prefix server run build \
  && npm prune --prefix server --omit=dev

FROM node:22-bookworm-slim

WORKDIR /app
RUN mkdir -p /data
ENV NODE_ENV=production
ENV DB_FILE=/data/workloom.db

COPY --from=build /app/server/package.json ./server/package.json
COPY --from=build /app/server/node_modules ./server/node_modules
COPY --from=build /app/server/dist ./server/dist
COPY --from=build /app/client/dist ./client/dist

EXPOSE 3001
CMD ["node", "server/dist/src/index.js"]
