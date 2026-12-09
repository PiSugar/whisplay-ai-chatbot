FROM node:22-bookworm-slim
RUN mkdir -p /etc/ssl/certs && node -p 'require("node:tls").rootCertificates.join("\n")' > /etc/ssl/certs/ca-certificates.crt && \
    sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources && \
    apt-get -o Acquire::Retries=3 update && \
    apt-get -o Acquire::Retries=3 install -y --no-install-recommends build-essential cmake pkg-config patch \
        libdrm-dev libfreetype6-dev libjson-c-dev libjpeg62-turbo-dev ca-certificates curl && \
    rm -rf /var/lib/apt/lists/*
