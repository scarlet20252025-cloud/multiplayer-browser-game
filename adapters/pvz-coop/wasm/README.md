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
  `pvzNetConfigure`（4 参数：url/role/name/nonce）/ `pvzNetGetPlayerName` / `pvzNetGetClientNonce` / `pvzNetDebugState` /
  `pvzNetUiState` / `pvzNetStatusText` / `pvzDebugGameState` / `pvzDebugProfileName` / `pvzDebugCursor` / `pvzDebugMusicState` /
  `pvzDebugCoinCount` / `pvzDebugCoin` / `pvzDebugLanMenuVisible` / `pvzDebugTextWidth` 与 `ccall`；链接 `-lwebsocket.js`；
  `-sUSE_FREETYPE=1`（中文回退字体）；MO3 音乐通过 `OpenMPT_LIBRARY` / `OPENMPT_LIBRARY` 静态库链接（见下文）。
- `src/Multiplayer/SocketEmscripten.cpp`（新文件）：以单条 WebSocket 实现 `TcpSocket`/`TcpListener`（主机/客机共用），
  relay 文本控制帧 `peer-joined` / `peer-left` / `session-closed`；客机收到 `peer-left` 会标记断线触发自动重连；
  peer 序号在桥生命周期内单调递增（重连旧 peer 不会误匹配）；WebSocket 启动/重连失败自动重试；主机监听不再设重试上限。
- `src/Multiplayer/LanCoordinator.cpp`：`__EMSCRIPTEN__` 下跳过 UDP discovery；`StartJoining` 改走 `StartDirectJoining`；
  客机断线（CLOSED/FAILED）不终止对局：保留同一 `clientNonce` 每秒重连（`IsClientReconnecting()` 供页面查询）；
  重连时在 Hello capability bit 0 带上"本地仍有冻结对局"标志；Emscripten 下不使用 10 秒直连超时。
- `src/Multiplayer/HostSession.cpp`：断开的 peer 从连接表移除时不再删除 Lobby 席位（同 nonce 重连会由
  `HostLobby::HandleHello` 匹配回原 playerId）；重复玩家检查忽略已关闭的旧连接。
- `src/Multiplayer/SessionBarrier.cpp/.h`：新增 `AddPlayer`，重连/重启关卡时把席位补回屏障。
- `src/Multiplayer/Lobby.cpp/.h`：`LobbyPlayer` 记录 `mCapabilities`（来自 Hello）。
- `src/LawnApp.cpp/.h`：
  - `ApplyWebPlayerName()`：把大厅昵称写入/创建当前 `PlayerInfo`（最多 12 个字符；中文按 UTF-8 字符计）。
  - `LAN_TICK_SYNC_INTERVAL` 由 5 改为 1：房主每 tick 广播 `TickSync`，客机连续推进，解决客机"低帧/一顿一顿"。
  - 主机新增 `mLanWaitingForPeer`：收到 `PlayerLeft` 暂停整局模拟（`ShouldAdvanceLanBoard()` 返回 false）；
    收到 `PlayerJoined` 恢复；若客机 capability bit 0 为 0（刷新页面，无本地状态）则 `BeginLanGame()` 确定性重开当前关卡。
  - `PublishLocalLanCursor()` 不再要求 `mBoard`，菜单/选卡阶段也同步光标。
  - 导出 `pvzNetUiState()`（mode/reconnecting/hostWaiting/bridge/会话状态/失步位）、`pvzNetStatusText()`、
    `pvzNetGetClientNonce()`、`pvzDebugLanMenuVisible()`、`pvzDebugTextWidth()`。
- `src/Lawn/Widget/GameSelector.cpp`：`__EMSCRIPTEN__` 下不创建/不添加/不显示 `Host LAN` / `Join Room` / `Auto Search` /
  `Ruleset` 按钮与 LAN 状态文字（网页由页面面板显示连接状态）；主菜单也绘制 `DrawSharedCursors`。
- `src/LawnApp.cpp`：远端光标改画标准鼠标指针轮廓（15×22，暗色描边+彩色填充+阴影+规范标签）。
- `src/GameRules/Ruleset.cpp`：默认规则 `ORIGINAL`。
- `src/Lawn/Widget/GameSelector.cpp`：Emscripten 下跳过首次开场 `GAMEMODE_INTRO`（该模式在 WASM 里会异常触发退出）。
- `src/SexyAppFramework/SexyAppBase.cpp`：Emscripten 下 `EnforceCursor()` 直接返回（避开 SDL2 WASM 的
  `Emscripten_ShowCursor` 内存越界）。
- `src/Multiplayer/RollingLog.cpp`：Emscripten 下不写滚动日志文件（避免每帧 ofstream 触发 WASM 堆异常）。
- `src/LawnApp.cpp`、`HostSession.cpp`、`ClientSession.cpp`、`Input.cpp`：`[pvznet]` printf 调试日志与
  `pvzDebugGameState()` 测试用状态导出。
- `src/LawnApp.cpp` 等：`pvzDebugCoin*` 暴露当前 coin/sun 实体位置供验收脚本点击自然阳光。
- `wasm/shell.html`：按仓库标准游戏页重写（header/房间玩家/舞台/玩法操作/返回房间 + 加载卡片 + 断线/后台标签横幅）；
  `pvzAutoLoadAssets` 按清单 `parts.main.pak` 并行下载 4 个分片（每片 3 次重试）后拼成 `/main.pak`，按 `sizes`/`x-uncompressed-length`
  计算解压后进度并显示 MB/s；
  `#token` → `/pvz-coop?token=` WS 地址；`pvzNetConfigure(url, role, name, nonce)`（nonce 持久化在
  `sessionStorage` 的 `pvz-coop-nonce:<room>:<seat>`）；`callMain(['-lan-host'|'-lan-join'])`；默认从同源
  `assets/manifest.json` 拉取 GOTY 资源与中文字体（字体写到 MEMFS `/fonts/fzse_gbk.ttf`），`?assets=upload` 使用旧上传
  界面；标题为中文；每 500 ms 轮询 `pvzNetUiState` 更新连接/玩家/等待状态。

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

`-sUSE_FREETYPE=1` 会在首次配置/链接时由 Emscripten 自动构建 FreeType port（需要网络访问 GitHub；本机缓存
`emsdk/upstream/emscripten/cache/sysroot/lib/wasm32-emscripten/libfreetype.a`，约 4 MB）。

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

产出 `build-wasm-music/pvz95-coop.html/.js/.wasm`（Release；本机约 8.1 MB wasm，含 FreeType 与 libopenmpt）。
不带 OpenMPT 的构建可用 `build-wasm` 目录；`build-debug`（`-DCMAKE_BUILD_TYPE=RelWithDebInfo`）用于带符号栈调试。
源码目录请使用纯 ASCII 路径，避免 Windows 下 CMake/Ninja 重生成时中文路径编码问题。打包时把 `--build` 指向所选
构建目录（`scripts/provision-pvz-coop.mjs --build <dir>`）。

**注意**：`wasm/shell.html` 是链接期 `--shell-file` 模板，`ninja` 不把它登记为输出依赖；改完 shell 后要先删除
`build-wasm-music/pvz95-coop.{html,js,wasm}` 再 `cmake --build`（会重新链接 + 跑 wasm-opt，约 3–4 分钟）。

## 3. 中文字体

`TrueTypeFontFallback`（`src/SexyAppFramework/graphics/TrueTypeFontFallback.cpp`）在 `PVZ_HAS_FREETYPE` 下按
`GetResourcePath("fonts/fzse_gbk.ttf")` 加载字体。仓库不保存字体二进制；本机素材在
`local/pvz-research/pvz1-assets/fonts/fzse_gbk.ttf`（SimHei 的 GB2312 子集，2,104,924 字节；
`provision-pvz-coop.mjs` 默认从这里复制到私有包 `assets/fonts/fzse_gbk.ttf` 并加入 `assets/manifest.json`）。
重建字体的方法：用 `fontTools.subset` 对 `C:/Windows/Fonts/simhei.ttf` 取 ASCII + GB2312 汉字与符号（约 7542 个码位）。

## 4. 测试

- 组件级：`local/pvz-research/pvz1-two-client-test.mjs`（在仓库根运行；自带静态服务器 + WS relay + 双浏览器自动加载）。
- 大厅级：`node scripts/verify-pvz-coop-room.mjs`（或 `--origin http://39.108.93.52:10011/`）。
- 源码调试时可用 `PVZ_BUILD_ROOT=E:/pvz1-wasm-src/build-debug` 指向带符号的构建。
- 验收脚本会检查：标准页面结构与玩家卡片（中文昵称）、`pvzDebugLanMenuVisible()==0`、MEMFS 字体与
  `pvzDebugTextWidth('你好')>0`、后台标签提示切换、自动加入握手、游戏内档案名等于大厅中文昵称、
  2 秒内客机棋盘推进 ≥ 房主 80%、房主/客机种植与共享阳光、背景音乐、双向光标、CDP 断网 → 主机等待横幅 +
  棋盘暂停 → 客机自动重连（`peer reconnected id=1 caps=1`）→ 双方状态一致、返回房间 URL。

## 5. 资源

GOTY 数据不在此仓库：需要 `main.pak` 与 `properties/{default.xml,Layout.xml,partner.xml,partner_logo.jpg}`。
本机放在 `local/pvz-research/pvz1-assets/goty/Plants Vs Zombies/`，打包时由
`scripts/provision-pvz-coop.mjs --build <build-wasm> --assets <GOTY目录>` 复制进私有包。
