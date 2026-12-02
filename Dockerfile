FROM node:22-bookworm

# ffmpeg for cutting, Chromium for HyperFrames rendering, build tools for whisper.cpp
RUN apt-get update && apt-get install -y --no-install-recommends \
      ffmpeg chromium fonts-inter fonts-dejavu-core git cmake build-essential \
    && rm -rf /var/lib/apt/lists/*

ENV CHROME=/usr/bin/chromium \
    HYPERFRAMES_NO_TELEMETRY=1 \
    HYPERFRAMES_SKIP_SKILLS=1 \
    NODE_ENV=production

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .

# whisper.cpp in the place HyperFrames looks for it (same tag it would clone), built
# without -march=native: the build machine's CPU is not the one Railway runs it on.
ARG WHISPER_DIR=/root/.cache/hyperframes/whisper/whisper.cpp
RUN git clone -q --depth 1 --branch v1.9.5 https://github.com/ggml-org/whisper.cpp.git $WHISPER_DIR \
    && cmake -S $WHISPER_DIR -B $WHISPER_DIR/build -DGGML_NATIVE=OFF -DCMAKE_BUILD_TYPE=Release > /dev/null \
    && cmake --build $WHISPER_DIR/build --config Release -j --target whisper-cli > /dev/null

# Download the speech model once, so the first upload does not wait for it.
RUN ffmpeg -v error -f lavfi -i sine=d=2 /tmp/warm.wav \
    && (npx hyperframes transcribe /tmp/warm.wav --model small --json || true) \
    && test -n "$(ls /root/.cache/hyperframes/whisper/models)" \
    && rm -f /tmp/warm.wav /tmp/transcript.json

EXPOSE 3000
# Background removal ("Text hinter dem Kopf") runs on CPU; skip the CUDA download.
RUN npm install onnxruntime-node@1.21.1 --onnxruntime-node-install-cuda=skip \
      --prefix /root/.cache/hyperframes/optional/onnxruntime-node@1.21.1

CMD ["node", "server.js"]
