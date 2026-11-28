#!/usr/bin/env bash
# Split a model file into pieces under Cloudflare's 25 MiB per-file limit
# and write manifest.json for the app to reassemble them.
# Usage: scripts/split-model.sh path/to/htdemucs_6s_fp16.onnx
set -euo pipefail

src="$1"
name="$(basename "$src" .onnx)"
out="public/models/$name"
mkdir -p "$out"
rm -f "$out"/part-* "$out/manifest.json"

split -b 20m -d -a 2 "$src" "$out/part-"

size=$(stat -c %s "$src")
sha=$(sha256sum "$src" | cut -d' ' -f1)
parts=$(cd "$out" && ls part-* | sort | sed 's/.*/"&"/' | paste -sd, -)
printf '{\n  "file": "%s.onnx",\n  "size": %s,\n  "sha256": "%s",\n  "parts": [%s]\n}\n' \
  "$name" "$size" "$sha" "$parts" > "$out/manifest.json"

echo "Wrote $(ls "$out"/part-* | wc -l) parts to $out"
cat "$out/manifest.json"
