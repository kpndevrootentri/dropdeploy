# Shared PocketBase for Entrify's per-user databases (see docs/pocketbase.md).
# Built by docker-compose.pocketbase.yml; BuildKit sets TARGETARCH.
FROM alpine:3.20

ARG PB_VERSION=0.40.6
ARG TARGETARCH
# Pinned per release: an upgrade bumps PB_VERSION and both sums together.
ARG PB_SHA256_AMD64=0e1f609158ed945f809f8a02ae012aa0427129c66ebb63c1aee76f2c0309373f
ARG PB_SHA256_ARM64=d22c66ceb67ca92b7d767f36d826e848a276bcfa3c197ead20bf87c42208984f

RUN set -eu; \
    apk add --no-cache ca-certificates unzip; \
    case "$TARGETARCH" in \
      amd64) sum="$PB_SHA256_AMD64" ;; \
      arm64) sum="$PB_SHA256_ARM64" ;; \
      *) echo "unsupported TARGETARCH '$TARGETARCH'" >&2; exit 1 ;; \
    esac; \
    zip="pocketbase_${PB_VERSION}_linux_${TARGETARCH}.zip"; \
    wget -q -O "/tmp/$zip" "https://github.com/pocketbase/pocketbase/releases/download/v${PB_VERSION}/$zip"; \
    echo "$sum  /tmp/$zip" | sha256sum -c -; \
    unzip -q "/tmp/$zip" pocketbase -d /usr/local/bin; \
    rm "/tmp/$zip"; \
    apk del unzip; \
    adduser -D -H -u 10001 pocketbase; \
    mkdir /pb_data && chown pocketbase:pocketbase /pb_data

COPY --chmod=755 entrypoint.sh /usr/local/bin/entrypoint.sh

USER pocketbase
VOLUME /pb_data
EXPOSE 8090
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
