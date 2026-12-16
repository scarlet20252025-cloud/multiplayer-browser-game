# 羽毛球专用播放器

基于 Ruffle v0.8.0，提交 cd4cb8f45f144d5a9209f496ee09b60ad136b5b3。只给 badminton-two 使用。原版 SWF 和僵尸危机播放器保持不变。

采样显示 AVM2 跳帧会反复遍历舞台。补丁把嵌套跳帧时的构造和脚本访问限制在发生变化的影片剪辑内，常规帧保留全局遍历。其他影片可能依赖原来的全局事件顺序，因此不能全站替换。保留 Ruffle 的 MIT 与 Apache 许可文件。

在独立源码目录执行以下命令，使用 Rust 1.100.1、wasm-bindgen-cli 0.2.127、Node 24。Windows GNU 工具链建议使用纯英文构建目录。生成的包要求浏览器支持 SIMD 和引用类型。

```sh
git apply /path/to/adapters/external-swf/badminton-ruffle.patch
rustup target add wasm32-unknown-unknown
export CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS='--cfg=web_sys_unstable_apis --cfg=getrandom_backend="wasm_js" -Aunknown_lints -C target-feature=+bulk-memory,+simd128,+nontrapping-fptoint,+sign-ext,+reference-types'
cargo build --locked -p ruffle_web --target wasm32-unknown-unknown --release
cd web
npm ci --ignore-scripts
mkdir -p dist
cp ../target/wasm32-unknown-unknown/release/ruffle_web.wasm dist/
WASM_SOURCE=existing npm run build -w ruffle-core
npm run build -w ruffle-selfhosted
```

在大厅仓库执行 `node scripts/stage-external-swf.mjs local/ruffle-src/web/packages/selfhosted/dist --release`，替换成实际播放器目录。检查 inventory.json 内的 wasm 校验值，不能只看 0.8.0 版本号。初版 WASM 为 b12c8bb28e341546e41d1810b356c045ceb7cdd44405efa571aa6ed548a9e09c。

用 `node scripts/verify-retro-lockstep-room.mjs --game badminton-two --private-root 构建目录` 检查重连，再加 --settlement 检查双方重开。实测 Edge 与 Firefox 的开局 60 帧一致，前 40 帧与未改版 0.8.0 的基准一致。Firefox 无头环境的帧耗时高于 60Hz 预算。P2 的胜利文字比 P1 宽，分别校验两套数字位置。

## 2026-12-15 长回合性能修订

补丁现在还对 AVM2 的 gotoAndStop 做在场判断。仅在这个游戏的专用播放器中跳过已离开舞台的对象。每次调用都会重新检查挂载状态。离场时有脚本、音效、预设帧或重新挂载依赖的游戏可能改变行为，严禁将此构建替换为大厅默认播放器。原版 SWF 不变。

用 node scripts/compare-badminton-runtime.mjs 旧构建目录 新构建目录 做固定输入对照。两目录下均需有 badminton-two/runtime，脚本共用新版适配器和原作文件，只交换播放器。检查初始状态、1200 个连续帧和判胜结果，随后用真实联机验证长回合、掉线和再战。发布文件及哈希见[双入口记录](../../builds/verification/badminton-speed-release.json)。先放有独立文件名的 WASM，再原子替换 ruffle.js，保留旧 WASM 供已打开页面加载。
