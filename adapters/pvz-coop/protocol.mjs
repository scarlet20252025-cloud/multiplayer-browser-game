// PvZ co-op runtime identifiers. The host browser runs the original JS game as
// the authoritative simulation; the guest browser mirrors structured snapshots.
// This is not a deterministic lockstep runtime and not a video stream.
export const PVZ_RUNTIME = 'pvz-coop';
export const PVZ_SOCKET = '/pvz-coop';
export const PVZ_PROTOCOL = 1;
export const PVZ_ENTRY_FILE = 'index.html';
export const PVZ_LEVELS_FILE = 'levels.json';
export const PVZ_SEATS = 2;
