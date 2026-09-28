ARG GO_IMAGE=golang:1.24.8-alpine3.22@sha256:3d78beb141d98f42337f1252ecf2a5f20374109929a4c3f6817f9e4179cc0ae5
ARG RUNTIME_IMAGE=alpine:3.22@sha256:5291449c3df73caf6ed85e649dec1b9e818b39a5d8c871e97afc13e9cd5e8fa8

FROM --platform=$BUILDPLATFORM ${GO_IMAGE} AS build

ARG MC_VERSION=RELEASE.2025-08-13T08-35-41Z
ARG MC_COMMIT=7394ce0dd2a80935aded936b09fa12cbb3cb8096
ARG TARGETOS
ARG TARGETARCH

RUN apk add --no-cache ca-certificates git
RUN git clone --depth 1 --branch "${MC_VERSION}" https://github.com/minio/mc.git /src \
    && test "$(git -C /src rev-parse HEAD)" = "${MC_COMMIT}"
WORKDIR /src
RUN release_date="${MC_VERSION#RELEASE.}" \
    && ldflags="$(MC_RELEASE=RELEASE go run buildscripts/gen-ldflags.go "${release_date}")" \
    && CGO_ENABLED=0 GOOS="${TARGETOS}" GOARCH="${TARGETARCH}" go build -tags kqueue -trimpath --ldflags "${ldflags}" -o /out/mc \
    && mkdir -p /out/licenses \
    && cp LICENSE CREDITS /out/licenses/

FROM ${RUNTIME_IMAGE} AS runtime

ARG MC_VERSION=RELEASE.2025-08-13T08-35-41Z
ARG MC_COMMIT=7394ce0dd2a80935aded936b09fa12cbb3cb8096

LABEL org.opencontainers.image.title="Molitva MinIO Client" \
      org.opencontainers.image.description="Pinned MinIO Client build from the archived upstream source" \
      org.opencontainers.image.source="https://github.com/minio/mc" \
      org.opencontainers.image.version="${MC_VERSION}" \
      org.opencontainers.image.revision="${MC_COMMIT}" \
      org.opencontainers.image.licenses="AGPL-3.0-only"

RUN apk add --no-cache ca-certificates

COPY --from=build /out/mc /usr/local/bin/mc
COPY --from=build /out/licenses /licenses

RUN mc --version

ENTRYPOINT ["mc"]
