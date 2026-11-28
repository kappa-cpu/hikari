# Third-party notices

Hikari のコード自体は MIT ライセンスです（[LICENSE](LICENSE)）。公開するサイトには次のコンポーネントが含まれます。
LibRaw（WebAssembly 版）とそのライセンス文はリポジトリには含めず、ビルド時に `scripts/fetch-vendor.sh` が取得します。

## LibRaw

- 場所: `vendor/libraw/libraw.wasm`（および読み込み用の `libraw.js`）
- Copyright (C) 2008-2026 LibRaw LLC — <https://www.libraw.org/>
- ライセンス: GNU Lesser General Public License 2.1 または Common Development and Distribution License 1.0 のいずれかを選択（[`vendor/libraw/COPYRIGHT`](vendor/libraw/COPYRIGHT)。ライセンス全文 `LICENSE.LGPL`・`LICENSE.CDDL` は <https://github.com/LibRaw/LibRaw> から取得して `vendor/libraw/` に置かれます）
- LibRaw は dcraw（Dave Coffin）、DCB / FBDD（Jacek Gozdz、BSD 系）、X3F ライブラリ（Roland Karlsson、BSD 系）、Adobe DNG SDK の一部（MIT）を含みます。
- LibRaw は独立したファイルとして動的に読み込んでおり、利用者は同じインターフェースを持つ別のビルドに差し替えられます。ソースコードは <https://github.com/LibRaw/LibRaw> から入手できます。

## libraw-wasm

- 場所: `vendor/libraw/index.js`, `worker.js`, `libraw.js`, `libraw.wasm`
- npm パッケージ `libraw-wasm` 1.6.0（ybouane と貢献者） — <https://github.com/ybouane/LibRaw-Wasm>
- ライセンス: ISC（パッケージの宣言による）。LibRaw と Little CMS（MIT, <https://www.littlecms.com/>）を Emscripten でビルドしたもの。

## coi-serviceworker

- 場所: `coi-serviceworker.js`
- Copyright (c) 2021 Guido Zuidhof — <https://github.com/gzuidhof/coi-serviceworker>
- ライセンス: MIT（[`vendor/coi-serviceworker.LICENSE`](vendor/coi-serviceworker.LICENSE)）
