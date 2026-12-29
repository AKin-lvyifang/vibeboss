#!/bin/sh
# 用法：prep.sh 原片.mp4 输出目录
# 一次跑完拆解的机器部分：规格、逐帧总览（每 0.25 秒一帧，6x5 一张）、
# 切镜点、音频节拍/起音/能量、整体响度。结果都在 输出目录/分析记录/ 和 逐帧总览/。
set -e
IN="$1"; OUT="$2"
[ -f "$IN" ] && [ -n "$OUT" ] || { echo "用法：prep.sh 原片.mp4 输出目录"; exit 1; }
HERE="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$OUT/逐帧总览" "$OUT/分析记录"
A="$OUT/分析记录"

# 1. 规格
ffprobe -v error -show_entries format=duration:stream=codec_type,width,height,r_frame_rate,sample_rate,channels \
  -of json "$IN" > "$A/specs.json"
DUR=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$IN")
HAS_AUDIO=$(ffprobe -v error -select_streams a -show_entries stream=index -of csv=p=0 "$IN" | head -1)

# 2. 逐帧总览：每张 30 格 = 7.5 秒
FONT=""
for F in /System/Library/Fonts/Helvetica.ttc /usr/share/fonts/truetype/dejavu/DejaVuSans.ttf; do
  if [ -f "$F" ]; then FONT=":fontfile=$F"; break; fi
done
N=$(python3 -c "import math;print(math.ceil($DUR/7.5))")
i=0
while [ $i -lt $N ]; do
  ffmpeg -v error -y -ss $(python3 -c "print($i*7.5)") -t 7.5 -i "$IN" \
    -vf "fps=4,scale=480:-2,drawtext=text='%{pts\:hms}':x=6:y=6:fontsize=26:fontcolor=white:box=1:boxcolor=black@0.7:boxborderw=4$FONT,tile=6x5" \
    -frames:v 1 "$OUT/逐帧总览/sheet_$i.jpg"
  i=$((i+1))
done

# 3. 切镜点（画面突变 > 0.3）
ffmpeg -hide_banner -i "$IN" -vf "select='gt(scene,0.3)',showinfo" -f null - 2>&1 \
  | sed -n 's/.*pts_time:\([0-9.]*\).*/\1/p' > "$A/scene_cuts.txt" || true

# 4. 音频
if [ -n "$HAS_AUDIO" ]; then
  ffmpeg -v error -y -i "$IN" -ac 1 -ar 22050 -sample_fmt s16 "$A/audio.wav"
  python3 -W ignore "$HERE/analyze_audio.py" "$A/audio.wav" "$A/audio-analysis.json" > /dev/null
  ffmpeg -nostats -i "$IN" -af ebur128 -f null - 2>&1 | sed -n '/Summary/,$p' > "$A/loudness.txt"
  rm -f "$A/audio.wav"
else
  echo "无音轨" > "$A/loudness.txt"
fi

echo "时长 ${DUR}s｜总览 $N 张｜切镜 $(wc -l < "$A/scene_cuts.txt" | tr -d ' ') 处｜音轨 $([ -n "$HAS_AUDIO" ] && echo 有 || echo 无)"
echo "输出：$OUT"
