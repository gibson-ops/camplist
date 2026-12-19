# Camp List API. Build from the repo root, which holds the shared model:
#   docker build -f api/Dockerfile .
# Railway: set the service's Dockerfile path to api/Dockerfile, root directory to the repo root,
# and the pre-deploy command to `npm run migrate`.
FROM node:22-slim
WORKDIR /app
COPY schema.ts schemaDsl.ts ./
COPY api/package.json api/package-lock.json api/
RUN cd api && npm ci --omit=dev
COPY api/tsconfig.json api/
COPY api/src api/src
WORKDIR /app/api
ENV NODE_ENV=production
# tsx runs the TypeScript directly, so there is no build step. Starts in about a second, which
# is what a sleeping Railway service pays on its first request.
CMD ["node", "--import", "tsx", "src/index.ts"]
