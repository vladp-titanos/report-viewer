FROM node:22-bookworm-slim

WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci --omit=dev \
  && npm cache clean --force \
  && apt-get purge -y --auto-remove python3 make g++

COPY src ./src

RUN mkdir -p /data \
  && chown -R node:node /app /data

ENV NODE_ENV=production
USER node

EXPOSE 3000 8080

CMD ["node", "src/server.js"]
