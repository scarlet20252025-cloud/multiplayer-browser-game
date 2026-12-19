import { chromium } from 'playwright';
const browser = await chromium.launch({ headless: true, args: ['--no-proxy-server', '--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
const page = await ctx.newPage();
const logs = []; page.on('console', m => { if (logs.length < 40) logs.push(m.type() + ': ' + m.text().slice(0, 200)); });
page.on('pageerror', e => logs.push('PAGEERROR: ' + String(e).slice(0, 300)));
const url = 'http://127.0.0.1:8124/';
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForFunction(() => window.cc && cc.director && cc.director.getScene && cc.director.getScene(), null, { timeout: 60000 });
await page.waitForTimeout(5000);
await page.mouse.click(1044, 124).catch(() => { });
await page.waitForTimeout(500);
const names = ['LnC', 'Lane', 'Character', 'Plant', 'Zombie', 'Zombies', 'KeyListener', 'UI', 'Cards', 'SunCount', 'PlantFoodCount', 'FrontYard', 'Sunflower', 'Droppings', 'dropping', 'sun', 'Projectiles', 'ProjectileManager', 'LawnMower', 'CardUIUpper', 'Mouse', 'CardFeature', 'CardSelectAlmanac', 'NodePools', 'PlayerProperties', 'SettingWindow'];
const exps = await page.evaluate(async (names) => {
  const out = {};
  for (const n of names) {
    try { const m = await System.import('chunks:///_virtual/' + n + '.ts'); out[n] = Object.keys(m); }
    catch (e) { out[n] = 'ERR ' + e.message; }
  }
  return out;
}, names);
console.log('EXPORTS=' + JSON.stringify(exps));
await browser.close();
