#!/usr/bin/env bash
# Make the screen-size and phone-size copies of the built-in banner photos.
# Run from the repo root after adding a photo to assets/images/globalImages.
# Needs ffmpeg. Copies that already exist are left alone.
set -euo pipefail

from=assets/images/globalImages
to=assets/images/globalImageBanners
mkdir -p "$to"

for photo in "$from"/*; do
  name=$(basename "${photo%.*}")
  [[ -f "$to/$name.webp" && -f "$to/$name.small.webp" ]] && continue
  ffmpeg -nostdin -v error -y -i "$photo" \
    -filter_complex "split[a][b];[a]scale='min(1920,iw)':-2[large];[b]scale='min(1000,iw)':-2[small]" \
    -map "[large]" -c:v libwebp -quality 76 -frames:v 1 "$to/$name.webp" \
    -map "[small]" -c:v libwebp -quality 74 -frames:v 1 "$to/$name.small.webp"
  echo "Made copies of $name"
done
