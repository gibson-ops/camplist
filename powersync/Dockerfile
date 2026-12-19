# The PowerSync service with Camp List's config baked in. Build context: this directory.
# Always on: it holds Postgres's replication stream open, so it cannot sleep (see api/README.md).
FROM journeyapps/powersync-service:1.31.1
COPY service.yaml sync-config.yaml /config/
ENV POWERSYNC_CONFIG_PATH=/config/service.yaml
CMD ["start", "-r", "unified"]
