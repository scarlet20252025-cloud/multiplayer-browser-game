# Ruffle runtime and Firefox GPU probes — 2026-12-10

Decision: do not adopt a runtime upgrade or a WebGL power-preference change as the current Bad Ice Cream stutter fix. The short isolated experiments did not bring native stepping close to the 30 Hz / 33.33 ms budget. No active/private candidate package, application file, dependency lockfile, registry setting or normal browser profile was modified.

## Current official releases and relevant changes

On 2026-12-10 npm reports `@ruffle-rs/ruffle` stable `0.8.0` and nightly `0.9.0-nightly.2026.12.10`. The official [0.8.0 release](https://github.com/ruffle-rs/ruffle/releases/tag/v0.8.0) includes a [wgpu performance refactor](https://github.com/ruffle-rs/ruffle/pull/24947) and [AVM2 dead-store elimination](https://github.com/ruffle-rs/ruffle/pull/25035). These are relevant reasons to investigate, rather than proof that the games become fast.

The DSE pass introduced a large-method freeze regression; the [guard added on December 5](https://github.com/ruffle-rs/ruffle/pull/25488) is present in current nightly but postdates stable 0.8.0. This matters for decompiled games with large methods. No nightly gameplay benchmark was run in this task.

The upstream [CPU/GPU copyPixels transfer issue](https://github.com/ruffle-rs/ruffle/issues/23832) is still open. Its December 4 follow-up reports that an experimental GPU-copy modification did not improve that author's game. Local review of the official `operations.rs` at v0.7.1, v0.8.0 and nightly-2026-12-10 confirms `copy_pixels` still uses `copy_on_cpu` in each version. The newer renderer is not a demonstrated elimination of the readback bottleneck.

Both runtime archives were downloaded only into `local/runtime-candidates/`, with their registry SHA-512 integrity verified and SHA-256 recorded in `download-integrities.json`. The 0.8.0 archive SHA-256 is `33e36db218a69723bf9263ccaddcabf2a8cf59d4634e28fa89a60d6969357363`; nightly is `51dd8ec9872af74d55820de658385bc0aaec7a2579f8eec08614c0880d446521`.

## Isolated stable 0.8.0 experiment

After root released CPU resources, one Firefox instance ran 60 real native frames. Its HTTP test host mapped only `/runtime/*` to the independently downloaded 0.8.0 files. All game files remained the exact responsive candidate: `host-bcaf634579e9b760175a.swf` and `original-58d145f9dfa93ff5bda9.swf`. A 60-second watchdog protected startup. The browser and host were closed after the test.

Ruffle confirmed 0.8.0, WASM extensions enabled, renderer `wgpu-webgl`. Boot took ten controlled ticks. Checkpoint hashes at frames 30 and 60 matched the previous 0.7.1 measurements exactly: `c495e8e6`, `24785f5d`.

| Same frame interval | Previous 0.7.1 Firefox headless | Candidate 0.8.0 Firefox headless |
| --- | ---: | ---: |
| total step, frames 1–60 | 59.82 ms mean | 58.57 ms mean |
| checkpoint at frame 30 | 228 ms | 207 ms |
| checkpoint at frame 60 | 222 ms | 219 ms |

This is approximately 2.1% better total step time, within the range of normal local variation, and still about 17 frames per second in this heavy simulation/render path. The 0.8.0 advance-only mean was 58.33 ms; full state callback mean 213.6 ms. Native semantic equality for these two checkpoints does not prove compatibility through all levels, input histories or results. This 60-frame probe kept the original profile's zero-input first interval; it is not a new control acceptance test.

An earlier informal comparison used the old 120-frame mean, which includes subsequent movement, and suggested about 9% improvement. That comparison was not like-for-like; the same-60-frame values above supersede it.

Evidence: `badice-profile-firefox-runtime-0-8-0.json`.

## Isolated high-performance GPU request on 0.7.1

Mozilla documents [`webgl.sanitize-unmasked-renderer`](https://bugzilla.mozilla.org/show_bug.cgi?id=1730846), whose normal privacy behavior can substitute a GPU-family model string. In this single temporary Playwright Firefox profile only, the known pref was set false. A request wrapper before Ruffle changed only the WebGL2 context's `powerPreference` to `high-performance`, preserving the other supplied context attributes. No browser-global or OS GPU setting was touched.

The actual Ruffle context reported:

`ANGLE (NVIDIA, NVIDIA GeForce RTX 4050 Laptop GPU Direct3D11 vs_5_0 ps_5_0, D3D11-32.0.16.1742)`

Its returned attributes confirmed `powerPreference: high-performance`. The previous GTX 980 string was sanitized and must not be treated as a hardware inventory result.

The same 60-frame probe produced 73.93 ms mean native advance and 265.2 ms mean full state. GPU readback remained active: 555 `getBufferSubData` calls, 1,194 ms total. The experiment did not improve performance; it also does not establish a reliable regression because these are short samples at different times. It provides no evidence that accidental iGPU selection is the cause or that a page-level high-performance request fixes the remaining stutter. Both checkpoint hashes still matched the prior native state.

Evidence: `badice-profile-firefox-runtime-0-7-1-highperf-gpu.json`.

## Packaging and future acceptance requirements

0.8.0 switched self-hosted bundling to esbuild. Its runtime files include `ruffle.js`, `ruffle_web_bg.QDRSAAAZ.wasm` and `ruffle_web-wasm_mvp_bg.UMWKJ7EM.wasm`; they no longer match the old provisioning filter for `core.ruffle.<hex>.js` / `<hex>.wasm`. A future upgrade therefore needs explicit complete runtime packaging and cache isolation, in addition to full cross-browser deterministic replay and all-level acceptance. Merely changing the npm dependency would produce incomplete packages with the current old filter.

The independent probe script is `local/tmp/profile-badice-ruffle-candidate.mjs`, port 19515. Its runtime mapping, optional temporary GPU-pref/context test and watchdog exist only in that analysis script. No production adoption is recommended from the present evidence.
