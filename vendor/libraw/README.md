# LibRaw (WebAssembly)

RAW ファイルの読み込みに使っている、LibRaw の WebAssembly 版です。RAW を開いたときだけ読み込まれます。

- 配布元: npm パッケージ [`libraw-wasm`](https://www.npmjs.com/package/libraw-wasm) 1.6.0（<https://github.com/ybouane/LibRaw-Wasm>、ラッパー部分は ISC ライセンス）
- 中身: [LibRaw](https://www.libraw.org/)（LGPL 2.1 と CDDL 1.0 のデュアルライセンス。`COPYRIGHT`・`LICENSE.LGPL`・`LICENSE.CDDL` を参照）と Little CMS（MIT）
- 使用ファイル: `index.js`, `worker.js`, `libraw.js`, `libraw.wasm`（パッケージの `dist/` から無改変でコピー）

これらのファイルとライセンス全文（`LICENSE.LGPL`, `LICENSE.CDDL`）はリポジトリには含めていません。
`npm run vendor`（`scripts/fetch-vendor.sh`）で取得し、`scripts/vendor.sha256` のハッシュと照合します。

LibRaw は独立したファイル（`libraw.wasm`）として読み込んでいるので、同じインターフェースを持つ別のビルドに差し替えられます。
更新するときは `scripts/fetch-vendor.sh` のバージョンを変えて実行し、新しいハッシュを `scripts/vendor.sha256` に書き込みます。

マルチスレッド（SharedArrayBuffer）を使うため、ページが cross-origin isolated である必要があります。
GitHub Pages ではレスポンスヘッダーを設定できないので、ルートの `coi-serviceworker.js`（MIT, <https://github.com/gzuidhof/coi-serviceworker>）が必要なヘッダーを付けています。
