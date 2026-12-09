// Authored fixture tests for the private research host, not original-game runtime verification.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, readFile, rm, symlink, writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {startHtml5ResearchHost} from '../scripts/html5-research-host.mjs';

const anchor = '(o = new h.Game(m)),';
const original = Buffer.from(`// Authored fixture; intentionally not a real game.\r\nconst h = {Game:function(){}}; const m = {}; let o;\r\n${anchor} void 0;\r\n`);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
async function fixture(t) {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'html5-host-test-'));
  const root = path.join(temporary,'game');
  await mkdir(path.join(root,'js'),{recursive:true});
  await mkdir(path.join(root,'bower_components/requirejs'),{recursive:true});
  await writeFile(path.join(root,'js/game.js'),original);
  await writeFile(path.join(root,'bower_components/requirejs/require.js'),'// Authored loader fixture.\n');
  let app;
  t.after(async () => { await app?.close(); await rm(temporary,{recursive:true,force:true}); });
  return {root, temporary, start:async () => (app = await startHtml5ResearchHost({root,script:'js/game.js'}))};
}
function request(url, pathname, extra = {}) {
  return new Promise((resolve,reject) => {
    const origin = new URL(url);
    const req = http.request({hostname:origin.hostname,port:origin.port,path:pathname,...extra},res => {
      const chunks=[]; res.on('data',chunk => chunks.push(chunk));
      res.on('end',() => resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(chunks)}));
    });
    req.on('error',reject);req.end();
  });
}

test('HTML5 host: exposes one existing instance only in responses and preserves original bytes',async t => {
  const f = await fixture(t), app = await f.start();
  assert.match(app.url,/^http:\/\/127\.0\.0\.1:\d+$/);
  const page = await request(app.url,'/');
  assert.equal(page.status,200);
  const html = page.body.toString();
  for (const id of ['root','container','hammer','debug-fps']) assert.ok(html.includes(`id="${id}"`));
  assert.match(html,/非原包基准/);
  assert.match(html,/data-main="\/js\/game.js"/);
  assert.doesNotMatch(html,/multiplayer\.js|cloudflare|analytics|https:\/\//i);
  const source = await request(app.url,'/js/game.js?cache=1');
  assert.equal(source.status,200);
  assert.equal(source.body.toString(),original.toString().replace(anchor,'(o = window.__game = new h.Game(m)),'));
  assert.deepEqual(await readFile(path.join(f.root,'js/game.js')),original);
  assert.equal(app.sourceSha256,sha(original)); assert.equal(app.servedSha256,sha(source.body));
  assert.equal(app.sourceBytes,original.length);
  const manifest = JSON.parse((await request(app.url,'/__research__/manifest')).body);
  assert.equal(manifest.originalPackageBaseline,false);assert.equal(manifest.sourceSha256,sha(original));
  assert.ok(!JSON.stringify(manifest).includes(f.root));
  const head = await request(app.url,'/js/game.js',{method:'HEAD'});
  assert.equal(head.status,200);assert.equal(head.body.length,0);
  assert.equal(Number(head.headers['content-length']),source.body.length);
});

test('HTML5 host: maps Glorton package-index paths to the local PyGBag repo',async t => {
  const f=await fixture(t);
  const localRoot=path.join(f.temporary,'glorton');
  const wheel=Buffer.from('wheel-fixture');
  await mkdir(path.join(localRoot,'pygbag-runtime/archives/repo/cp312'),{recursive:true});
  await writeFile(path.join(localRoot,'pygbag-runtime/archives/repo/cp312/demo.whl'),wheel);
  let app;
  t.after(async()=>{await app?.close();await rm(f.temporary,{recursive:true,force:true});});
  app=await startHtml5ResearchHost({root:f.root,port:0,
    games:[{id:'forest',script:'js/game.js',requireScript:'bower_components/requirejs/require.js',entryPath:'/forest/index.html'}],
    lobbyWsUrl:'ws://127.0.0.1:1234/lobby',glortonLocalWebRoot:localRoot});

  const response=await request(app.url,'/glorton-local/cp312/demo.whl');
  assert.equal(response.status,200);
  assert.deepEqual(response.body,wheel);
  assert.match(response.headers['content-type'],/application\/octet-stream/);
  assert.equal((await request(app.url,'/glorton-local/cp312/missing.whl')).status,404);
  assert.equal((await request(app.url,'/glorton-online/provider-loader.mjs')).status,404);
});


test('HTML5 host: refuses missing inputs and ambiguous instance anchors before listening',async t => {
  const f = await fixture(t);
  await assert.rejects(startHtml5ResearchHost({}),{code:'HTML5_ROOT_REQUIRED'});
  await assert.rejects(startHtml5ResearchHost({root:f.root,script:'js/missing.js'}),{code:'HTML5_SOURCE_NOT_FOUND'});
  for (const text of ['// no instance\n',`${anchor} void 0;\n${anchor} void 0;`]) {
    await writeFile(path.join(f.root,'js/game.js'),text);
    await assert.rejects(startHtml5ResearchHost({root:f.root,script:'js/game.js'}),{code:'HTML5_INSTANCE_ANCHOR_COUNT'});
    assert.equal(await readFile(path.join(f.root,'js/game.js'),'utf8'),text);
  }
  await writeFile(path.join(f.root,'js/game.js'),original);
  await rm(path.join(f.root,'bower_components/requirejs/require.js'));
  await assert.rejects(startHtml5ResearchHost({root:f.root,script:'js/game.js'}),{code:'HTML5_REQUIREJS_NOT_FOUND'});
});

test('HTML5 host: denies traversal, hidden resources, arbitrary HTML and non-loopback Host',async t => {
  const f = await fixture(t);
  await writeFile(path.join(f.temporary,'outside.json'),'"private"');
  await writeFile(path.join(f.root,'.secret.json'),'"secret"');
  await writeFile(path.join(f.root,'gameIndex.html'),'<script src="/multiplayer.js"></script>');
  const app = await f.start();
  for (const pathname of ['/../outside.json','/%2e%2e/outside.json','/js/%2e%2e/game.js','/js%2f..%2foutside.json',
    '/js%5cgame.js','/.secret.json','/%252e%252e/outside.json','//other.example/game.js']) {
    assert.equal((await request(app.url,pathname)).status,403,pathname);
  }
  assert.equal((await request(app.url,'/gameIndex.html')).status,404);
  assert.equal((await request(app.url,'/README.md')).status,404);
  assert.equal((await request(app.url,'/%zz')).status,400);
  assert.equal((await request(app.url,'/js/game.js',{headers:{host:'not-loopback.example'}})).status,403);
  assert.equal((await request(app.url,'/',{method:'POST'})).status,405);
  for (const script of ['../game.js','/game.js','js\\game.js','.hidden/game.js','https://example.com/game.js']) {
    await assert.rejects(startHtml5ResearchHost({root:f.root,script}),{code:'HTML5_UNSAFE_PATH'});
  }
});

test('HTML5 host: refuses symlink resources and symlink selected roots',async t => {
  const f = await fixture(t);
  const outside = path.join(f.temporary,'outside'); await mkdir(outside);
  await writeFile(path.join(outside,'secret.json'),'"private"');
  try {
    await symlink(outside,path.join(f.root,'linked'),process.platform === 'win32' ? 'junction' : 'dir');
    await symlink(f.root,path.join(f.temporary,'linked-root'),process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    if (['EPERM','EACCES','ENOSYS'].includes(error.code)) { t.skip('This environment cannot create the test symlinks.'); return; }
    throw error;
  }
  const app = await f.start();
  assert.equal((await request(app.url,'/linked/secret.json')).status,403);
  await assert.rejects(startHtml5ResearchHost({root:path.join(f.temporary,'linked-root'),script:'js/game.js'}),{code:'HTML5_UNSAFE_ROOT'});
});

test('HTML5 host: adapter modules only come from the fixed repository allowlist',async t => {
  const f = await fixture(t);
  await mkdir(path.join(f.root,'adapters/fireboy-html5'),{recursive:true});
  const fake='// game package must never supply trusted adapter code\n';
  await writeFile(path.join(f.root,'adapters/fireboy-html5/jump-analysis.mjs'),fake);
  const app = await f.start();
  assert.equal((await request(app.url,'/adapters/fireboy-html5/not-allowed.mjs')).status,403);
  assert.equal((await request(app.url,'/adapters/elsewhere/module.mjs')).status,403);
  assert.equal((await request(app.url,'/scripts/html5-research-host.mjs')).status,404);
  const response = await request(app.url,'/adapters/fireboy-html5/jump-analysis.mjs');
  const expectedPath = fileURLToPath(new URL('../adapters/fireboy-html5/jump-analysis.mjs',import.meta.url));
  let expected;
  try { expected = await readFile(expectedPath); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (expected) { assert.equal(response.status,200); assert.deepEqual(response.body,expected); }
  else assert.equal(response.status,404);
  assert.notEqual(response.body.toString(),fake);
});


test('Ruffle host: serves hashed core chunks and wasm without opening arbitrary files',async t=>{
  const temporary=await mkdtemp(path.join(os.tmpdir(),'html5-ruffle-host-'));
  const root=path.join(temporary,'games');
  const serveRoot=path.join(temporary,'private');
  const gameDir=path.join(serveRoot,'shanyi');
  const ruffleDir=path.join(temporary,'ruffle');
  await Promise.all([mkdir(root,{recursive:true}),mkdir(gameDir,{recursive:true}),mkdir(ruffleDir,{recursive:true})]);
  await writeFile(path.join(gameDir,'shanyi-host.swf'),'wrapper');
  await writeFile(path.join(gameDir,'core_4_abc.swf'),'game');
  const assets=new Map([
    ['ruffle.js',Buffer.from('ruffle')],
    ['core.ruffle.16d61072ac7fdc4d5013.js',Buffer.from('core-a')],
    ['core.ruffle.994eeef0a471a88cd0e3.js',Buffer.from('core-b')],
    ['172de42e6619eac8f371.wasm',Buffer.from('wasm-a')],
    ['878d548199cddef07035.wasm',Buffer.from('wasm-b')],
  ]);
  await Promise.all([...assets].map(([name,bytes])=>writeFile(path.join(ruffleDir,name),bytes)));
  const game={id:'shanyi',title:'Shanyi',runtime:'flash-ruffle',dir:'shanyi',serveRoot,
    wrapperFile:'shanyi-host.swf',gameFile:'core_4_abc.swf',entryPath:'/shanyi/index.html'};
  let app;
  t.after(async()=>{await app?.close();await rm(temporary,{recursive:true,force:true});});
  app=await startHtml5ResearchHost({root,games:[game],lobbyWsUrl:'ws://127.0.0.1:1234/lobby',ruffleDir});
  for(const [name,bytes] of assets){
    const response=await request(app.url,'/__ruffle__/'+name);
    assert.equal(response.status,200,name);
    assert.deepEqual(response.body,bytes,name);
    if(name.endsWith('.wasm'))assert.equal(response.headers['content-type'],'application/wasm');
  }
  assert.equal((await request(app.url,'/__ruffle__/not-allowed.wasm')).status,404);
  assert.equal((await request(app.url,'/__ruffle__/core.ruffle.not-a-hash.js')).status,404);
  for(const asset of ['girl.png','flag-mascot.png','treasure.png']){
    const response=await request(app.url,'/__lobby__/art/'+asset);
    assert.equal(response.status,200,asset);
    assert.equal(response.headers['content-type'],'image/png',asset);
    assert.ok(response.body.length>10_000,asset);
  }
  assert.equal((await request(app.url,'/__lobby__/art/not-allowed.png')).status,404);
});


test('Ruffle host: serves nightly wasm filenames without opening arbitrary files',async t=>{
  const temporary=await mkdtemp(path.join(os.tmpdir(),'html5-nightly-ruffle-host-'));
  const root=path.join(temporary,'games');
  const serveRoot=path.join(temporary,'private');
  const gameDir=path.join(serveRoot,'shanyi');
  const ruffleDir=path.join(temporary,'ruffle');
  await Promise.all([mkdir(root,{recursive:true}),mkdir(gameDir,{recursive:true}),mkdir(ruffleDir,{recursive:true})]);
  await writeFile(path.join(gameDir,'shanyi-host.swf'),'wrapper');
  await writeFile(path.join(gameDir,'core_4_abc.swf'),'game');
  const assets=['ruffle_web-wasm_mvp_bg.V2SS23MS.wasm','ruffle_web_bg.TQKM5WED.wasm'];
  await Promise.all(assets.map(name=>writeFile(path.join(ruffleDir,name),name)));
  const game={id:'shanyi',title:'Shanyi',runtime:'flash-ruffle',dir:'shanyi',serveRoot,
    wrapperFile:'shanyi-host.swf',gameFile:'core_4_abc.swf',entryPath:'/shanyi/index.html'};
  let app;
  t.after(async()=>{await app?.close();await rm(temporary,{recursive:true,force:true});});
  app=await startHtml5ResearchHost({root,games:[game],lobbyWsUrl:'ws://127.0.0.1:1234/lobby',ruffleDir});
  for(const name of assets){
    const response=await request(app.url,'/__ruffle__/'+name);
    assert.equal(response.status,200,name);
    assert.equal(response.body.toString(),name,name);
    assert.equal(response.headers['content-type'],'application/wasm',name);
  }
  assert.equal((await request(app.url,'/__ruffle__/not-a-runtime.wasm')).status,404);
});

test('archive layout serves shared RequireJS and assets while protecting unmodified originals',async t=>{
  const temp=await mkdtemp(path.join(os.tmpdir(),'html5-archive-layout-'));
  const root=path.join(temp,'games');
  await mkdir(path.join(root,'1-forest-temple/js'),{recursive:true});
  await mkdir(path.join(root,'1-forest-temple/assets'),{recursive:true});
  await mkdir(path.join(root,'lib'),{recursive:true});
  await writeFile(path.join(root,'1-forest-temple/js/game.js'),original);
  await writeFile(path.join(root,'lib/require.js'),'// fixture shared loader');
  await writeFile(path.join(root,'1-forest-temple/assets/map.json'),'{"fixture":true}');
  let app;
  t.after(async()=>{await app?.close();await rm(temp,{recursive:true,force:true});});
  app=await startHtml5ResearchHost({root,script:'1-forest-temple/js/game.js',
    requireScript:'lib/require.js',entryPath:'/1-forest-temple/index.html'});
  const page=await request(app.url,'/1-forest-temple/index.html');
  assert.equal(page.status,200);
  assert.match(page.body.toString(),/data-main="\/1-forest-temple\/js\/game.js"/);
  assert.match(page.body.toString(),/src="\/lib\/require.js"/);
  assert.equal((await request(app.url,'/lib/require.js')).status,200);
  assert.equal((await request(app.url,'/1-forest-temple/assets/map.json')).status,200);
  assert.equal((await request(app.url,'/1-forest-temple/js/game.js')).status,200);
  assert.equal((await request(app.url,'/')).status,403);
  assert.equal((await request(app.url,'/1-forest-temple/other.html')).status,404);
  assert.deepEqual(await readFile(path.join(root,'1-forest-temple/js/game.js')),original);
  const manifest=JSON.parse((await request(app.url,'/__research__/manifest')).body);
  assert.equal(manifest.entryPath,'/1-forest-temple/index.html');
  assert.equal(manifest.requireScript,'lib/require.js');
  assert.equal(manifest.originalPackageBaseline,false);
});
