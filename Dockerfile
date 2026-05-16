# syntax=docker/dockerfile:1.7
FROM mcr.microsoft.com/playwright:v1.50.0-jammy

WORKDIR /app

COPY package.json tsconfig.json /app/
RUN npm install --omit=optional --no-audit --no-fund

COPY shared /app/shared
COPY src /app/src

ENV NODE_ENV=production
ENV MERGETAKE_OUTPUT_DIR=/github/workspace/mergetake-output

ENTRYPOINT ["npx", "tsx", "/app/src/index.ts"]
