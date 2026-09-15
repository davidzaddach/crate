FROM python:3.11-bookworm

ENV PYTHONUNBUFFERED=1 \
    DEBIAN_FRONTEND=noninteractive \
    UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    CRATE_DOCKER=1 \
    CRATE_DATA_DIR=/data \
    CRATE_BEATS_DIR=/beats

# pywebview (GTK/WebKit), essentia audio, virtual desktop for GUI
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    ca-certificates \
    libgtk-3-0 \
    libwebkit2gtk-4.1-0 \
    gir1.2-gtk-3.0 \
    gir1.2-webkit2-4.1 \
    python3-gi \
    python3-gi-cairo \
    libgstreamer1.0-0 \
    gstreamer1.0-plugins-base \
    gstreamer1.0-plugins-good \
    libsndfile1 \
    ffmpeg \
    xvfb \
    x11vnc \
    fluxbox \
    novnc \
    websockify \
    && rm -rf /var/lib/apt/lists/*

RUN curl -LsSf https://astral.sh/uv/install.sh | sh
ENV PATH="/root/.local/bin:${PATH}"

WORKDIR /app

COPY pyproject.toml uv.lock README.md ./
COPY crate ./crate

RUN uv sync --frozen --extra ml --extra gui

COPY docker/entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

VOLUME ["/data", "/beats"]

EXPOSE 6080

ENTRYPOINT ["/entrypoint.sh"]
CMD ["gui"]
