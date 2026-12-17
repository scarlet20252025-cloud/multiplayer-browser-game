// PvZ2 Gardendless runtime identifiers. Both seats run the full static Cocos
// build; the host browser is the authoritative simulation (in-page adapter
// adapters/pvz2-gardendless/web/coop.js) and the guest mirrors structured
// frames through the two-seat relay server/pvz2-match.mjs.
export const PVZ2_RUNTIME = 'pvz2-gardendless';
export const PVZ2_SOCKET = '/pvz2-gardendless';
export const PVZ2_PROTOCOL = 1;
export const PVZ2_ENTRY_FILE = 'index.html';
export const PVZ2_LEVELS_FILE = 'levels.json';
export const PVZ2_SEATS = 2;
