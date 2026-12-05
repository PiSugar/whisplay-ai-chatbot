FROM node:22-bookworm-slim
# Bootstrap HTTPS with Node's bundled root certificates until ca-certificates is installed.
RUN mkdir -p /etc/ssl/certs && \
    node -p 'require("node:tls").rootCertificates.join("\n")' > /etc/ssl/certs/ca-certificates.crt && \
    sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources && \
    apt-get -o Acquire::Retries=3 update && \
    DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=3 install -y --no-install-recommends \
        alsa-utils ca-certificates curl ffmpeg git iproute2 libdrm2 libfreetype6 libjson-c5 libjpeg62-turbo fonts-dejavu-core libasound2-plugins libsox-fmt-mp3 \
        mpg123 procps python3-cairosvg python3-flask python3-libgpiod python3-numpy \
        python3-opencv python3-pil python3-smbus python3-spidev sox unzip && \
    rm -rf /var/lib/apt/lists/*
