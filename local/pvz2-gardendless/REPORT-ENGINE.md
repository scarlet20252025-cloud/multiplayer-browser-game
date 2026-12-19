# PvZ2 Gardendless 网页版：引擎 / 加载层 / 注入点 精查报告

- 目标：`https://play.pvzge.com/`，Cocos Creator **3.8.4** web-mobile，版本 0.16.31，release `/releases/c7d373c6251e64283281b7f23548cedf3597badf/`
- 证据：`engine/` 下抓取的 shell 文件与 `probe*.json`（Playwright+msedge 实测）、`root-now.html`、`proxy.log`；抓取时间 2026-12-17/18。
- 结论标注：**[实测]** = 页面/网络实测；**[源码]** = `cocos-js/_virtual_cc-937a2166.js`（3,319,279 B，单行压缩）内代码；**[shell]** = 壳 JS 源码。
- 复现探针：`probe/probe1..10.mjs`、`probe/proxy-inject.mjs`；证据 `engine/probe2.json`（成功加载的网络清单）、`probe4.json`（循环实验）、`engine/pack_*.json`。

---

## 1. Shell 文件清单与 `./index.js` / `<base>`

### 1.1 Shell 文件（release 根下，`engine/` 已存）

| 文件 | 大小 | 作用 |
|---|---|---|
| `index.html` | 5859(无 base) / 5927(root 注入 base) | 入口页。Cloudflare 下发的 HTML 被 Rocket Loader 改写：`<script type="<hex>-text/javascript">`，并追加 rocket-loader 与 challenge 脚本 |
| `style.css` | 1283 | 页面样式 |
| `src/polyfills.bundle.js` | 14750 | 旧浏览器 polyfill |
| `src/system.bundle.js` | 12259 | **SystemJS**（`System.register/import/get/entries/has/resolve`） |
| `src/import-map.json` | 40 | `{"imports":{"cc":"./../cocos-js/cc.js"}}`，以 `type="systemjs-importmap"` 引入 |
| `src/settings.json` | 2909 | 引擎 settings（由 `application.js` 的 `settingsPath` 加载，**不是** 根 settings.json） |
| `src/effect.bin` | 4055 | 渲染 effect 设置（`rendering.effectSettingsPath`） |
| `src/chunks/bundle.js` | 352344 | `scripting.scriptPackages`。注册 12 个共享 chunk：`cjs-loader.mjs`、`rollupPluginModLoBabelHelpers.js`、`env`、`lunar.js`、`parse.js` 等（游戏 bundle 的 `./rollupPluginModLoBabelHelpers.js` 由它提供） |
| `tmpPatch.js` | 4834 | Electron API 垫片（见 §5）、IndexedDB 关卡存储 |
| `index.js` | 818 | **web-mobile 启动器**（见 1.2） |
| `application.js` | 3302 | Application 类，`settingsPath='src/settings.json'`，`cc.game.init(...)→cc.game.run()` |
| `game-audio.js` | 9585 | `AudioEngine`（60 槽 HTMLAudio 池）+ `initializeGameAudio()`，`window.audioEngine` |
| `game-platform.js` | 8565 | 文档/更新/键位/GitHub 窗口 API，挂到 `window.electronAPI` |
| `game-music-packs.js` | 14536 | 音乐包（IndexedDB `pvzge-music-packs`），fflate 解压 |
| `game-dialog.js` | 2020 | `<dialog class="game-dialog">` 工厂；`ensureWindowStyles()` 加载 `game-window.css` |
| `game-keybinds.js` | 2718 | 键位设置窗口（iframe sandbox + postMessage） |
| `game-keybind-window.html` / `game-keybind-content.js` | 6172 / 15768 | iframe 内部页面与脚本（`pvzge-keybind-get/payload/apply/cancel` 协议） |
| `game-markdown.js` | 243 | `marked`+`DOMPurify` 渲染文档 |
| `game-github-window.js` / `game-github-levels.js` | 14976 / 1882 | 社区关卡窗口 + 关卡 JSON 解析/描述 |
| `game-screenshot.js` | 1123 | `captureGameScreenshot()`：`cc.director.once(EVENT_AFTER_DRAW)` 后 `canvas.toBlob` |
| `game-window.css` | 8352 | 对话框样式 |
| `resource-codec-avif-support.js` | 1227 | `registerAvifSupport(cc)`：给引擎补 `.avif`（见 §2） |
| `vendor/{fflate.js,marked.esm.js,purify.min.js}` | 92012/50470/34535 | 第三方库 |
| `app-info.json` | 857 | `{Version:"0.16.31",BuildTime,...}`（`getVersionInfo` 拉取） |
| `docs/about.{en,zh}.md`, `docs/update.{en,zh}.md` | ~6.4K/0.5K | 文档弹窗内容（`openGameDocument` 白名单） |
| `assets/game-about.png`, `assets/game-update.png` | 1373/5419 | 对话框图标（注意在 release 根的 `assets/`，不是 bundle 目录） |
| `audio/manifest.json` | 58372 | 696 个音效键 → 1055 个唯一 `.mp3` 路径（108 个键是数组，随机选一） |
| `cocos-js/cc.js` (9.6K) + `cocos-js/_virtual_cc-937a2166.js` (3.32M) | | 引擎入口（System.register 转发）与引擎本体 |
| `cocos-js/{bullet.release.wasm-7275de26.js,spine.wasm-4768547d.js,bullet.release.wasm-e702f478.js,spine-d11505f0.js}` + `cocos-js/assets/{bullet…wasm,spine…wasm}` | | 物理/骨骼 wasm 加载器与二进制 |
| `favicon.ico` | 404 | 上游不存在 |

另有 3 个 Cocos bundle（`assets/{internal,resources,main}/`，各含 `config.json`、`index.js`、`import/`、`native/`），见 §2。`assets/` 下首次 12 秒实测 274 个请求。

### 1.2 `./index.js` 是谁 / 与 `assets/main/index.js` 的关系 **[实测+shell]**

- 内联启动脚本（root HTML 第 110–118 行）：`import('./game-audio.js').then(a=>a.initializeGameAudio()).then(()=>import('./resource-codec-avif-support.js')).then(r=>System.import('cc').then(cc=>{r.registerAvifSupport(cc);return window.System.import('./index.js');}))`。
- `./index.js` = **release 根 `/releases/<hash>/index.js`（818 B）**，web-mobile 启动器。内容：`System.register(["./application.js"], ...)`，取 `#GameCanvas` 尺寸，`new Application()` → `topLevelImport('cc').then(engine=>application.init(engine)).then(()=>application.start())`。
- `application.js`：`start()` → `cc.game.init({debugMode: ERROR, settingsPath:'src/settings.json', overrideSettings:{profiling:{showFPS:false}}}).then(()=>cc.game.run())`。
- `assets/main/index.js`（3,786,122 B）**完全是另一个东西**：`main` 资源 bundle 的预加载脚本，含 **661 个** `System.register("chunks:///_virtual/<Name>.ts", ...)`（全部游戏类，如 `mainScene.ts`、`levelController.ts`、`ElectronAPI.ts`、`inGame.ts`，直至 `Zomboss…`），末尾再注册 `virtual:///prerequisite-imports/main`（re-export `chunks:///_virtual/main`）。它与根 `index.js` 无文件名/路径关系，只在引擎加载 `main` bundle 时作为 bundle 脚本被执行：`<bundleBase>/config.json` + `<bundleBase>/index.js`（`<script src>`，`crossOrigin=anonymous`），随后 `System.import("virtual:///prerequisite-imports/main")`（引擎 `$S` 函数）触发全部模块。启动时序实测：game-audio 等壳 → cc → index.js(3.7s) → application.js(4.7s) → `src/settings.json` → `cocos-js` wasm → `src/effect.bin` → `src/chunks/bundle.js` → `assets/internal` → `assets/main` → `assets/resources` → 预加载资源。

### 1.3 `<base href>` 与相对路径 **[实测]**

- root `/` 响应里由前端注入 `<base href="/releases/c7d373c6251e64283281b7f23548cedf3597badf/">`（`recon/index.html:5`）。所有相对 URL（`src/…`、`./game-audio.js`、`./index.js`、`application.js` 的 `src/settings.json`、`audio/`、`app-info.json`、`docs/`、SystemJS 的 import map 相对目标）都解析到 release 目录。
- **`/releases/<hash>/index.html` 原始文件没有 `<base>`**（`engine/index.html` 5859 B）；直接打开 `/releases/<hash>/` 也能跑（document URL 本身就在该目录）。**root 页必须带 base**；01:00 抓到过一次 root 缓存变体缺 base（5859 B），此时根下 `game-audio.js`/`index.js`/`src/*` 全 404、SystemJS 都不存在（见 §6）。

---

## 2. Cocos 3.8.4 web-mobile bundle 加载规则

### 2.1 bundle 定位（引擎内代码，函数 `MS`） **[源码]**

```js
var n = ra(t), r = t;
CS.test(r) || (r = -1 !== US.remoteBundles.indexOf(n) ? US.remoteServerAddress + "remote/" + n : "assets/" + n);
var s = e.version || US.bundleVers[n];
RS(r + "/config." + (s ? s + "." : "") + "json", ...);   // XHR JSON
ES(r + "/index." + (s ? s + "." : "") + "js", ...);        // <script src>
// 成功后回调： o.base = r + "/"
```
- `US` = assetManager 配置：`remoteServerAddress = settings.assets.server`（这里是 `""`），`bundleVers = settings.assets.bundleVers`（`{}`）。→ bundle URL 就是 `assets/<name>`（相对 base）。
- `src/settings.json`：`projectBundles:["internal","resources","main"]`, `preloadBundles:[{resources},{main}]`, `remoteBundles:[]`, `server:""`, `bundleVers:{}`, `downloadMaxConcurrency:15`, `launchScene:"db://assets/scene/preSplashScene.scene"`。
- URL 模板（函数 `pT`）：
```js
s = n.isNative ? (a.base + a.nativeBase) : (a.base + a.importBase);
h = n.isNative ? (n.info.nativeVer ? "."+n.info.nativeVer : "") : (n.info.ver ? "."+n.info.ver : "");
url = (n.ext === ".ttf")
  ? s + "/" + uuid.slice(0,2) + "/" + uuid + h + "/" + __nativeName__
  : s + "/" + uuid.slice(0,2) + "/" + uuid + h + n.ext;
```
其中 `uuid = overrideUuid || uuid` 是 **解码后的 uuid**（`sd()`：22 字符 Base64 压缩 → 36 字符带 `-` 的标准 UUID；9 位 hex 与带 `@子资源后缀` 的 uuid 原样保留）。`n.ext`：import 默认 `.json`，被 `extensionMap` 覆盖时如 `.cconb`；native 由资源类型决定（见 2.3）。

### 2.2 `config.json` 字段含义（`assets/resources/config.json` 等） **[源码 init()]**

| 字段 | 含义 | 本作实测值 |
|---|---|---|
| `uuids` | 全部资源 uuid 数组（压缩/含子资源），其余字段用**下标**引用它；`debug:false` 时全部经 `decodeUuid` 解码 | resources 10637（8703 个 22 字符、1051 个 9 位 hex、883 个带 `@`）；main 4；internal 33 |
| `paths` | `{下标: [path, typeIndex, 1]}`；`types[typeIndex]` 是类名（`cc.Prefab`/`cc.JsonAsset`/`cc.ImageAsset`/…）；运行时变成 `uuid→info` | resources 2694（Prefab 1230、JsonAsset 1420、Texture2D 11、ImageAsset 11、SpriteFrame 11、Scene 10、Text 1） |
| `packs` | `{packUuid: [下标…]}`，把一批资源的 import 记录打进一个包文件 | resources **1045** 个包，覆盖 7176 个 uuid；internal 1 个（`05bb483a0`）；main 0 |
| `versions` | `{"import":[uuid,ver,…], "native":[uuid,ver,…]}`；URL 里插 `.<ver>` 做缓存戳 | **空数组**（`import:[]`,`native:[]`）→ 无版本后缀，URL 就是 `<uuid>.json` / `<uuid>.avif`（`@8fd34` 这类不是版本，是 `uuids` 里的独立子资源 uuid） |
| `redirect` | `[uuid下标, deps下标, …]`：该资源实际定义在另一个 bundle（`deps` 数组） | main 4 项：`baIU…`→internal，`6fAc9/…@b47c0`→resources |
| `extensionMap` | `{".cconb":[uuid下标…]}`：import 文件扩展名覆盖 | resources 4 个 `.cconb` uuid |
| `debug` | false＝uuid 压缩存储 | false（全部 bundle） |
| `scenes`,`deps`,`types`,`hasPreloadScript` | 场景表、依赖 bundle、类型名表、bundle 有预加载脚本 | — |

- `versions` 为空对 3.8.4 的影响：`info.ver`/`info.nativeVer` 均 undefined → 不带版本戳；**不能**据此认为没有缓存失效，文件名本身是内容无关的 uuid/压缩 uuid，改内容需换 bundle 或资源 uuid。
- pack 文件格式（`pack_0957e6552.json` 实测）：`[1, uuids[], sharedStrings[], sharedTypes[], …, instances[]]`，引擎 `packManager.unpackJson` 解包；供离线解析引用关系用，镜像时原样保存即可。
- import 记录示例：`[1,0,0,["cc.ImageAsset"],0,[{"fmt":"8","w":0,"h":0},-1],[0],0,[],[],[]]`（`fmt` = 格式索引，决定 native 扩展名）；prefab/JsonAsset 的记录形如 `[1,0,0,[["cc.JsonAsset",["_name","json"],1]],[[0,0,1,3]],[[0,"aquavine5",{…}]]]`。
- 为什么请求 “pack”：`packManager` 的下载器收到 assetInfo 的 `packs` 时先下**包 uuid** 的 import 文件，再解包、把其中每个 uuid 的 `uuid@import` 记录注册进去。

### 2.3 实测 URL 命名（`engine/probe2.json`，全部 200）

- **bundle 脚本/配置**：`assets/main/config.json`、`assets/main/index.js`（无版本戳）。
- **import（独立资源）**：`assets/resources/import/00/000b36cf-2cda-45ae-8914-208846fbc7b2.json`（首 2 位目录 + **完整解码 uuid**），例：`assets/main/import/fa/faf1f476-7976-4174-816d-2f061d5eaaaa.json`（preSplashScene）。
- **import（pack）**：`assets/resources/import/09/0957e6552.json`、`assets/resources/import/01/013050c3c.json`（9 位 hex 包 uuid；首 2 位目录）。包内可含 prefab 及其子资源（`@b47c0@8fd34` 等）。
- **import（extensionMap）**：`assets/resources/import/58/58930ec2-5d9f-40e7-8849-940a141bcc0f.cconb`（200，4.0 KB；不是 .json）。
- **native（ImageAsset）**：`assets/resources/native/39/393d8d86-…-e898.avif`（fmt "8"）、`…/7d/7d8f9b89-….png`（fmt "0"）、`…/f9/f94bd70d-….webp`（fmt "4"）。`ImageAsset.extnames` 原为 `[".png",".jpg",".jpeg",".bmp",".webp",".pvr",".pkm",".astc"]`；AVIF 补丁追加后为 9 项，索引 8=`.avif`（`resource-codec-avif-support.js` 断言 index 必须为 8）。`native/<uuid2>/<uuid>[.<nativeVer>].<ext>`；带子资源后缀的 uuid 也一样：`native/6f/6f01cf7f-…@b47c0@8fd34.avif`（这些 @ 后缀 uuid 本身在 `uuids` 中）。
- **native（TTF）**：`assets/resources/native/86/86615cb2-9939-4358-b8e2-ec2d020efeea/FBUSV8C5EI.ttf`（`<uuid2>/<uuid>/<nativeName>.ttf`，特例）。
- 本作**没有** `cc.AudioClip` 资源（types 里没有 AudioClip）；全部音频走壳的 `audio/`（1055 个 mp3）+ `window.audioEngine`。
- `scripts`：`src/chunks/bundle.js`（settings.scriptPackages）、`assets/<bundle>/index.js`（bundle 预加载脚本）。

### 2.4 由 config 枚举全部资源 URL 的算法（镜像用）

```
BASE = https://play.pvzge.com/releases/<hash>/
SHELL = §1.1 清单（+ audio/manifest.json 里 1055 个 mp3 + docs/* + assets/game-*.png）
for bundle in ["internal","resources","main"]:
  b = "assets/"+bundle
  GET BASE+b+"/config.json" ; GET BASE+b+"/index.js"
  cfg = parse; importBase=cfg.importBase||"import"; nativeBase=cfg.nativeBase||"native"
  decode(u): 22字符→Base64(标准表) 每2字符出3个hex，按 8-4-4-4-12 插 '-'；@后缀保留；其他原样
  packed = union(cfg.packs[*])                       # 下标集合
  import 候选:
    for packKey in cfg.packs:  GET b+"/"+importBase+"/"+packKey[0:2]+"/"+packKey+".json"
    for i,u in cfg.uuids (按 paths 的属性下标) 且 i∉packed:
       ext = 若 i 在 extensionMap[".cconb"] 等则用该 ext，否则 ".json"
       uu=decode(u); GET b+"/"+importBase+"/"+uu[0:2]+"/"+uu+ext
  native 候选:
    for uu in cfg.uuids 解出的全部 uuid:
       if 该资源是 ImageAsset: ext = ImageAsset.extnames[fmt索引]  # fmt 来自 import 记录（pack 内需解包）
       if 该资源是 TTFFont: 特殊 <uuid2>/<uuid>/<nativeName>.ttf
       其余按类型 ext；GET b+"/"+nativeBase+"/"+uu[0:2]+"/"+uu+ext
```
实用简化：对每个 `uuids` 元素同时试 import（`.json`/extensionMap）与 native 候选并忽略 404（子资源/包内资源本来就没有独立文件）。**最可靠**的是 Playwright 跑一遍全流程抓 `request/response`（首屏即得 274 个 URL）；批量镜像推荐「按需缓存反向代理」而不是一次性预枚举全部（见 §7）。已验证：按上述规则从 config 推导的 6 个 pack/独立/cconb import URL 全部 200，所有 native 样本与抓包一致。

---

## 3. 页面内注入联机脚本

### 3.1 选项 1：改 `index.html`（**已用本地反代实测跑通**）

- 在 `</body>` 前、内联启动脚本之后加：`<script type="module" src="./coop.js"></script>`（或绝对 `/coop.js`）。模块内用 `await System.import('cc')`，不要用原生 `import 'cc'`（`cc` 只在 SystemJS import map 里；如要原生 import map 需另加 `<script type="importmap">`，与 SystemJS 的 `type="systemjs-importmap"` 是两套）。
- 加经典 `<script>` 也可以（`src/system.bundle.js` 同步加载，`window.System` 已有），但**不要假设**它先于内联启动执行；`window.System.import('cc')`/轮询即可。需要等游戏模块：轮询 `System.has('chunks:///_virtual/mainScene.ts')` 或挂 `cc.director.on(cc.Director.EVENT_AFTER_SCENE_LAUNCH, …)`。
- 实测（`probe/proxy-inject.mjs`，本地 19877 反代 + 清洗 HTML + 注入模块）：`__coopTest.ready === true`，场景 `mainScene`，`System.import('chunks:///_virtual/mainScene.ts')` 得 `['mainScene']`，`cc.js.getClassByName('mainScene')` 命中。
- 坑：线上 HTML 被 Cloudflare Rocket Loader 改写（`type="<hex>-text/javascript"`）且末尾附加 rocket-loader + challenge 脚本；从 CDN 拷贝的 HTML 必须把 type 改回 `text/javascript`、删 rocket-loader/challenge/隐藏 `<a>`（否则本地没有 rocket-loader 时脚本不执行，challenge 还打 `/cdn-cgi`）。`<base>` 必须确保存在。

### 3.2 选项 2：加载后从 `window.System` 取模块/类 **[实测]**

- `window.System`：`import/get/entries/has/resolve/register`。
- `await System.import('cc')` → 528 个导出；`window.cc` 也由引擎设置（`cc.ENGINE_VERSION === "3.8.4"`，`window.CocosEngine` 同值）。
- 启动完成后 `System.entries()` 共 **690** 项，其中 **678** 个 `chunks:///_virtual/*`；例：`System.get('chunks:///_virtual/ElectronAPI.ts')` → `{default}`；`System.import('chunks:///_virtual/mainScene.ts')` → `{mainScene}`；`levelController.ts` → `['playGitHubLevel','playLevel','EvolvedPlant','…','levelController']`；`chunks:///_virtual/main` 导出 `{}`。模块**未注册**时 `System.import('chunks://…')` 会试图当 URL 加载并因 CORS 失败——必须先等 bundle 加载完（首次启动即全部注册，678 个 chunks）。
- 类：`cc.js.getClassByName('mainScene'|'splashScene'|'preSplashScene'|'levelController'|'inGame'|'ElectronAPI')` 均有效（返回 ccclass），可直接改 `prototype`；实例通过场景树拿：
  - `cc.director.getScene()`（实测：`preSplashScene`→`splashScene`→`mainScene`；splashScene 有 `Canvas` 及 11 个子节点，Canvas 上有 `splashScene`、`KeyListener` 组件）
  - `node.children`、`node.components`（`__classname__`）、`node.getComponent('splashScene')`；`cc.find('Canvas')` 在 splashScene 有效（preSplash 无 Canvas 时返回 null）。
  - 新场景：`cc.director.on(cc.Director.EVENT_AFTER_SCENE_LAUNCH, scene => …)`（注意 `preSplashScene.start()` 已在 loadScene 前注册，监听器只能捕获之后切换的场景）。
- **没有 `window.__game`、没有 `window.__pvzge`**；自定义全局只有：`window.electron`（tmpPatch）、`window.electronAPI`（tmpPatch 定义 + 游戏壳扩展）、`window.audioEngine`（AudioEngine 实例）、`window.System`、`window.cc`、`window.CocosEngine`、`window.ccwindow`。`window.external` 是浏览器原生对象，壳未使用。

---

## 4. 引擎循环与联机控制

引擎代码（`_virtual_cc-937a2166.js`）与实测（`probe4.json`）：

- **循环结构**：`Pacer`（类 `DD`，用 `requestAnimationFrame`，`_targetFrameRate` 默认 60，`Math.floor(elapsed/frameTime)` 节流）→ `onTick = game._updateCallback` → `director.tick(game._calculateDT(false))`。`_calculateDT(false)` 返回真实 `performance.now()` 差值（秒，> `DEBUG_DT_THRESHOLD = 1` 时钳到 `frameTime/1e3`）；`_calculateDT(true)` 返回固定 `frameTime/1e3` 并置 `_useFixedDeltaTime=true`。
- **`cc.game.frameRate`**（默认 60，settings.screen 无 frameRate）：setter 改 `_frameRate`、`frameTime = 1000/fps`、`_pacer.targetFrameRate`（会 stop/start pacer）。`game.frameTime` 同步。
- **`director.tick(dt)`**（`mainLoop` 同）：`dt*gameSpeed`；`emit(BEGIN_FRAME)`、输入事件分发（`kw._frameDispatchEvents()`）；**只有 `!this._paused` 时才跑**组件 update / systems（tween、动画等）/ lateUpdate / postUpdate；之后无论是否 paused 都执行 `BEFORE_DRAW`、`updateAllDirtyRenderers`、`_root.frameMove(dt)`、`AFTER_DRAW`、`END_FRAME`、`_totalFrames++`。
- **`cc.director.pause()` / `resume()`**：只置 `_paused`。实测 `runningFrames1s=61`，`pausedFrames1s=60`（rAF 与渲染照常，更新全停），`resume` 后恢复。→ **客机只渲染不推进模拟：用 `cc.director.pause()`**；主机/逻辑帧用手动 tick 推进（见下）。
- **`cc.game.pause()` / `resume()`**：停/启 pacer（实测暂停 1s 内 `frames=0`，resume 后 59 帧/秒）。`_onHide` 自动 `pauseByEngine()`、`_onShow` 恢复。**不要用 game.pause() 做“客机只渲染”**——它什么都不画；且页面隐藏/失焦会触发它（探针里 headless/后台窗口出现 `game.isPaused()===true`、0 帧）。
- **`cc.game.step()`**：`director.tick(game._calculateDT(true))`，手动走一个固定 `1/60` 步（`_useFixedDeltaTime` 置 true）。
- **固定步长实测**：
  - 覆盖 `cc.game._calculateDT = () => 1/30`：`director.tick` 收到的 dt 变为 1/30（探针 `forcedDt` 打印的 0.0166 来自 `director.getDeltaTime()` → `game.deltaTime`；该 getter 在 `_useFixedDeltaTime` 为真时返回 `frameTime/1e3`，不是 tick 实际值——**别用 getDeltaTime 验证**）。若游戏代码读 `game.deltaTime`，需同时设 `cc.game._useFixedDeltaTime = true`（或同步 `_deltaTime`）；游戏 bundle 实测 `getDeltaTime` 调用 0 次，组件 dt 全靠参数。
  - `cc.game.pause()` 后手动 `dir.tick(1/60)` ×10：`frames` 恰好 +10（`probe4 exp4`），渲染在 tick 内完成。
  - 推荐锁步方案：**暂停引擎 pacer**（`cc.game.pause()`）→ 自己的固定步驱动（网络帧/定时器）调用 `cc.director.tick(FIXED_DT)`（可一次 tick N 步），或保留 pacer 但把 `_calculateDT` 覆盖为固定值 + `game._useFixedDeltaTime=true`；客机 `cc.director.pause()` + 快照写场景。注意 `director.gameSpeed` 默认 1；`_pacer.onTick` 可替换（setter 存在）。
  - `cc.game` 上还有 `_pacer`、`_frameRate`、`_deltaTime`、`_useFixedDeltaTime`、`onStart`；`cc.director` 上 `pause/resume/tick/mainLoop/getScene/getTotalFrames/isPaused/gameSpeed`。
- 壳脚本里只有 `game-screenshot.js` 用 `System.import('cc')` + `cc.director.once(cc.Director.EVENT_AFTER_DRAW)`；**没有任何壳脚本调用 `cc.game`/帧率设置**。
- 游戏代码自身不调用 `cc.game/cc.director` 的暂停、帧率控制（`assets/main/index.js` 中 `setFrameRate/director\.pause/game\.pause/getTotalFrames` 0 次；3 次 `frameRate` 是设置界面的“动画帧率”选项；`gameSpeed` 3 次是关卡速度）。开局 `preSplashScene.start()` → `electronAPI.getVersionInfo()` → `director.loadScene('splashScene')`。

---

## 5. 壳脚本细节与全局 API

| 脚本 | 做什么 / 暴露 | 外网请求 |
|---|---|---|
| `tmpPatch.js` | 定义 **`window.electron`**（`isFullscreen/enter/exitFullscreen`、`ipcRenderer.send/sendSync/on` 处理 `e_isFullScreen/e_fullScreen/e_window/e_openURL`、`shell.openExternal`）和 **`window.electronAPI`**：`center/setSize/quit/openDevTools/closeDevTools/toggleDevTools/isFullScreen/fullScreen/window/openUrl/getCurrentResolutionSync/captureScreenshot/onWindowFocused/onWindowUnfocused/saveLevel/loadLevel/removeLevel/listLevels`。`saveLevel/loadLevel/removeLevel/listLevels` 用 IndexedDB **`pvzge-github-levels`** store `levels`（键=路径，值=文本）；`captureScreenshot` 动态 `import('./game-screenshot.js')` 后走 `cc.director.once(EVENT_AFTER_DRAW)` + `canvas.toBlob` + `<a download>` | 无 |
| `game-audio.js` | `class AudioEngine`（60 个 `Audio` 槽、`play(name,speed,volume)`、`setVolume/setPlaying/seek/getPosition/getDuration/fadeOut/setRestartBeforeEnd/destroy/registerExternalClip/getMusicPackAudioUrl…`）；`initializeGameAudio()` 拉 `audio/manifest.json`，`window.audioEngine = engine`，然后 `initializeGamePlatform(initializeMusicPacks())`。`AudioEngine._useBlobSources` 仅 Tauri 生效 | 仅同源 `audio/manifest.json`、`audio/<path>`（`Music/SplashIntro.mp3` 等；浏览器实测 206 Range） |
| `game-platform.js` | `initializeGamePlatform(api)`（**api = window.electronAPI**）加：`onAudioPlayed/playAudio`、`getVersionInfo`（fetch `app-info.json`）、`openMarkdownWindow/closeMarkdownWindow/isMarkdownWindowOpen`（docs 白名单 4 个 md、`dialog` 弹窗、marked+DOMPurify）、`closeUpdateWindow/checkRemoteUpdate`（对比版本，弹更新说明 + `openUrl('https://pvzge.com/…/download/')`）、`openKeybindWindow`；`initializeGithubWindow(api, createDialog)` 再加 `onGithubPlayLevel/onGithubPlayLevelContent/onGithubChangedPaths/onGithubCommentUpdated/closeGithubWindow/isGithubWindowOpen/openGithubWindow`。**无 `window.__pvzge`、无 `external` 成员** | `checkRemoteUpdate` → `https://pvzge.com/jsons/gameinfo.json`（6s 超时；游戏在 splash 流程调用 `fetchForUpdate()`，失败只 console.warn、返回 `{shouldUpdate:false,error}`，不致命）；`openUrl` → `https://pvzge.com/…` |
| `game-github-window.js` | 社区关卡窗口：`openGithubWindow(records, language, names, descriptions, playerName, plantFeatures)`；拉目录树 `https://levels.pvzge.com/api/github-levels/git/trees/main?recursive=1`（≤25MB，`truncated` 校验），关卡原文 `…/raw/main/<path>`（20s 超时、拒绝重定向、SHA‑1 校验、≤10MB），`api.saveLevel` 缓存进 IndexedDB；localStorage `pvzge-github-browser-v1` 存目录/缓存/搜索状态；本地文件选择（`.json/.json5`）；`postMessage`/`onAudioPlayed` 无 | **仅打开该窗口时** `levels.pvzge.com`（外部 API） |
| `game-github-levels.js` | 纯函数：`decodeGithubLevel`（`LevelData`/`objects` 结构校验并规范化）、`describeGithubLevel`（本地化名称/作者/描述/`<PLAYERNAME>` 等替换）、`changedGithubPaths`（sha 差集） | 无 |
| `game-keybinds.js` | `openGameKeybinds(binds, language, createDialog)`：fetch `./game-keybind-window.html`（相对模块 URL），删其中 `<script>`，插入 `./game-keybind-content.js`，写入 sandbox iframe `srcdoc`；消息协议 `pvzge-keybind-get` → `pvzge-keybind-payload`、`pvzge-keybind-apply`（校验键名 `/^[A-Z0-9_]+$/` 且键集合一致）、`pvzge-keybind-cancel`；resolve 新键位或 null | 无（同源 HTML/JS） |
| `game-music-packs.js` | `initializeMusicPacks(host=window)`：`api = host.electronAPI ||= {}`；加 `listMusicPacks/saveMusicPackOrder/importMusicPack/removeMusicPack/getMusicPackAudioUrl/onMusicPackChanged/closeMusicPackWindow/openMusicPackWindow`；IndexedDB **`pvzge-music-packs`** store `packs`（keyPath `manifest.id`，存 `pack.json` 的 manifest 与 `audioFiles` Blob）；fflate `unzipSync` + 手写 ZIP 中央目录（支持 GB18030 文件名）、`prepareMusicPack/PrepareMusicPackZip` 校验路径；用 `URL.createObjectURL` 给游戏外部音频 | 无 |
| `game-dialog.js` | `ensureWindowStyles()` 插 `<link href=new URL('./game-window.css', import.meta.url)>`；`createGameDialog(title,{language})` 生成 `<dialog class="game-dialog">`、关闭按钮、Esc 处理、关闭时 `window.electronAPI.playAudio('UI_Button_X_Release')` | 无 |
| `game-markdown.js` | `renderGameMarkdown(content)` = marked(gfm) + DOMPurify（禁 `<style>`） | 无 |
| `game-screenshot.js` | `captureGameScreenshot(saveImage, options)`（EVENT_AFTER_DRAW + canvas.toBlob；`fullScreen`/`savePath` 不支持） | 无 |
| `resource-codec-avif-support.js` | `registerAvifSupport(cc)`：`cc.macro.SUPPORT_TEXTURE_FORMATS` 与 `cc.ImageAsset.extnames` 追加 `.avif`，并断言 index 必须为 8；把 webp 的 downloader/factory/parser handler 注册给 `.avif` | 无 |
| 根 `index.html` 内联 | 仅当 `location.hostname === 'play.pvzge.com'` 时注入 Google Analytics/AdSense/fundingchoices（本地/反代 hostname 不同即不加载） | GA/AdSense（仅官方域名） |

游戏侧（`assets/main/index.js`）实际用到的 `window.electronAPI`：`getVersionInfo`、`checkRemoteUpdate`、`onAudioPlayed`、`getMusicPackAudioUrl`、`onMusicPackChanged`、`onWindowFocused/onWindowUnfocused`、`onGithubPlayLevel`、`onGithubChangedPaths`、`openGithubWindow`、`openMusicPackWindow`、`openKeybindWindow`、`openMarkdownWindow`；`ElectronAPI.ts` 静态方法全部 `window.electronAPI?.xxx` 可选链（如 `setResolution/getMassageSync/nircmd/getAllResolutionsSync` 底层缺失也不报错）。**扩展联机壳最顺手的落点就是 `window.electronAPI`**（启动时一次性把新方法挂上去，游戏里可读取）。

---

## 6. 启动 404 是什么

- **正常启动唯一的 404：[`favicon.ico`](https://play.pvzge.com/favicon.ico)**（GitHub Pages 404 页，10,493 B；`performance` 条目 `responseStatus:404`）。无害，游戏照常进 `splashScene`→`mainScene`（实测 9s 已有 166–214 帧）。
- 若出现 **2 个** 404 且游戏不启动：是 **root HTML 缺 `<base>` 的缓存变体**（实测 curl 抓到过 5859 B 无 base 的 `/`）：相对路径全落到站点根 → `/game-audio.js`、`/resource-codec-avif-support.js`、`/index.js`、`/src/system.bundle.js` 等全部 404（curl 验证这些根路径都是 404），SystemJS 未加载，内联 `import('./game-audio.js')` 失败；这类 404 **重要且致命**。发布路径 `/releases/<hash>/index.html` 本来就无 base，但直接以该目录为 base 可正常工作（打开 `/releases/<hash>/` 实测 10s 203 帧，仅 favicon 404）。
- 探针补充：headless + msedge 偶发 `net::ERR_CONNECTION_CLOSED`（assets 加载中断，`cc.game.isPaused()===true`、0 帧，console 无 404）；headed 或重试/加 `--disable-backgrounding-occluded-windows` 正常。别把它当成页面逻辑。

---

## 7. 最小本地部署 / 注入方案与坑

### 推荐：本地静态镜像 + 改 root `index.html`（最可控）

1. 抓 release 全部内容到 `releases/<hash>/`：§1.1 的 shell + `audio/`（1055 mp3）+ `docs/` + `assets/game-*.png` + `cocos-js/` + `assets/{internal,resources,main}`（§2.4 枚举：1045 pack + ~1800 独立导入 + native 图像/字体；实际首屏 274 个请求，全量可用按需缓存或递归解析 import 引用补全）。
2. 生成 root `index.html`：以 `recon/index.html` 为底（**有 base**），做三件事：
   - 删 Cloudflare 注入：`rocket-loader.min.js`、末尾 challenge `<script>(function(){…})()`、隐藏 `<a href="https://play.pvzge.com/cdn-cgi/content…">`；把 `type="<hex>-text/javascript"` 全改为 `type="text/javascript"`（release 原始 HTML 也被改了，所有 5 个 script 标签都是 hex 类型）。
   - 保留/写入 `<base href="/releases/<hash>/">`。
   - 在启动内联脚本后加 `<script type="module" src="./coop.js"></script>`；`coop.js` 轮询 `System.has('cc')`/`System.import('cc')`，用 §3 的方式拿类/场景，把联机引擎挂到 `window.__coop` 或 `window.electronAPI`。
3. 静态服务器：`.js` → `application/javascript`（SystemJS 用 fetch/eval，MIME 必须对）、`.json`、`.wasm` → `application/wasm`、`.avif`、`.cconb` → `application/octet-stream`；`audio` 最好支持 Range。同源部署可省 CORS。
4. **轻量替代（已实测）**：Node 反向代理 `play.pvzge.com`，只对 `/`（或 `/releases/<hash>/`）的 HTML 做上述清洗+注入，其它全部透传。`probe/proxy-inject.mjs` + `probe10.mjs`：本地 19877 加载，16–60s 内进 `mainScene`、注入模块 `ready=true`。优点：无需先下载全部资源；缺点：依赖线上、Cloudflare 可能挑战/限速；可加磁盘缓存变离线。

### 需要避开的坑

- **`<base>`**：根 HTML 依赖前端注入；release `index.html` 无 base；缓存变体可能缺 base（§6）。本地务必硬编码 base。
- **Cloudflare Rocket Loader**：直接 curl 保存的 HTML 带 hex `type` 与 rocket-loader/challenge；不处理则本地脚本全不跑，或 challenge 打 `/cdn-cgi`。必须清洗。响应头**无 CSP**（只有 `x-frame-options: SAMEORIGIN`、HSTS、`referrer-policy`），本地嵌入 iframe 时注意 X-Frame-Options 不来自本地。
- **绝对路径/外链**：游戏 bundle（`assets/main/index.js`、`src/chunks/bundle.js`）实测 **0 个 `http(s)://` 字面量**（grep 外部 URL 为空）。只有壳写死：`https://pvzge.com/jsons/gameinfo.json`（`checkRemoteUpdate`，splash 时调用，可离线）、`https://levels.pvzge.com/api/github-levels`（仅社区关卡窗口）、`https://pvzge.com/…/download/`（更新弹窗按钮）。`index.html` GA/AdSense 由 `hostname === 'play.pvzge.com'` 门控 → 本地不会加载。
- **相对路径**：`src/import-map.json` 的 `"./../cocos-js/cc.js"`、`application.js` 的 `settingsPath:'src/settings.json'`、`audio/`、`app-info.json`、`docs/…`、`vendor/…` 全相对 base；扁平化/改目录时要么改 base，要么改这些引用。
- **AVIF 补丁顺序**：必须先 `System.import('cc')` → `registerAvifSupport(cc)` → 再 `System.import('./index.js')`（index.html 已如此）；仓库多数纹理由 `fmt:"8"` 选择 `.avif`（`native/**.avif`），去掉补丁/顺序错会缺图或断言失败。
- **bundle URL 无版本戳**（`versions` 空、`bundleVers` 空）：镜像缓存不要给 URL 自行加 hash；资源更新只能靠重抓。
- **`window.electronAPI` 垫片是必需的**：游戏大量直接调用；本地别丢 `tmpPatch.js`。缺失的方法多为可选链，但 `onAudioPlayed/getMusicPackAudioUrl/checkRemoteUpdate/…` 缺失会让音频/更新/社区窗口报错。
- **IndexedDB/localStorage 按 origin 隔离**：换端口/域名会丢存档（`pvzge-github-levels`、`pvzge-music-packs`、`pvzge-github-browser-v1`）；联机状态最好自己起名字前缀。
- **`audio/manifest.json` 有 1055 个 mp3**（GitHub Pages 上按 Range 206 读取），要么全镜像（体积大），要么反代按需缓存。
- **系统不变量**：`cc.director.pause()` 保持渲染（可用于客机）；`cc.game.pause()` 停渲染；页面隐藏时 `_onHide` 会自动 `game.pause()`，联机主机需要防浏览器最小化/失焦（`game.resumeByEngine` 逻辑）或自己驱动 `director.tick`。

---

### 关键数字速查

- 引擎：Cocos 3.8.4，`window.cc.ENGINE_VERSION`；SystemJS；`window.System` 可 `get/import` 678 个 `chunks://` 模块。
- `cc.game.frameRate` 60；`_pacer` rAF；`director.tick` 在 pause 时照常渲染（60 帧/秒）只停更新；`game.pause` 停 pacer（0 帧）；`game.step()`/手动 `director.tick(1/60)` 固定步。
- 资源：`assets/<bundle>/config.json|index.js|import/xx/<uuid|pack>.{json|cconb}|native/xx/<uuid>.{avif|png|webp}|native/xx/<uuid>/<name>.ttf`；uuid 为 22 字符压缩或解码后 36 字符（`sd()`）；packs 为 9 位键；`versions` 空 → 无版本戳。
- 首屏：`splashScene`(Canvas 11 子节点)→ 数秒后 `mainScene`；主场景类可 `System.get('chunks:///_virtual/mainScene.ts').mainScene`。
