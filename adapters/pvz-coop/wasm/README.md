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
  `pvzNetConfigure` / `pvzNetGetPlayerName` / `pvzNetDebugState` / `pvzDebugGameState` / `pvzDebugProfileName` /
  `pvzDebugCursor` / `pvzDebugMusicState` / `pvzDebugCoinCount` / `pvzDebugCoin` 与 `ccall`；链接 `-lwebsocket.js`；MO3 音乐通过 `OpenMPT_LIBRARY` /
  `OPENMPT_LIBRARY` 静态库链接（见下文）。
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
- `src/LawnApp.cpp`：远端光标改画标准鼠标指针轮廓（15×22，暗色描边+彩色填充+阴影+规范标签）。
- `src/Multiplayer/SocketEmscripten.cpp`：WebSocket 启动握手失败时主/客端自动重试。
- `src/LawnApp.cpp` 等：`pvzDebugCoin*` 暴露当前 coin/sun 实体位置供验收脚本点击自然阳光；`pvzNetGetPlayerName()` 把大厅游客名写入/改名为当前 `PlayerInfo`（无档案则自动创建，最多 12 个
  字符），跳过 NEW USER 弹窗，LAN 玩家名与光标标签自动一致；`ApplyWebPlayerName()` 在 `LawnApp::Init()` 中调用。
- `wasm/shell.html`：`#token` → `/pvz-coop?token=` WS 地址；`pvzNetConfigure(url, role, name)`；
  `callMain(['-lan-host'|'-lan-join'])`；默认从同源 `assets/manifest.json` 拉取 GOTY 资源（`?assets=upload` 使用旧上传
  界面）；中文标题；右上角「返回大厅」按钮（先 `syncSaves()` 再回 `/?room=<房间名>`）。

## 2. 构建

需要 Emscripten（验证版本 7.0.5；本机在 `E:/emsdk`）。Git Bash 下先构建 libopenmpt 静态库（MO3 音乐）：

```bash
git clone --depth 1 --branch libopenmpt-0.8.10 https://github.com/OpenMPT/openmpt.git /e/libopenmpt-src
cd /e/libopenmpt-src
emmake make CONFIG=emscripten STATIC_LIB=1 SHARED_LIB=0 EXAMPLES=0 OPENMPT123=0 TEST=0 \
  NO_ZLIB=1 NO_MPG123=1 NO_OGG=1 NO_VORBIS=1 NO_VORBISFILE=1 NO_PORTAUDIO=1 NO_PORTAUDIOCPP=1 \
  NO_PULSEAUDIO=1 NO_SDL2=1 NO_FLAC=1 NO_SNDFILE=1 -j8
# 产物为 bin/libopenmpt.a（本机为 17 MB），无需安装；头文件位于 libopenmpt/libopenmpt.h
```

然后构建 PvZ WASM（注意同时给两个库变量名，SDL-Mixer-X 用 `OpenMPT_LIBRARY`，本层用 `OPENMPT_LIBRARY`）：

```bash
export EMSDK='E:/emsdk'
export EMSDK_NODE="$EMSDK/node/24.19.0_64bit/node.exe"
export EMSDK_PYTHON="$EMSDK/python/3.13.3_64bit/python.exe"
export PATH="/e/emsdk/python/3.13.3_64bit:/e/emsdk/node/24.19.0_64bit:/e/emsdk:/e/emsdk/upstream/emscripten:$PATH"
cd pvz1-wasm-src
emcmake cmake -S . -B build-wasm-music -G Ninja -DCMAKE_BUILD_TYPE=Release \
  -DOpenMPT_INCLUDE_DIR=E:/libopenmpt-src \
  -DOpenMPT_LIBRARY=E:/libopenmpt-src/bin/libopenmpt.a \
  -DOPENMPT_LIBRARY=E:/libopenmpt-src/bin/libopenmpt.a
cmake --build build-wasm-music -j 8
```

产出 `build-wasm-music/pvz95-coop.html/.js/.wasm`（Release；本机约 7.0 MB wasm）。不带 OpenMPT 的构建（约 5.2 MB
wasm、无背景音乐）可用 `build-wasm` 目录。`build-debug`（`-DCMAKE_BUILD_TYPE=RelWithDebInfo`）用于带符号栈调试。
源码目录请使用纯 ASCII 路径，避免 Windows 下 CMake/Ninja 重生成时中文路径编码问题。打包时把 `--build` 指向所选
构建目录（`scripts/provision-pvz-coop.mjs --build <dir>`）。

## 3. 测试

- 组件级：`local/pvz-research/pvz1-two-client-test.mjs`（在仓库根运行；自带静态服务器 + WS relay + 双浏览器自动加载）。
- 大厅级：`node scripts/verify-pvz-coop-room.mjs`（或 `--origin http://39.108.93.52:10011/`）。
- 源码调试时可用 `PVZ_BUILD_ROOT=E:/pvz1-wasm-src/build-debug` 指向带符号的构建。
- 验收脚本会检查：游戏内档案名等于大厅游客名、房主种下 Peashooter 后两端 `plants=1/sun=50`、房主收集自然阳光后共享
  阳光 ≥100、队友种下 Peashooter 后两端 `plants=2` 且阳光一致、背景音乐 `tune=1/disabled=0`、双向光标 `visible=1`、
  返回大厅后 URL 为 `/?room=<房间名>`。

## 4. 资源

GOTY 数据不在此仓库：需要 `main.pak` 与 `properties/{default.xml,Layout.xml,partner.xml,partner_logo.jpg}`。
本机放在 `local/pvz-research/pvz1-assets/goty/Plants Vs Zombies/`，打包时由
`scripts/provision-pvz-coop.mjs --build <build-wasm> --assets <GOTY目录>` 复制进私有包。
