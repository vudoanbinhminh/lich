#!/bin/sh
# Build lại tailwind.css sau khi sửa index.html:  sh tools/build.sh
npx --yes tailwindcss@3.4.17 -c tools/tailwind.config.js -i tools/input.css -o tailwind.css --minify
