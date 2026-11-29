# EASY EAI EAI182X-M2

Whisplay can use the RK182X over PCIe for local text chat, photo questions,
and speech recognition. It can also call the RKNN3 speech synthesis demo
when the model and runtime can produce WAV audio. Install the ARM64 RKNN3
runtime and PCIe driver, then check the device before setting up any models.

```bash
lspci -nnk
systemctl is-active rknn3
sudo rknn-smi info
```

[EASY EAI host setup](https://www.easy-eai.com/document_details/38/1664) ·
[Rockchip RKNN3 runtime downloads](https://github.com/airockchip/rknn3-toolkit#cloud-drive-resources)

## Download the models

These examples use the RKNNAI release `v1.1.0` with RKNN3 Runtime 1.2.0.
Use Qwen3.5-2B by default on RK1828. Its model package contains the text model
and vision encoder, so the same server can handle chat and photo questions.
The Qwen3.5-4B package uses the same interface and needs more memory at startup.
Run one Qwen model server at a time on a 5 GB RK1828.

```bash
work="$HOME/eai182x"
qwen_model=Qwen3.5-2B
qwen_repo=RKNNAI/RK182X-VLM-Qwen3.5-2B
vlm_variant=Qwen3.5-2B-384x384-w4a16-8-64000
hf download "$qwen_repo" --revision v1.1.0 \
  --include "$vlm_variant/**" --local-dir "$work/models"
(cd "$work/models/$vlm_variant" && sha256sum -c SHA256SUMS) || exit 1
```

The same releases are available on ModelScope. The model cards include download
commands. [Qwen3.5-2B](https://www.modelscope.cn/models/RKNNAI/RK182X-VLM-Qwen3.5-2B) ·
[Qwen3.5-4B](https://www.modelscope.cn/models/RKNNAI/RK1828-VLM-Qwen3.5-4B)

## Chat and photo questions

Start this command in a separate terminal or supervise it as a local service.
Whisplay connects to the running server.

```bash
cd "$work/models/$vlm_variant"
rkllm3-server --host 127.0.0.1 --port 8080 --alias "$qwen_model" \
  --model "${qwen_model}-llm.rknn" --weight "${qwen_model}-llm.weight" \
  --vocab "${qwen_model}-llm.tokenizer.gguf" --embed "${qwen_model}-llm.embed.bin" \
  --model2 "${qwen_model}-vision.rknn" --weight2 "${qwen_model}-vision.weight" \
  --img-start '<|vision_start|>' --img-end '<|vision_end|>' \
  --img-content '<|image_pad|>' --img-width 384 --img-height 384 \
  --reasoning off --reasoning-format deepseek --ctx-size 4096 --n-predict 256
```

Check `curl -f http://127.0.0.1:8080/v1/models` before starting Whisplay.
With both providers set to `eai182x` and the same model alias, Whisplay attaches
the photo to the next question and keeps it available while that turn is in
chat history. Taking a new photo replaces the previous attachment when you ask
the next question. With a tool-capable chat model, you can enable tools and
set `USE_CAPTURED_IMAGE_IN_CHAT=false` to use `describeImage`. [RKLLM3 Server manual](https://github.com/airockchip/rknn3-toolkit/blob/main/doc/EN/06_RKLLM3_Server_User_Guide_V1.2.0.pdf)

To switch to 4B, use the following values for the model download and server
commands. Set `EAI182X_LLM_MODEL=Qwen3.5-4B` in Whisplay's `.env`. If you have
set `EAI182X_VISION_MODEL` explicitly, update it to the same alias.

```bash
qwen_model=Qwen3.5-4B
qwen_repo=RKNNAI/RK1828-VLM-Qwen3.5-4B
vlm_variant=Qwen3.5-4B-384x384-w4a16-8-28672
```

After chat and photo requests, both packages used over 4.8 GB of the 5 GB
RK1828 in testing. Qwen3-ASR failed to initialize alongside either package.
Reducing the 2B server context to 2048 did not reduce its card memory use.
Use a CPU ASR provider with these model packages for offline voice chat.

## Speech recognition

For the Qwen3.5 setup, use the existing CPU Zipformer provider. Follow the
[Zipformer installation](zipformer-asr.md) and select the
[small Chinese–English model](https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-streaming-zipformer-small-bilingual-zh-en-2023-02-16.tar.bz2)
for Chinese voice chat.

### Card-accelerated ASR

Use this option when the chat model leaves enough memory for Qwen3-ASR.
Download the non-streaming Chinese and English speech model before building.

```bash
asr_variant=Qwen3-ASR-0.6B-w4a16-8-offline
hf download RKNNAI/RK182X-ASR-Qwen3-ASR-0.6B --revision v1.1.0 \
  --include "$asr_variant/**" --local-dir "$work/models"
(cd "$work/models/$asr_variant" && sha256sum -c SHA256SUMS) || exit 1
```

Build the official aarch64 ASR demo on the Pi with Git, CMake, GCC/G++ and Make
installed. Voice input also requires FFmpeg. The SDK's `rk3588` build target
selects the Linux aarch64 coprocessor demos. Set `DISABLE_RGA=ON` for Raspberry Pi.

```bash
git clone --depth 1 --branch V1.2.0 https://github.com/airockchip/rknn3-model-zoo.git \
  "$work/rknn3-model-zoo"
cd "$work/rknn3-model-zoo"
DISABLE_RGA=ON bash build-linux.sh -t rk3588 -a aarch64 -d Qwen3_ASR
```

The ASR demo loads its models for each completed recording. Use these values
to select it. [Qwen3-ASR demo](https://github.com/airockchip/rknn3-model-zoo/tree/V1.2.0/examples/Qwen3_ASR)

```dotenv
ASR_SERVER=eai182x
EAI182X_ASR_BINARY=/home/pi/eai182x/rknn3-model-zoo/install/rk3588_linux_aarch64/rknn_Qwen3_ASR_demo/rknn_qwen3_asr_demo
EAI182X_ASR_MODEL_DIR=/home/pi/eai182x/models/Qwen3-ASR-0.6B-w4a16-8-offline
```

## Configure Whisplay

Set the provider names and use absolute paths in `.env`. The paths below
assume the Linux user is `pi` and the preceding commands were run as that user.
Each provider can also be enabled independently.

```dotenv
LLM_SERVER=eai182x
VISION_SERVER=eai182x
ASR_SERVER=zipformer
TTS_SERVER=piper
ENABLE_CAMERA=true
EAI182X_API_BASE_URL=http://127.0.0.1:8080/v1
EAI182X_LLM_MODEL=Qwen3.5-2B
EAI182X_CONTEXT_SIZE=4096
EAI182X_ENABLE_TOOLS=false
ZIPFORMER_MODEL_DIR=/home/pi/models/sherpa-onnx-streaming-zipformer-small-bilingual-zh-en-2023-02-16
ZIPFORMER_PYTHON_PATH=/home/pi/.venvs/whisplay-zipformer/bin/python
PIPER_BINARY_PATH=/home/pi/piper/piper
PIPER_MODEL_PATH=/home/pi/piper/zh_CN-huayan-medium.onnx
WEB_SEARCH_ENABLED=false
IMAGE_GENERATION_SERVER=
```

Install the Piper ARM64 binary and put the Huayan ONNX voice and its matching
`.onnx.json` in the same directory. Piper runs on the Pi CPU. After building
and restarting Whisplay, try a short spoken question. Then take a photo and ask
about something visible in it. Use `whisplay configure` → **Local Providers** →
**EAI182X-M2** to find **Chat and Vision**, **ASR**, **TTS**, and
**Qwen3-TTS (Experimental)**. Select the providers under **Core**. [Piper ARM64 releases](https://github.com/rhasspy/piper/releases/tag/2023.11.14-2) ·
[Huayan voice files](https://huggingface.co/rhasspy/piper-voices/tree/v1.0.0/zh/zh_CN/huayan/medium)

## Card-accelerated speech synthesis with VITS

`TTS_SERVER=eai182x` uses English VITS LJSpeech by default. Follow the
[Wiki installation steps](https://github.com/PiSugar/whisplay-ai-chatbot/wiki/EAI182X-M2#run-english-tts-with-vits-ljspeech)
to convert the two model stages and build the native demo. Set the paths in
`.env` and restart Whisplay.

```dotenv
TTS_SERVER=eai182x
EAI182X_VITS_BINARY=/home/pi/eai182x/rknn3-model-zoo/install/rk3588_linux_aarch64/rknn_vits_demo/rknn_vits_demo
EAI182X_VITS_MODEL_DIR=/home/pi/eai182x/models/vits
```

If you previously configured Qwen3-TTS, set `EAI182X_TTS_ENGINE=vits` to
switch to VITS. Use Piper with the Huayan voice for offline Mandarin TTS.

### Keep ASR and VITS resident

Build the worker-enabled demos on the Pi using the Rockchip Model Zoo V1.2.0
and the patch in this Whisplay checkout. The stock binaries use one process
per clip. The patched binaries also support that mode.

```bash
whisplay_dir="$PWD" # Run from the Whisplay checkout
worker_dir="$HOME/eai182x/rknn3-speech-workers"
git clone --depth 1 --branch V1.2.0 https://github.com/airockchip/rknn3-model-zoo.git "$worker_dir"
cd "$worker_dir" || exit 1
git apply "$whisplay_dir/scripts/eai182x-speech-workers.patch"
DISABLE_RGA=ON bash build-linux.sh -t rk3588 -a aarch64 -d Qwen3_ASR
DISABLE_RGA=ON CXXFLAGS="-include cstring" bash build-linux.sh -t rk3588 -a aarch64 -d vits
```

Point both providers at the patched executables and enable resident mode.
Keep the same model directory settings from the previous sections.

```dotenv
ASR_SERVER=eai182x
TTS_SERVER=eai182x
EAI182X_TTS_ENGINE=vits
EAI182X_ASR_BINARY=/home/pi/eai182x/rknn3-speech-workers/install/rk3588_linux_aarch64/rknn_Qwen3_ASR_demo/rknn_qwen3_asr_demo
EAI182X_VITS_BINARY=/home/pi/eai182x/rknn3-speech-workers/install/rk3588_linux_aarch64/rknn_vits_demo/rknn_vits_demo
EAI182X_ASR_RESIDENT=true
EAI182X_TTS_RESIDENT=true
```

Restart Whisplay and check for both `Resident model ready` messages. The
models occupy card memory while Whisplay is running. Check `sudo rknn-smi info`
after startup and after the first speech requests, especially if a chat or
vision model also runs on the card. Set either resident flag to `false` to
load that provider on demand. The resident TTS mode uses English VITS.

### Experimental Qwen3-TTS

With the public Qwen3-TTS weights from RKNNAI `v1.1.0`, the Model Zoo V1.2.0
demo on Pi 5 and RK1828 can initialize its models but fail on the first
talker inference and wait without producing a WAV. Use Piper on that setup.
If you have a working Qwen3-TTS build and model combination, verify the native
demo first and then set `TTS_SERVER=eai182x` and `EAI182X_TTS_ENGINE=qwen3`.

```bash
cd "$work/rknn3-model-zoo"
DISABLE_RGA=ON bash build-linux.sh -t rk3588 -a aarch64 -d Qwen3_TTS

tts_variant=Qwen3-TTS-12Hz-1.7B-Base-w4a16-8
hf download RKNNAI/RK182X-TTS-Qwen3-TTS-12Hz-1.7B-Base --revision v1.1.0 \
  --include "$tts_variant/**" --local-dir "$work/models"
(cd "$work/models/$tts_variant" && sha256sum -c SHA256SUMS) || exit 1

# The V1.2.0 demo expects flat, unprefixed model filenames.
mkdir -p "$work/models/tts-demo"
for file in "$work/models/$tts_variant"/*/Qwen3-TTS-12Hz-1.7B-Base-*; do
  name=${file##*/}
  case "$name" in
    *.rknn|*.weight|*.bin|*tokenizer.json)
      ln -sfn "$file" "$work/models/tts-demo/${name#Qwen3-TTS-12Hz-1.7B-Base-}"
      ;;
  esac
done

cd install/rk3588_linux_aarch64/rknn_Qwen3_TTS_demo
out=$(mktemp -d)
timeout 120 ./rknn_qwen3_tts_demo "$work/models/tts-demo" girl_base "$out" '你好。'
test -s "$out/output.wav"
```

```dotenv
TTS_SERVER=eai182x
EAI182X_TTS_ENGINE=qwen3
EAI182X_TTS_BINARY=/home/pi/eai182x/rknn3-model-zoo/install/rk3588_linux_aarch64/rknn_Qwen3_TTS_demo/rknn_qwen3_tts_demo
EAI182X_TTS_MODEL_DIR=/home/pi/eai182x/models/tts-demo
EAI182X_TTS_SPEAKER=girl_base
```

The demo loads its models for each call and writes WAV audio for Whisplay's
playback queue. [Qwen3-TTS demo](https://github.com/airockchip/rknn3-model-zoo/tree/V1.2.0/examples/Qwen3_TTS)
