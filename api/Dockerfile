# Camp List API.
#   docker build -f api/Dockerfile .
# Railway: set the service's Dockerfile path to api/Dockerfile, root directory to the repo root,
# and the pre-deploy command to `npm run migrate`.
FROM node:26-slim
WORKDIR /app
COPY api/package.json api/package-lock.json api/
# --ignore-scripts: no runtime dependency needs one, and a dev tool's esbuild check fails here.
RUN cd api && npm ci --omit=dev --ignore-scripts
COPY api/tsconfig.json api/
COPY api/src api/src
COPY api/drizzle api/drizzle
WORKDIR /app/api
ENV NODE_ENV=production
# tsx runs the TypeScript directly, so there is no build step. Starts in about a second, which
# is what a sleeping Railway service pays on its first request.
CMD ["node", "--import", "tsx", "src/index.ts"]
