FROM public.ecr.aws/docker/library/node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force && apk add --no-cache su-exec
COPY server.js ./
COPY lib ./lib
COPY public ./public
ARG BUILD_DATE=
ARG BUILD_SHA=
ENV NODE_ENV=production DATA_DIR=/data PORT=8080 BUILD_DATE=$BUILD_DATE BUILD_SHA=$BUILD_SHA
EXPOSE 8080
# runs as a normal user, never root: started as root, the entrypoint hands the data folder to that user first
COPY deploy/entrypoint.sh /usr/local/bin/entrypoint
ENTRYPOINT ["entrypoint"]
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null || exit 1
CMD ["node", "--disable-warning=ExperimentalWarning", "server.js"]
