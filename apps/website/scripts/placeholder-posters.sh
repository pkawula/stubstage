#!/bin/sh
# Placeholder clip posters (gh-37a): velvet card with the clip's `shows` text. gh-37b replaces them with real frames.
# Needs ImageMagick. Run from apps/website: sh scripts/placeholder-posters.sh
set -e
node -e "for (const c of require('./src/data/clips.json')) console.log(c.slug + '\t' + c.shows)" | while IFS="$(printf '\t')" read -r slug shows; do
  magick -size 1280x720 xc:'#35102C' \
    -font Helvetica-Bold -pointsize 64 -fill '#FFF1EC' -gravity center \
    -size 960x -background none caption:"$shows" -gravity center -composite \
    -define webp:method=6 -quality 80 "public/clips/$slug.webp"
done
