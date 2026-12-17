# PvZ2 Gardendless adapter (`pvz2-gardendless`)

Runtime / adapter id: `pvz2-gardendless` · relay socket: `/pvz2-gardendless` ·
protocol: `PVZ2_PROTOCOL = 1` · seats: 2 (host seat 0 + guest seat 1).

| File | Purpose |
| --- | --- |
| `protocol.mjs` | Shared runtime constants (`PVZ2_RUNTIME`, `PVZ2_SOCKET`, `PVZ2_PROTOCOL`, `PVZ2_ENTRY_FILE`, `PVZ2_LEVELS_FILE`, `PVZ2_SEATS`). |
| `web/levels.json` | Lobby level entries. `id` is the numeric index the lobby sends as `level=`; `name` is the in-game level id: `0 → egypt1`, `1 → egypt2`, `2 → egypt3` (`古埃及 第 1/2/3 天`). `coop.js` maps both the index and the name. |
| `web/coop.js` | In-page ES module adapter (injected by the provision script before `</body>`): same-origin WebSocket to `/pvz2-gardendless?token=<#token>&seat=&room=`, auto-enters the level, host-authoritative snapshots, guest mirror/intents, HUD (`#coop-hud`, `#pvz2-return-lobby`), `window.__coop` API. Protocol and gaps are documented in `local/pvz2-gardendless/REPORT-COOP.md`. |

## Page / transport contract

- Lobby page URL: `/pvz2-gardendless/index.html?room=<room>&game=pvz2-gardendless&level=<0|1|2>&seat=<0|1>&names=A|B#token=<48hex>`.
- Token only travels in the URL fragment; the page reads it and opens the
  same-origin WebSocket `/pvz2-gardendless?token=<48hex>` (extra `seat`/`room`
  query parameters are informational).
- The relay (`server/pvz2-match.mjs`) pairs the two seats and forwards text
  JSON / binary frames without parsing game state; it adds `peer-joined`,
  `peer-left`, `session-closed` control frames and owns heartbeat, rate limit,
  backpressure and reconnect replacement.
- Private package layout (`local/private-games/pvz2-gardendless/`): the
  static mirror under `local/pvz2-gardendless/site` + `coop.js` + `levels.json`
  + `cover.webp` + `build-manifest.json`; assembled by
  `scripts/provision-pvz2-gardendless.mjs` (default full copy, `--sync` for
  incremental updates).

## Local checks

```bash
node scripts/provision-pvz2-gardendless.mjs --sync
node local/pvz2-gardendless/dev/static-check.mjs
node scripts/verify-pvz2-gardendless-room.mjs --port 19643   # local lobby
node scripts/verify-pvz2-gardendless-room.mjs --origin http://<host>:<port>/
node local/pvz2-gardendless/dev/platform-smoke.mjs --port 19633   # stub-coop platform smoke
```

Reports: `local/pvz2-gardendless/REPORT-INTEGRATION.md` (design),
`REPORT-INTEGRATION-IMPL.md` (platform implementation),
`REPORT-COOP.md` (in-page co-op protocol/implementation).
