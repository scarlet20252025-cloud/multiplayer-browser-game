# PvZ2 Gardendless 网页版离线镜像报告

- 上游入口：`https://play.pvzge.com/`（base：`/releases/c7d373c6251e64283281b7f23548cedf3597badf/`）
- 版本：0.16.31 · Cocos Creator 3.8.4 · web-mobile
- 结论：**镜像完成，可完全离线启动**。本地静态服务加载到主菜单并进入第 1 关
  “New Player's House - Day 1”，全程 0 个外部请求、0 个 4xx/5xx、0 个控制台错误。

## 1. 规模

| 类别 | 文件数 | 大小 |
|---|---:|---:|
| 根目录脚本/HTML/配置/图标（含离线 shim、生成入口） | 22 | 0.11 MB |
| `assets/resources/import`（1045 packs + 2416 imports） | 3,461 | 83.70 MB |
| `assets/resources/native`（图片/音频/字体） | 3,764 | 190.70 MB |
| `assets/resources/{config.json,index.js}` | 2 | 0.41 MB |
| `assets/main`（config/index + 2 个 import） | 4 | 3.79 MB |
| `assets/internal`（config/index + 1 个 pack） | 3 | 0.95 MB |
| `audio/`（manifest + 1055 个 mp3） | 1,056 | 234.46 MB |
| `cocos-js/`（引擎 + wasm/spine/bullet 及 asm 回退） | 11 | 5.73 MB |
| `src/`（system.js/settings/effect.bin/chunks/bundle.js 等） | 6 | 0.39 MB |
| `vendor/` + `docs/` | 7 | 0.19 MB |
| **镜像定义文件合计** | **8,336** | **520.43 MB（520,425,290 B）** |

> `site/` 实际为 8,340 个文件 / 523.77 MB：多出的 4 个是并行分析留下的冗余副本
> （`cc.js`、`engine.js`、`settings.json`、`system.bundle.js`，分别与
> `cocos-js/cc.js`、`cocos-js/_virtual_cc-937a2166.js`、`src/settings.json`、
> `src/system.bundle.js` 字节相同），不被任何页面引用，`sync.mjs` 也不依赖它们。

## 2. 启动与复现

```bash
cd local/pvz2-gardendless
node serve.mjs 8080            # 默认 127.0.0.1:8080，可传端口；支持 Range(206) 与完整 MIME
# 浏览器打开 http://127.0.0.1:8080/
```

- 首次加载约 10 秒出现更新弹窗/主菜单；点击右上角 X 关闭更新弹窗，点击 **Play**（1280×720 下坐标约 640,645）进入第 1 关。
- 重新同步：`node sync.mjs`（已存在且大小匹配的文件全部跳过；实测第二次 3.3s、下载 0、跳过 8334）。
- 本地化可单独重跑：`node build-local.mjs`；自动验证：`node verify.mjs`（自带 8131 端口服务）。
- 断点/校验：下载先写 `.part` 再 rename；校验 `Content-Length` 与实收字节；每个文件的最终大小记入
  `mirror-manifest.json`，下次运行对不上就重下。`site/` 需通过 HTTP 访问，不能用 `file://`。

## 3. 目录结构

```
site/
├─ index.html              # build-local 生成的干净入口，<base href="./">
├─ offline-shim.js         # 拦截所有非本机 fetch/XHR/WebSocket/sendBeacon
├─ style.css / game-*.js / game-window.css / tmpPatch.js / resource-codec-avif-support.js
├─ app-info.json / docs/{about,update}.{en,zh}.md
├─ vendor/                 # fflate, marked.esm, purify
├─ src/                    # polyfills/system.bundle.js/import-map.json/settings.json/effect.bin/chunks/bundle.js
├─ cocos-js/               # cc.js, _virtual_cc-937a2166.js, bullet/spine wasm 启动器及 assets/*.wasm, *.asm 回退
├─ audio/                  # manifest.json + 1055 个 mp3（Music/、Sound/ 等）
└─ assets/
   ├─ game-about.png, game-update.png
   ├─ internal/{config.json,index.js,import/05/05bb483a0.json}
   ├─ main/{config.json,index.js,import/fa/…,import/fd/…}
   └─ resources/{config.json,index.js, import/<2>/<pack>.json|uuid.json, native/<2>/<uuid>.<ext>|…/<font>.ttf}
```

## 4. URL 映射规则（Cocos Creator 3.8.4）

- 所有相对资源都挂在 base 下：`https://play.pvzge.com/releases/c7d373c6251e64283281b7f23548cedf3597badf/`；
  代码里 `new URL('audio/', document.baseURI)` 也指向该 base（所以音频在 `…/releases/<hash>/audio/`，
  不是站点根 `/audio/`）。
- bundle 入口：`assets/<bundle>/{config.json,index.js}`（bundle = internal / resources / main）。
- pack：`assets/<bundle>/import/<hash前2位>/<hash>.json`；resources 1045 个、internal 1 个。
  其中 resources 的 `0c391b806.json` 是特殊“纹理包”格式 `{type:"cc.Texture2D", data:[[base,[mip uuid]],…]}`（617 个 Texture2D），没有自身 import。
- 非打包资源：config.uuids 是 22 字符压缩 UUID，需解码成标准 36 字符 UUID 再拼 URL：
  `assets/<bundle>/import/<解码后前2位>/<解码后uuid>.(json|cconb)`；`@6c48a`、`@b47c0@e9a6d` 等子资源后缀原样保留；
  `extensionMap[".cconb"]` 中的 4 个资源用 `.cconb`，其余 `.json`。
- 被打包进 pack 的 uuid 不存在独立 import 文件（例如 main 里引用的 `6f01cf7f…@b47c0` 与物理材质都从 resources/internal 获取）。
- 原生文件：`assets/<bundle>/native/<解码后前2位>/<解码后uuid>.<ext>`：
  - 图片（ImageAsset）：解包资源从 import JSON 的 `fmt` 取，打包资源从 pack entry 的 `{fmt}` 取。
    `0=`.png`、`1=.jpg`、`2=.jpeg`、`3=.bmp`、`4=.webp`、`5=.pvr`、`6=.pkm`、`7=.astc`、`8=.avif`。
    `1aae2f737` 的 fmt 是 `7@96_6@1026_8_5@1025`，四种变体（avif/astc/pkm/pvr）全部镜像。
  - 音频（AudioClip）：pack entry 形如 `[[[n,"name",".m4a",dur],-1],0,0,[],[],[]]`，扩展名取第 3 项；
    共 3133 个（2869 `.m4a` + 264 `.mp3`）。
  - 字体（TTFFont）：pack entry 形如 `[[[n,"NAME","FILE.ttf"],-1],0,0,[],[],[]]`，路径为
    `assets/resources/native/<2>/<uuid>/<FILE.ttf>`；共 5 个（如 `86/86615cb2…/FBUSV8C5EI.ttf`）。
- 根音频：`audio/manifest.json` 696 个 key（值是字符串或数组）展开为 1055 个唯一 mp3，全部在 `audio/` 下。
- 根模块：`game-audio.js` 动态 import `game-platform.js`/`game-music-packs.js`/`game-dialog.js` 等，
  `tmpPatch.js` 动态 import `game-screenshot.js`，`game-keybinds.js` 引用 `game-keybind-content.js` 与
  `game-keybind-window.html`；`game-platform.js` 还引用 `app-info.json`、`docs/{about,update}.{en,zh}.md`、
  `assets/game-about.png`、`assets/game-update.png`，均已镜像。
- `cocos-js` 动态 import 的四个 asm 回退（`bullet.release.asm-*`、`spine.asm-*`、`spine.js-*`）也已镜像；
  桌面浏览器走 wasm 分支，实际加载 `_virtual_cc-937a2166.js`、bullet/spine wasm 与该两个 wasm 文件。

## 5. 本地化处理（`build-local.mjs`，幂等）

1. 生成干净 `site/index.html`：`<base href="./">`、去掉 Google Analytics/AdSense/Cloudflare 注入，
   脚本类型规范化，并把 `offline-shim.js` 作为首个脚本加载。
2. `site/offline-shim.js`：非本机（非 `location.origin`、非 localhost/127.0.0.1）的 `fetch`、`XMLHttpRequest`、
   `WebSocket`、`sendBeacon` 一律拒绝并 `console.warn('[offline-shim] blocked …')`。
3. 对 `game-keybind-window.html` 等镜像 HTML 去掉 Cloudflare `rocket-loader`/challenge 脚本、隐藏 beacon 链接，
   修复被 Cloudflare 改写的 `<hash>-text/javascript` 类型。已本地化的文件再次处理无变化。
4. 上游原始入口另存在 `recon/index.remote.html`（同步时抓取，不对外提供）。

## 6. 离线验证（`verify.mjs`，2026-12-18）

- 环境：Windows / msedge `channel:'msedge'` headless，1280×720，`--no-proxy-server --mute-audio`；
  Playwright 路由层把非 `http://127.0.0.1:8131/` 的请求全部 abort 并计数；`serve.mjs 8131`。
- 结果（`shots/verify-report.json`）：`externalAttempts=0`、`badResponses=0`、`consoleErrors=0`、`pageErrors=0`、`requests=709`；
  本地响应合计约 61.6 MB（游戏只按需加载了部分资源）。
- 步骤与耗时：
  1. 0.1s `goto`；10.7s 主菜单 + “About This Update” 弹窗出现（弹窗正文来自本地 `docs/update.en.md`）；
  2. 12.5s 点击弹窗右上角关闭按钮；12.7s 点击 Play（640,645）；
  3. 13.5s 进入第 1 关加载画面（蜜蜂图标）；24.6s 到达第 1 关（Play 后约 11.9s），
     画面显示 “New Player's House - Day 1”、阳光 100、豌豆射手卡包。
- 截图：`shots/01-main-menu-update-dialog.png`、`shots/02-main-menu.png`、`shots/03-level-loading.png`、
  `shots/04-level1.png`、`shots/05-level1-later.png`。
- 控制台仅有 2 条预期 warning（离线 shim 拦截 `https://pvzge.com/jsons/gameinfo.json`）。

## 7. 剩余外部依赖与风险

- **更新检查**：`game-platform.js` 的 `checkRemoteUpdate()` 请求 `https://pvzge.com/jsons/gameinfo.json`；
  本地被 offline-shim 拒绝，函数 catch 后返回 `{shouldUpdate:false,error}`，仅打印 warning，不影响菜单/游戏。
  本地更新弹窗使用 `app-info.json` + `docs/update.*.md`，完全离线。
- **GitHub 关卡窗口**：`game-github-window.js` 访问 `https://levels.pvzge.com/api/github-levels`；离线时请求被拒绝，
  该窗口不可浏览在线关卡（会显示取数失败），不影响主线关卡。未做本地假数据。
- **外链**：`pvzge.com` 下载/关于链接只在用户点击按钮时通过 `openUrl` 打开，属主动导航，不在加载链路中。
- **广告/统计**：原页面仅在 `hostname === 'play.pvzge.com'` 时注入 GTM/AdSense/Funding Choices 及 GA beacon；
  本地入口不包含这些脚本，也未镜像；Cloudflare 的 rocket-loader/CF challenge 脚本同样被移除。
- **可选 404**（仅 sync 试探性请求出现，运行时从未请求）：`assets/main/import/ba/ba21476f…json`
  （物理材质，实际由 internal bundle 提供）与 `assets/main/import/6f/6f01cf7f…@b47c0.json`
  （环境贴图，实际由 resources bundle 提供）。浏览器实测 0 个 4xx/5xx。
- **版本耦合**：所有规则基于 release `c7d373c6251e64283281b7f23548cedf3597badf`（0.16.31）。上游一旦换 release
  需同步更新 `sync.mjs`/`build-local.mjs` 的 `BASE`；若未来 `config.versions.import/native` 非空，URL 还需在
  uuid 后追加 `.ver`，当前两者均为空数组。
- **验证范围**：已实测主菜单→第 1 关；其余关卡/植物/小游戏的数据文件已全量镜像（依据 config + packs 推导），
  但未逐关人工试玩。音效自动播放依浏览器策略需要一次用户手势（游戏自身已处理）。
- **额外文件**：`site/` 根目录的 `cc.js`、`engine.js`、`settings.json`、`system.bundle.js` 是并行分析留下的
  非必需副本；如需与 manifest 完全一致可删除（删后 `node sync.mjs` 会跳过它们，不会重下）。
