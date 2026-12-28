#!/bin/sh
# Packs the engine the Mac app carries: a standalone Python with gyoza and its packages, in one archive.
# `sh app/engine.sh` downloads both. `sh app/engine.sh <folder>` packs a Python folder that already has them.
set -eu
cd "$(dirname "$0")/.."
out=app/src-tauri/engine
[ -f app/web/dist/index.html ] || { echo "Build the screens first: npm run build in app/web" >&2; exit 1; }
work=$(mktemp -d "${TMPDIR:-/tmp}/gyoza-engine.XXXXXX")
trap 'rm -rf "$work"' EXIT
if [ $# -gt 0 ]; then
  cp -R "$1" "$work/engine"
else
  uv python install 3.13 --no-bin --install-dir "$work/pythons"
  # uv also leaves a short version link beside the real folder.
  mv "$(find "$work/pythons" -maxdepth 1 -type d -name 'cpython-3.13.*')" "$work/engine"
  uv export --frozen --no-dev --no-emit-project --no-hashes -o "$work/requirements.txt"
  set -- --python "$work/engine/bin/python3.13" --break-system-packages --compile-bytecode
  uv pip install "$@" -r "$work/requirements.txt"
  uv pip install "$@" --no-deps .
fi

# The screens a paired phone or computer opens.
for package in "$work"/engine/lib/python3.*/site-packages/gyoza; do
  rm -rf "$package/screens"
  cp -R app/web/dist "$package/screens"
done

# pip's own launchers point at the folder they were built in, so these find Python beside themselves.
# Only the link used to start one is followed, which keeps the path through `current` across app updates.
for name in gyoza:gyoza.cli kf:knowledge_factory.cli; do
  rm -f "$work/engine/bin/${name%:*}"
  cat > "$work/engine/bin/${name%:*}" <<EOF
#!/bin/sh
self=\$0
[ -L "\$self" ] && self=\$(readlink "\$self")
exec "\$(dirname "\$self")/python3" -I -m ${name#*:} "\$@"
EOF
  chmod +x "$work/engine/bin/${name%:*}"
done
touch "$work/engine/app-engine" # tells `gyoza update` that the app updates this engine

mkdir -p "$out"
tar -czf "$out/engine.tar.gz" -C "$work/engine" .
# The app unpacks again when this changes; the count drives its progress bar.
echo "$(shasum -a 256 "$out/engine.tar.gz" | cut -c1-16) $(tar -tzf "$out/engine.tar.gz" | wc -l | tr -d ' ')" > "$out/version"
du -h "$out/engine.tar.gz"
