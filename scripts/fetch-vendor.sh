#!/usr/bin/env bash
# RAW 現像用の LibRaw（WebAssembly 版）を vendor/libraw/ に取得する。
#   - npm パッケージ libraw-wasm の dist/ から index.js, worker.js, libraw.js, libraw.wasm
#   - LibRaw のライセンス文（LGPL 2.1 / CDDL 1.0）
# 取得したファイルは scripts/vendor.sha256 のハッシュと照合する。
# あわせて、ホーム画面用のアイコン（PNG）を scripts/make-icons.mjs で生成する。
set -euo pipefail

LIBRAW_WASM_VERSION="1.6.0"
LIBRAW_COMMIT="ad8501069b7bc44081ec09ffc38ca6ed87b33334"

cd "$(dirname "$0")/.."
DEST="vendor/libraw"
mkdir -p "$DEST"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

echo "libraw-wasm@${LIBRAW_WASM_VERSION} を取得しています…"
(cd "$tmp" && npm pack "libraw-wasm@${LIBRAW_WASM_VERSION}" --silent > /dev/null && tar xzf "libraw-wasm-${LIBRAW_WASM_VERSION}.tgz")
for f in index.js worker.js libraw.js libraw.wasm; do
  cp "$tmp/package/dist/$f" "$DEST/$f"
done

echo "LibRaw のライセンス文を取得しています…"
for f in LICENSE.LGPL LICENSE.CDDL; do
  curl -fsSL "https://raw.githubusercontent.com/LibRaw/LibRaw/${LIBRAW_COMMIT}/$f" -o "$DEST/$f"
done

echo "ハッシュを確認しています…"
if command -v sha256sum > /dev/null; then
  (cd "$DEST" && sha256sum -c ../../scripts/vendor.sha256)
else
  (cd "$DEST" && shasum -a 256 -c ../../scripts/vendor.sha256)
fi
echo "完了: $DEST"

echo "アプリアイコンを生成しています…"
node scripts/make-icons.mjs
