#!/bin/sh
# Screenshot every page in out/pages.json with headless Chrome into ../<name>.jpg.
# REEL_CHROME overrides the Chrome binary (default: Google Chrome on macOS).
set -eu
cd "$(dirname "$0")"
CHROME="${REEL_CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
for row in $(bun -e 'for (const p of require("./out/pages.json")) console.log(`${p.name},${p.w},${p.h}`)'); do
  name=${row%%,*}; rest=${row#*,}; w=${rest%%,*}; h=${rest#*,}
  scale=1; [ "$w" -eq 1000 ] && scale=2
  "$CHROME" --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=$scale \
    --window-size="$w,$h" --allow-file-access-from-files --virtual-time-budget=2000 \
    --screenshot="out/$name.png" "file://$PWD/out/$name.html" >/dev/null 2>&1
  sips -s format jpeg -s formatOptions 84 "out/$name.png" --out "../$name.jpg" >/dev/null
  echo "../$name.jpg"
done
