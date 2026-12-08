FROM node:22-alpine AS frontend
WORKDIR /src/web
COPY web/package*.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

FROM golang:1.27.4-alpine AS backend
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd ./cmd
COPY internal ./internal
COPY migrations ./migrations
RUN CGO_ENABLED=0 go build -o /out/queuelab ./cmd/server

FROM alpine:3.21
RUN apk add --no-cache ca-certificates tzdata python3 postgresql-client
WORKDIR /app
COPY --from=backend /out/queuelab ./queuelab
COPY migrations ./migrations
COPY --from=frontend /src/web/dist ./web/dist
COPY telegram ./telegram
COPY internal/server/feed.sql ./telegram/feed.sql
ENV PORT=8080
EXPOSE 8080
ENTRYPOINT ["./queuelab"]
