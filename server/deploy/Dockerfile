FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json ./
COPY src ./src
COPY test ./test
COPY .generated ./.generated
RUN npm run build && npm test && npm prune --omit=dev --no-audit --no-fund

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=2567
COPY package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY src ./src
COPY .generated ./.generated
USER node
CMD ["node", "src/server.ts"]
