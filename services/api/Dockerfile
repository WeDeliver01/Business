# syntax=docker/dockerfile:1.7
# Mind your Business API: a static Go binary on a distroless, non-root base. No shell in the runtime image.

# Base images are arguments so a registry mirror can be used: --build-arg GO_IMAGE=mirror.example/golang:1.26-alpine
ARG GO_IMAGE=golang:1.26-alpine
ARG RUNTIME_IMAGE=gcr.io/distroless/static-debian12:nonroot

FROM ${GO_IMAGE} AS build
WORKDIR /src
ENV CGO_ENABLED=0 GOFLAGS=-trimpath
COPY go.mod go.sum ./
# Behind a TLS-inspecting proxy, pass its CA as a build secret (never stored in a layer):
#   docker build --secret id=ca,src=/path/to/proxy-ca.pem ...
RUN --mount=type=secret,id=ca,required=false --mount=type=cache,target=/go/pkg/mod \
    if [ -f /run/secrets/ca ]; then cat /etc/ssl/certs/ca-certificates.crt /run/secrets/ca > /tmp/ca.pem; export SSL_CERT_FILE=/tmp/ca.pem; fi; \
    go mod download
COPY . .
ARG VERSION=dev
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    go build -ldflags="-s -w -X main.version=${VERSION}" -o /out/api ./cmd/api

FROM ${RUNTIME_IMAGE}
COPY --from=build /out/api /api
# Local document storage, used only when STORAGE_DRIVER=local; mount a volume here.
WORKDIR /data
ENV HTTP_ADDR=:8080 STORAGE_DIR=/data/documents
EXPOSE 8080
USER nonroot:nonroot
HEALTHCHECK --interval=10s --timeout=4s --start-period=10s --retries=6 CMD ["/api", "healthcheck"]
ENTRYPOINT ["/api"]
