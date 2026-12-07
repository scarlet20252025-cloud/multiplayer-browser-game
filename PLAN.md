# Multiplegame 完整本地验收与发布计划

## Goal
完成当前工程可证实范围内的 Shanyi 物理、门与九款游戏运行验收，运行本地全量检查；部署前核对 PCSERVER `D:\GameLobby` 的活动 release、回滚版本、Windows 任务和 FRP 映射，完成发布与线上关键路径验收。WorkBuddy 正文若仍不可取得，必须记录为证据限制。

## Deployment boundary
- 当前工作区无 `.git`，且 `local/pcserver-deploy-bubble.ps1` 是旧的 bubble 专用脚本，不能直接使用。
- **2026-12-01 线 C 只读核对（`local/tmp/deploy-reconcile.md`）**：部署主机是别名 `pcs`（10.13.24.1，hostname PCserver）；`XT-20250409GXPM` 是另一台机器（10.113.66.1，正确 SSH 别名 `xt`），从来不是部署主机，历史“无 D:\GameLobby”报告属实但属主机误认。活动 release `20261201-multiplegame-lobby-visual-0335`，回滚 `20261130-multiplegame-ruffle-wasm-fix-1245`；GameLobby-Lan/Public Running，Actions 指向 `releases\0335\Run-GlortonLobby.ps1`。三张大厅 PNG 与两个 nightly wasm 均在位，allowlist 正则匹配闭环。
- **2026-12-02 已发布并激活 `20261202-multiplegame-shanyi-audit-2146`**（回滚 `20261201-multiplegame-lobby-visual-0335`）：ZIP 7,644,332 bytes、SHA-256 `2EC73DC139E5B029BA4BBD5D5EAD1008258FA094AF622ECD6D6E507516A3F593`；staging 哈希/关键文件/`node --check` 通过（appFiles=529），激活后两任务 Running 且 Actions 指向 2146。Loopback 与公网单次冒烟均 200（`/`、`/api/games`、`/shanyi/index.html`、`/__lobby__/lobby.mjs`、三张 PNG、Ruffle wasm）。发布内容为验收脚本+文档级，未改运行时调度。
- 公网单次探测成功：`http://39.108.93.52:10011/` 与 `/api/games` 均 HTTP 200；历史 502 根因是 12/1 01:07–01:12 QUIC handshake 超时致 Frp-worker 退出，04:09 自愈重启。后续部署一律用别名 `pcs`。
- 遗留风险（未变更）：22335/22336 后端未跑致 frpc 零星 local refused（不影响 10011）；两次 work connection pool full 警告待观察；本地 `local/tmp/flag-mascot.png` 与远端 `treasure.png` 同尺寸，素材命名错位以远端为准。
- 当前公网无 TLS/鉴权，只能按可信测试环境发布；若目标要求生产级公网安全，TLS、鉴权和回滚策略必须先补齐。

## Steps

1. **Done for the verified scope (remaining Shanyi evidence recorded)**. Level1 ordinary run, single jump, flat-floor braking, post-landing braking, and FireMan collision-free airborne release (frames 20-29) each have a fixture and residual output. The FireMan double-jump probe correctly records the locked capability boundary; fasting, IceMan flight, landing collision impulse, and other collision branches remain unverified. Room/client cadence was unchanged.
2. **Done (transition + wing double-jump); doors reclassified as absent**. `goto-teleport` dual-seat trace moves both Hero bodies into `GotoArea#__id21_`; `haveHeros=true`, `delayTime` counts 50→0, page becomes `Level2` (`transitionReached=true`). In Level2, IceMan picks up `RedFlashWing (955,209.5)` (object disappears) and a second `ArrowUp` mid-fall flips `vy` from `+1.2` to `-0.8` — double jump verified. A `__setProp_` audit of `core_4_abc.swf` (266 records, Level1–Level14) finds no `fireDoor`/`iceDoor` instance; the version completes via the `GotoArea` chain, so "open the door" is not an applicable acceptance item. Normal Level1 walking is geometrically closed for single-jump input (line B, `local/tmp/level1-walkability.md`): the jump channel is sealed by runtime ba2+MapBox, the upper route needs >139.8px rise vs 62.4px jump, and the right route is blocked by a crate plus 66–86px steps and a 286px groundless band. Reaching GotoArea by normal play requires double-jump or wing flight, neither available in Level1. Crucially the blocking objects are runtime-created and absent from the static display tree, and `bound1` is an invisible full-level rect that must NOT become a sim solid. Reports: `local/tmp/shanyi-launcher/artifacts/level1-goto-teleport.json`.
3. **Done for local staging scope; public gameplay remains separate**. Forest, Light, Ice and Crystal each pass the real authority + two Chromium frozen-viewer suite in `local/tmp/temple-research-root`. Reports use `originalPackageBaseline=false` and `publicDeploymentVerified=false`; they prove shared-resource staging and the authority/viewer adapter, not deployed public game paths. The suite now parameterizes temple id and skips only route checks that cannot be inferred safely for a specific level.
4. **Done for current local code (2026-12-01)**. JavaScript `315/315` passed after the Forest restart fix, Python `24 tests (1 skipped)`, UTF-8 scan `326` text files, and `verify-network.mjs` `8/8`; Tank Trouble and public BVN33 dual-seat gameplay were also reverified.
5. **Done for 1128 release; residual acceptance remains**. PCSERVER activated `20261130-multiplegame-glorton-local-1128`; rollback is `20261130-multiplegame-glorton-local-0815`. LAN/Public scheduled actions point to the new runner and are Running. Code and runtime bundles were hash-checked before staging. Independent public routes for the lobby, Glorton shell, patched runtime and same-origin PyGBag repository return 200.
6. **Done for Glorton cold-cache self-hosted gameplay and renderer stall recovery**. Public two-seat verification passed with `githubGameResourceRequests=[0,0]`, 16 common checkpoints, recovery tick 364, rejoin catch-up tick 402, zero desync, all inputs and refresh recovery. With `GLORTON_VERIFY_STALL=1`, the simulated renderer suspension also recovered (RTT `[21,531]ms`, render `[5,6]ms`). The separate provider-only publisher archive/source path remains unavailable and is not used by the deployed APK path.

7. **Done (Bomb-It local gameplay scope)**. `scripts/verify-bomb-it-room.mjs --test-setup --test-reconnect` passes after syncing `randomSeed` into `local/bomb-it-preview` and fixing the responsive width and recovery assertions. Evidence: 2 players, `FashionShop/kill`, `displayedWidth=670`, about 40 FPS before the final run, `resume frame 196`, 8 matching checkpoints, `confirmedFrame=180`, cached reentry, exit code 0. The final-0620 package was rebuilt and independently staged/activated after this change.
8. **Done for local and public BVN gameplay**. The locked candidate plus sidecar passes a same-origin two-Chromium run, and the deployed proxy passes repeated public two-Chromium runs through `/bvn33/`: both clients reach character selection, fight on `xianshi`, change both HP values, use two `/bvn33/socket` connections, and report no page errors. `/bvn33/index.html` is not a valid entry. Shanyi doors and unlocked capability branches remain open.
9. **Done for production APK path; provider-only importer separate**. Production host maps relative package-index paths into the local PyGBag repository; `cpythonrc.py` sets the index before cache initialization, and `pythons.js` safely checks mobile capability. Public cold-cache two-seat verification reports zero GitHub game-resource requests. The optional provider-only importer still lacks its full publisher archive and is not exposed by production.
10. **Done for deployed Shanyi entry smoke; full feature acceptance remains open**. On the active `20261130-multiplegame-ruffle-wasm-fix-1245` release, two authenticated Chromium seats entered `/shanyi/index.html`, mirrored `MainPage`→`IntroPage`→`Level1`, and P1 D moved FireMan from x=65 to x=82.6. Ruffle nightly WASM, wrapper, and core SWF returned 200; see `local/tmp/public-shanyi-dual-report.json`. This proves the public runtime/input path only; a canceled WASM request was logged despite successful resource response and gameplay. Doors, IceMan wing unlock/flight, fasting and other collision branches remain open.

## Historical pre-2325 snapshot (superseded)
- Before the 2026-11-30 deployment, the repository recorded JavaScript `311/311` and UTF-8 `322` files; the current run above is `312/312` and 323 files.
- Public release at that earlier point was `20261129-multiplegame-full-2130`, rollback `20261128-glorton-cover`; it was superseded by 2325.
- WorkBuddy share fetch returned only the title, not the conversation body. Public service is HTTP without TLS/authentication and remains a trusted test environment.

## 2026-12-01 并行续作（子智能体三线）

复杂步骤拆给互不依赖的子智能体，主会话只收结论与跑门禁：

- **线 A（Shanyi 关卡链+飞行）**：扩展 `verify-shanyi-mirror.mjs` 为 `level-chain`，从 Level1 逐关切到 Level14/AllPassPage，收集每关对象清单；找第二枚 `type=ice` 冰翼并实测 `girlCanFly` 飞行。产物 `local/tmp/shanyi-level-chain-report.json`。只改该脚本与 local/tmp。
- **线 B（Level1 几何可达性）**：只读 `local/rea/level1-twips.json`+`shapes.json`，判定 GotoArea 正常走位可达/封闭/需能力，给出候选路线坐标与原生 sim solids 建议。产物 `local/tmp/level1-walkability.md`。
- **线 C（部署现场核对）**：只读 SSH 核对 pcs 与 XT-20250409GXPM 是否同主机、活动 release/回滚、任务动作、端口、FRP；公网仅单次探测，失败即停。产物 `local/tmp/deploy-reconcile.md`。

验收口径：线 A 以每关 `transitionReached` 与飞行 vy 轨迹为准；线 B 以解析几何坐标表为准；线 C 以 hostname+任务动作+单次公网状态为准。三线均不写公网、不改产品 cadence。

## 2026-12-02 子智能体续作（G/H）：正常链到 L5、Boss 击杀、飞行口径降级

- **正常链贯通 L1→L5**（全程 `usedSetCurrentLevel=false`）：G2 在普通玩法下把 Level4 `FatRabbitBoss` 打到 `blood 10→0`（10 击、106.7s、按钮压下 11 次），`ga10 jihuo=true`，自然转场 Level5；两席 laser 阶段全程 3/3。
- **三处修法已验证**：Level2 高空走廊（y=100 定高横移 + 垂直落入，5 次 L2→L3 全过）；FireMan 停 (1334,748) 不进 Trigger（(1500,748) 是虚空）；**镜像页 peerPage 也会弹 Dialogue2，必须两页都点**（否则 peer paused、IceMan 冻结在 Trigger 中心被近身帧连扣 3 血）。
- **Level5 仍未存活**。致死源已查清：13–14 个 `DroppingArrowBee/DroppingBombBee`（y≈29，`ai=findHero`，横移越过英雄 x 时掉落），血线渐进 3→2→1→0；原地站约 47.7s 才 `UpLoadScorePage`，**不是“2 秒速死”**。失败两轮 38s/75s，命中点全落在方波折返端点（x=108/168/221/228/292）；且两席进关仅 2/3 与 1/3 血（Boss 收尾挨打），血包可补但扛不住 3–4 次命中。
- **Level6 第二枚翼与 `girlCanFly`** 仅在诊断入口确认（`usedSetCurrentLevel=true`，已标注）：`local=(622.8,286.95)`，拾取后 `girlCanDoubleJump=true`、`girlCanFly=true`。
- **飞行口径降级（线 H 独立复跑）**：严格“起跳→松开→再按上键长按”两轮 **0/2**（地面起跳 vy 峰值≈2.4，抓不到空中 >2.5 窗口）；`lift-fall`（人为抬升后落体）1/1 成立（12 个 `|vy|≤0.3`、`landed=false`、y 稳定 141.5）。故悬停机制存在，但正常输入下**未稳定复现**；线 H 两次运行进程均 exit 0，无 `Target crashed`。
- 证据修订：线 F 曾把 `lift-fall` 计为飞行、并因进程异常退出未发总结；这些已按 H 的口径更正。
- 下一步（若继续）：诊断入口调出连续 2 次 91s 存活的走法（事件驱动换向、避免端点停留、bee x 前馈、两席拉开 x），再用一次正常链确认；Level6 用“高处自然走落 + 按住上键”测飞行 2 轮。

## Planned Files
- `tests/fixtures/shanyi-level1-d-trace.json`
- `tests/fixtures/shanyi-level1-jump-trace.json`
- `tests/fixtures/shanyi-level1-brake-trace.json`
- `tests/shanyi-native-sim.test.mjs`
- `adapters/shanyi-native/sim.mjs`
- `data/shanyi/hero.json`, `PROGRESS.md`, `TASKS.md`, `BLOCKERS.md`, `MODLOG.md`

## Steps
1. **Done**. Freeze a minimal trace fixture for Level1 FireMan frames 1-14; retain the full 46-sample run in `local/tmp`. Record requested D frame 2, release frame 38, and observed motion onset frame 4. Check: PowerShell `ConvertFrom-Json` asserted 14 samples, fit-window y=178.35, and all three input boundaries; passed.
2. **Done (red baseline)**. Added a replay regression over the fixture while preserving 60Hz native ticks and mapping two ticks to one Level1 frame. The original accelerating model failed 7/8; best was input offset 3, alignment -1, x MAE 15.158 px, max 42.05 px, mean velocity error 99.418 px/s. This confirmed model mismatch.
3. **Done (ordinary run)**. `stepHero` assigns the measured run velocity directly while a direction key is held. The fitted native speed is 132.211447 px/s, with two 60Hz ticks per Level1 frame. The observed motion-onset frame resolves the constant-speed offset ambiguity: input offset 2, sample alignment 0, x MAE 0.022099 px, max residual 0.049338 px, mean vx residual 1.45e-7 px/s. Focused suite at that stage: 8/8. Gravity and jump were provisional at this step; single jump and flat-floor ground braking are calibrated in later steps.
4. **Done**. Updated `hero.json`, `PROGRESS.md`, `TASKS.md`, `BLOCKERS.md`, `MODLOG.md`, and this plan to separate source values, runtime measurements, fitted values, and remaining scope.
6. **Done (single jump)**. Added `tests/fixtures/shanyi-level1-jump-trace.json` from the 45-frame Ruffle `ENTER_FRAME` report: W requested at frame 2, release observed at frame 5, motion starts at frame 4, initial `vy=-2.8`, apex `y=115.35` at frames 17-18, ground contact at frame 32. The provisional model initially failed with input offset 2/alignment -1, y MAE 25.274 px, max 59.4 px, mean vy error 119.05 px/s. Fitting the native 60Hz model produced `gravity=540 px/s²` and `jumpSpeed=267.75 px/s`; final best input offset 2/alignment 0, y MAE 1.05 px, max 2.10 px, mean vy error 1.448 px/s. Focused suite: 9/9. These are effective native fit values and do not replace source `gravityY=4` or `jump velocity=-2.8`.
8. **Done (ground braking)**. Added a short flat-floor D trace with 7 observed held source frames and 10 release samples. Source `Hero.as` subtracts 1 world velocity unit per source step while grounded and `|vx|>=1`; the low-speed decay of about `0.0309839` units/source step is measured from Level1 contact behavior. Native fit uses a 90 px/s high-speed drop per 0.05s source step and `83.656436 px/s²` low-speed friction. Replaying from the observed pre-brake state gives x MAE `0.105505px`, max `0.203080px`, mean vx residual `1.82e-8px/s`. Focused suite: 10/10. This does not calibrate air braking or other floor materials.
9. **Done (post-landing ground braking)**. Added a real Level1 W+D trace: FireMan lands on the elevated surface at `y=157.35` on frame 37, then D is released and frames 38-43 are replayed from the observed landing state. The existing two-stage brake fit reproduces the tail with x MAE 0.04966 px, max 0.12281 px, and mean vx residual 1.14e-8 px/s. This does not fit the collision impulse at the landing frame or air braking.
10. **Done (final verified scope)**. Focused simulation, native-room, full JavaScript, Python, UTF-8, Tank Trouble browser, and public network gates pass. Release activation and online smoke checks pass. Double jump beyond the initial capability boundary, air braking, fasting, IceMan flight, collision behavior, doors, and WorkBuddy body retrieval remain open.

## Review Notes
- The ordinary Level1 source path uses `World.step()` on ENTER_FRAME with `timeStep=0.05` and `stage.frameRate=30`. A slow/transition branch can use `0.02` and 15 fps; it is outside this calibration.
- Browser keydown reaches the SWF through relay, so requested input at frame 2 is not the same as observed motion onset at frame 4.
- The trace samples on ENTER_FRAME; compare adjacent-frame alignments before interpreting residuals.
- The ordinary run trace supports scale and stable rightward movement; the short brake trace covers only the flat-floor release segment and does not calibrate air braking or other surfaces.
- Server/client cadence changes can affect native multiplayer behavior. They are a separate local-only integration step, never a public deployment without separate user authorization.
- 2026-12-01 lobby visual follow-up: reference girl replacement, flag mascot, treasure, yellow selected-network check, and idle motion are locally verified at desktop/mobile sizes; static host PNG allowlist test is 9/9 and two-browser lobby E2E passed. This change is not yet deployed. Re-run the full gates and verify actual PCSERVER active release/rollback/tasks before packaging or activation.
