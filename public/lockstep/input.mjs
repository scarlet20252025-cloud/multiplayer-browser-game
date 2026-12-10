// Track physical keys separately: WASD and arrows can share a logical bit.
// Releasing one alias must not release another physical key that is still held.
export function createKeyState() {
  const held = new Map();
  const mask = () => [...held.values()].reduce((value, bit) => value | bit, 0);
  return {
    press(code, bit) { held.set(code, bit); return mask(); },
    release(code) { held.delete(code); return mask(); },
    clear() { held.clear(); return 0; },
  };
}
