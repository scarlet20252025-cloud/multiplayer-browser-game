# PvZ1 WASM 构建（源码补丁）

基线：`https://github.com/LangQi99/pvz95-coop`，提交 `a9c92b5b33b05433fc1ce24893cf4998c57c3490`。
该仓库基于 `wszqkzqk/PvZ-Portable`，提供完整的房主权威联机层；当前适配器在其上做 WASM 适配。

## 1. 取源码并应用补丁

```bash
git clone https://github.com/LangQi99/pvz95-coop.git pvz1-wasm-src
cd pvz1-wasm-src
git checkout a9c92b5b33b05433fc1ce24893cf4998c57c3490
git apply /path/to/adapters/pvz-coop/wasm/pvz1-wasm.patch
```

补丁内容：
- `CMakeLists.txt`：Emscripten 下移除 `Socket.cpp` / `LanDiscovery.cpp`，加入 `SocketEmscripten.cpp`；导出
  `pvzNetConfigure` / `pvzNetDebugState` / `pvzDebugGameState`、`ccall`；链接 `-lwebsocket.js`；初始构建关闭 OpenMPT。
- `src/Multiplayer/SocketEmscripten.cpp`（新文件）：以单条 WebSocket 实现 `TcpSocket`/`TcpListener`（主机/客机共用），
  relay 文本控制帧 `peer-joined` / `peer-left` / `session-closed`。
- `src/Multiplayer/LanCoordinator.cpp`：`__EMSCRIPTEN__` 下跳过 UDP discovery；`StartJoining` 改走 `StartDirectJoining`。
- `src/GameRules/Ruleset.cpp`：默认规则 `ORIGINAL`。
- `src/Lawn/Widget/GameSelector.cpp`：Emscripten 下跳过首次开场 `GAMEMODE_INTRO`（该模式在 WASM 里会异常触发退出）。
- `src/SexyAppFramework/SexyAppBase.cpp`：Emscripten 下 `EnforceCursor()` 直接返回（避开 SDL2 WASM 的
  `Emscripten_ShowCursor` 内存越界）。
- `src/Multiplayer/RollingLog.cpp`：Emscripten 下不写滚动日志文件（避免每帧 ofstream 触发 WASM 堆异常）。
- `src/LawnApp.cpp`、`HostSession.cpp`、`ClientSession.cpp`、`Input.cpp`：`[pvznet]` printf 调试日志与
  `pvzDebugGameState()` 测试用状态导出。
- `wasm/shell.html`：`#token` → `/pvz-coop?token=` WS 地址；`pvzNetConfigure()`；`callMain(['-lan-host'|'-lan-join'])`；
  默认从同源 `assets/manifest.json` 拉取 GOTY 资源（`?assets=upload` 使用旧上传界面）；中文标题。

## 2. 构建

需要 Emscripten（验证版本 7.0.5；本机在 `E:/emsdk`）。Git Bash 下：

```bash
export EMSDK='E:/emsdk'
export EMSDK_NODE="$EMSDK/node/24.19.0_64bit/node.exe"
export EMSDK_PYTHON="$EMSDK/python/3.13.3_64bit/python.exe"
export PATH="/e/emsdk/python/3.13.3_64bit:/e/emsdk/node/24.19.0_64bit:/e/emsdk:/e/emsdk/upstream/emscripten:$PATH"
cd pvz1-wasm-src
emcmake cmake -S . -B build-wasm -G Ninja -DCMAKE_BUILD_TYPE=Release
cmake --build build-wasm -j 8
```

产出 `build-wasm/pvz95-coop.html/.js/.wasm`（Release）与可选的 `build-debug`（`-DCMAKE_BUILD_TYPE=RelWithDebInfo`，
用于带符号栈调试）。源码目录请使用纯 ASCII 路径，避免 Windows 下 CMake/Ninja 重生成时中文路径编码问题。

> 若开启 OpenMPT（音乐）：在 Emscripten 下先构建 libopenmpt 并把 `OPENMPT_LIBRARY` 指向其 `.a`，再将 CMake 中
> `USE_OPENMPT` 改回 ON、恢复链接项。本机当前构建未包含它。

## 3. 测试

- 组件级：`local/pvz-research/pvz1-two-client-test.mjs`（在仓库根运行；自带静态服务器 + WS relay + 双浏览器自动加载）。
- 大厅级：`node scripts/verify-pvz-coop-room.mjs`（或 `--origin http://39.108.93.52:10011/`）。
- 源码调试时可用 `PVZ_BUILD_ROOT=E:/pvz1-wasm-src/build-debug` 指向带符号的构建；`PVZ_NO_STEP_CLICKS=1` 可不点中心。

## 4. 资源

GOTY 数据不在此仓库：需要 `main.pak` 与 `properties/{default.xml,Layout.xml,partner.xml,partner_logo.jpg}`。
本机放在 `local/pvz-research/pvz1-assets/goty/Plants Vs Zombies/`，打包时由
`scripts/provision-pvz-coop.mjs --build <build-wasm> --assets <GOTY目录>` 复制进私有包。
