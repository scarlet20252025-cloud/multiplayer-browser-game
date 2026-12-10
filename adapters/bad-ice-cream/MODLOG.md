# Bad Ice Cream render investigation — 2026-12-10

The fixed private input is the original SWF SHA-256
`9964f4cad10d7c891aba158c2cd231d300660d8fafb129704740c68b2f21a81f`.
Complete decompilation and generated import trees remain ignored in `local/`.

## Slow vector sprite raster candidate

`cache-sprites.py` changes only the slow branch of `Renderable.render`. The
original branch draws a MovieClip into Level's opaque bitmap, interleaved with
CPU `copyPixels`. This causes repeated synchronous GPU-to-CPU transfers.

The candidate records a bounded 8 MiB raster cache keyed by the current root
class and full visible timeline tree: MovieClip frame, visibility, child
matrices, color transforms and descendant order. It draws each new visual tree
once into a private transparent bitmap and uses the original source-over
`copyPixels` to stamp later occurrences. All original updates, frame scripts,
game object lifetimes, input, tile invalidation and collision execute unchanged.
Unknown display nodes, bitmaps, text, masks, filters, non-normal blend modes,
nonintegral destinations, large bounds and excessive tree depth use the original
draw path. Added view fields are not part of the original private inspectors.
Eviction disposes only these view-owned images and invokes no original update or
random function.

Audit of the complete fixed private export found no `graphics` mutations in
Renderable subclasses or `BadIcecream_fla` timeline scripts. The only such
mutations are `com/nitrome/game/TextComponent.as` tooltip background construction.
The only text mutations in the game namespace are `ScoreTimeIndicator` fields;
TextField nodes are rejected by the cache. No original runtime assignments to
mask/filter/blend mode were found. Direct `renderExtra`/`renderExtra2`, partial
alpha shadows, and BreakerEnemy's extra drawing retain their original paths.
This audit applies to this exact source input; it is not a general arbitrary
Flash display-tree cache.

The first experimental variant encountered a null visual metadata field under
Ruffle. It was rejected. The selected independent `sprites-v6b` rebuild adds
null-safe fallback and uses the unchanged bcaf host with responsive input.
Its selected original SHA-256 is
`022e0f7c899708c3ddaf72e0f7bef2451fb8b2c0dcd79b4b580043d74227c975`.
The earlier 6afa hash belongs only to the rejected first variant, not v6b.

Premultiplied-alpha rounding differs by 1/255 in a limited translucent area
at native level 24/frame 30: 346 pixels, bounds `(241,297)-(309,335)`. Native
level 2/frame 0–360 is byte-exact for both semantic state and PNGs. Further
acceptance uses an explicitly bounded maximum channel delta of 1/255 (never
silently increased). The completed extended test runs native levels 2 and 24
for 360 input-only frames each: all 26 full semantic snapshots match byte for
byte; 24 PNGs match byte for byte. The only additional rounding difference is
level 24/frame 300: 1,231 pixels, RGB max 1/255, final alpha identical. All other
checkpoints are PNG-exact. All 40 native maps additionally passed startup and
35 real movement/skill frames without native errors. This does not certify
40 natural victories. Real mixed-browser campaign/result/recovery validation
is a separate release acceptance. Do not call tolerant PNG comparison exact.

The frozen 16-file package is
`local/private-games/bad-ice-cream-sprites-022e0f7c899708c3ddaf`;
`local/evidence/badice-sprites-022e-package-manifest.json` records every file
hash. Extended evidence is `badice-sprites-v6b-tolerant-ab.json`; map-boot
evidence is `badice-level-boots.json`. The comparison helper now records selected
host/original identities before execution and rejects changes during future QA.

## Rejected combinations and serialization probe

The independent `--floor-cache --gpu-blit --responsive --baseline-host` build
removed readbacks but yielded no stable median step improvement. It is not the
sprite candidate and must not be substituted for it.

A separate host in `local/tmp/badice-inline-host` inlined primitive slot values
instead of recursively dispatching them. It retained full state strings but
did not show a reliable enough checkpoint improvement in the loaded test
environment, and was not adopted. `NetplayHost.as` remains unchanged.
