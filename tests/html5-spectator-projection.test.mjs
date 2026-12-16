import test from 'node:test';
import assert from 'node:assert/strict';
import {installHtml5Spectator} from '../adapters/fireboy-html5/spectator-projection.mjs';
class Diamond{}
const sprite=(x,y)=>({x,y,rotation:0,alpha:1,visible:true,frameName:'test0000',
 scale:{x:1,y:1},animations:{currentAnim:{isPlaying:true}}});
function fixture(){
  const char=()=>({sprite:sprite(5,6),bodyParts:{head:sprite(0,0),legs:sprite(0,0),ice:sprite(0,0)}});
  const diamond=Object.assign(new Diamond(),sprite(12,13),{sprite:sprite(0,0)});
  const mech={options:{type:'pusher'},button:sprite(60,70),lights:[]};
  const level={pers1:char(),pers2:char(),door1:{sprite:sprite(2,3)},door2:{sprite:sprite(3,4)},
    objects:[mech],pauseKey:{onDown:{remove(){},add(){},has(){return false}}},togglePause(){},
    pauseUpdate(){}};
  const game={level,layers:{underGround:{children:[diamond]}},physics:{box2d:{paused:false}},
    paused:false,input:{enabled:true}};
  const entry=(id,kind,path,x,y)=>({id,kind,sourcePaths:[path],position:{x,y},
    display:{x,y,visible:true,frameName:'test0001',scale:{x:1,y:1}}});
  const snapshot={schemaVersion:1,sessionEpoch:'sess',levelEpoch:1,snapshotSeq:1,
    coverage:{requiredPresent:true,allObservedPositionsFinite:true},
    characters:[entry('a','character','level.pers1',10,20),entry('b','character','level.pers2',30,40)],
    diamonds:[{...entry('c','diamond','game.layers.underGround.children[0]',12,13),
      rootDisplay:{x:12,y:13,visible:true}}],
    doors:[entry('d','door','level.door1',0,0),entry('e','door','level.door2',3,4)],
    mechanisms:[entry('f','pusher','level.objects[0]',60,70)]};
  return {game,diamond,mech,level,snapshot,devices:{Diamond}};
}
test('spectator pauses its own game, maps authority entities and displays new positions',()=>{
  const f=fixture(),bridge=installHtml5Spectator(f.game,{devices:f.devices});
  assert.equal(f.game.paused,true);assert.equal(f.game.input.enabled,false);
  const result=bridge.initialize(f.snapshot);
  assert.equal(result.applied,6);
  assert.equal(f.level.pers1.sprite.x,10);
  assert.equal(f.level.pers2.sprite.y,40);
  assert.equal(f.mech.button.x,60);
  assert.equal(bridge.inspect().entityCount,6);
  assert.equal(bridge.uninstall(),true);
  assert.equal(f.game.input.enabled,true);
});
test('stable identities hide removed diamonds and reject stale snapshot',()=>{
  const f=fixture(),b=installHtml5Spectator(f.game,{devices:f.devices});b.initialize(f.snapshot);
  const next={...f.snapshot,snapshotSeq:2,diamonds:[],characters:[
    {...f.snapshot.characters[0],display:{...f.snapshot.characters[0].display,x:99}},
    f.snapshot.characters[1]]};
  assert.equal(b.apply(next).hiddenDiamonds,1);
  assert.equal(f.diamond.visible,false);
  assert.equal(f.level.pers1.sprite.x,99);
  assert.equal(b.apply(next).accepted,false);
  assert.throws(()=>b.apply({...next,levelEpoch:2}),/epoch/);
});
test('viewer does not invent diamond mapping from constructor names or incomplete baseline',()=>{
  const f=fixture();f.game.layers.underGround.children[0]={constructor:{name:'Diamond'},sprite:sprite(1,2)};
  const b=installHtml5Spectator(f.game,{devices:f.devices});
  assert.throws(()=>b.initialize(f.snapshot),/Diamond class mismatch/);
  b.uninstall();
  const g=fixture(),c=installHtml5Spectator(g.game,{devices:g.devices});
  assert.throws(()=>c.initialize({...g.snapshot,coverage:{requiredPresent:false,allObservedPositionsFinite:true}}),/incomplete/);
});
test('spectator accepts a playable level with no diamonds or mechanisms',()=>{
  const f=fixture();
  f.game.layers.underGround.children=[];
  const snapshot={...f.snapshot,diamonds:[],diamondRoster:[],mechanisms:[],
    coverage:{playableCore:true,requiredPresent:false,allObservedPositionsFinite:true}};
  const bridge=installHtml5Spectator(f.game,{devices:f.devices});
  const result=bridge.initialize(snapshot);
  assert.equal(result.applied,4);
  assert.equal(bridge.apply({...snapshot,snapshotSeq:2}).accepted,true);
  assert.equal(bridge.uninstall(),true);
});
test('freeze fails closed when local game resumes or scene changes',()=>{
  const f=fixture(),b=installHtml5Spectator(f.game,{devices:f.devices});
  b.initialize(f.snapshot);
  f.game.paused=false; // native delayed callback must not unfreeze the viewer
  assert.equal(f.game.paused,true);
  assert.equal(b.inspect().blockedUnpauses,1);
  assert.equal(b.apply({...f.snapshot,snapshotSeq:2}).accepted,true);
  f.game.level={};
  assert.throws(()=>b.inspect(),/scene changed/);
  assert.equal(b.uninstall(),true);
});


test('frozen spectator applies movable box sprite without advancing Box2D',()=>{
  const f=fixture();
  const crate={options:{type:'box'},sprite:sprite(10,15),body:{x:10,y:15}};
  f.level.objects.push(crate);
  f.snapshot.mechanisms.push({...f.snapshot.mechanisms[0],
    id:'crate',kind:'box',sourcePaths:['level.objects[1]'],
    position:{x:10,y:15},display:{x:10,y:15,rotation:0}});
  const bridge=installHtml5Spectator(f.game,{devices:f.devices});
  const first=bridge.initialize(f.snapshot);
  assert.equal(first.applied,7);
  assert.equal(crate.sprite.x,10);
  const next={...f.snapshot,snapshotSeq:2,mechanisms:[
    f.snapshot.mechanisms[0],{...f.snapshot.mechanisms[1],
      position:{x:85,y:21},display:{x:85,y:21,rotation:.3}}]};
  const result=bridge.apply(next);
  assert.equal(result.unknownEntities,0);
  assert.equal(crate.sprite.x,85);
  assert.equal(crate.sprite.rotation,.3);
  assert.equal(f.game.paused,true);
  bridge.uninstall();
});


test('late join uses original diamond spawns, not shifted authoritative children indexes',()=>{
  const f=fixture();
  f.diamond.data={char:'wg'};
  const second=Object.assign(new Diamond(),sprite(91,33),{
    sprite:sprite(0,0),data:{char:'fb'}});
  f.game.layers.underGround.children.push(second);
  const live={...f.snapshot.diamonds[0],
    id:'diamond-two',character:'fb',sourcePaths:['game.layers.underGround.children[0]'],
    rootDisplay:{x:91,y:33,visible:true},display:{x:0,y:0,visible:true}};
  f.snapshot.diamonds=[live];
  f.snapshot.diamondRoster=[
    {id:'diamond-one',character:'wg',spawn:{x:12,y:13},present:false},
    {id:'diamond-two',character:'fb',spawn:{x:91,y:33},present:true},
  ];
  const bridge=installHtml5Spectator(f.game,{devices:f.devices});
  const initial=bridge.initialize(f.snapshot);
  assert.equal(initial.hiddenDiamonds,1);
  assert.equal(initial.unknownEntities,0);
  assert.equal(f.diamond.visible,false);
  assert.equal(second.visible,true);
  assert.equal(second.x,91);
  assert.equal(bridge.inspect().entityCount,7);
  bridge.uninstall();
});

test('spectator restores original writable pause property after native late unpause',()=>{
  const f=fixture();
  const before=Object.getOwnPropertyDescriptor(f.game,'paused');
  const adapter=installHtml5Spectator(f.game,{devices:f.devices});
  f.game.paused=false;
  f.game.paused=false;
  assert.equal(f.game.paused,true);
  assert.equal(adapter.inspect().blockedUnpauses,2);
  assert.equal(adapter.uninstall(),true);
  assert.deepEqual(Object.getOwnPropertyDescriptor(f.game,'paused'),before);
  f.game.paused=false;
  assert.equal(f.game.paused,false);
});
test('unsafe nonconfigurable local pause cannot silently escape the freeze guard',()=>{
  const f=fixture();
  Object.defineProperty(f.game,'paused',{value:false,writable:true,configurable:false});
  assert.throws(()=>installHtml5Spectator(f.game,{devices:f.devices}),/nonconfigurable/);
});

test('native viewer never executes Box2D world.Step even after delayed game updates',()=>{
  const f=fixture();let nativeSteps=0;
  const world={Step(){nativeSteps++;}};
  f.game.physics.box2d.world=world;
  const before=world.Step;
  const spectator=installHtml5Spectator(f.game,{devices:f.devices});
  f.game.paused=false;
  for(let i=0;i<10;i++)world.Step(.016,8,3);
  assert.equal(nativeSteps,0);
  assert.equal(spectator.inspect().blockedWorldSteps,10);
  assert.equal(spectator.inspect().blockedUnpauses,1);
  spectator.initialize(f.snapshot);
  spectator.uninstall();
  assert.equal(world.Step,before);
  world.Step(.016,8,3);
  assert.equal(nativeSteps,1);
});


test('frozen native spectator refreshes display transforms BEFORE rendering the new authority frame',()=>{
  const f=fixture();
  const order=[];
  f.game.stage={updateTransform(){order.push(['transform',f.level.pers1.sprite.x]);}};
  f.game.renderer={render(stage){
    assert.equal(stage,f.game.stage);
    order.push(['render',f.level.pers1.sprite.x]);
  }};
  const projector=installHtml5Spectator(f.game,{devices:f.devices});
  projector.initialize(f.snapshot);
  order.length=0;
  projector.apply({...f.snapshot,snapshotSeq:2,characters:[
    {...f.snapshot.characters[0],display:{...f.snapshot.characters[0].display,x:243}},
    f.snapshot.characters[1]
  ]});
  assert.deepEqual(order,[['transform',243],['render',243]]);
  assert.equal(f.game.paused,true);
  projector.uninstall();
});


test('native paused renderer replays last authoritative sprites after local physics display backwrite',()=>{
  const f=fixture();
  const rendered=[];
  f.game.stage={updateTransform(){rendered.push({kind:'transform',x:f.level.pers2.sprite.x});}};
  const originalRender=function(stage){
    assert.equal(stage,f.game.stage);
    rendered.push({kind:'render',x:f.level.pers2.sprite.x});
  };
  f.game.renderer={render:originalRender};
  const projector=installHtml5Spectator(f.game,{devices:f.devices});
  projector.initialize(f.snapshot);
  projector.apply({...f.snapshot,snapshotSeq:2,characters:[
    f.snapshot.characters[0],
    {...f.snapshot.characters[1],display:{...f.snapshot.characters[1].display,x:250}}
  ]});
  rendered.length=0;
  // Simulates an asynchronous native Box2D sprite sync; the real physics
  // state is never altered by the spectator projection.
  f.level.pers2.sprite.x=96;
  f.game.renderer.render(f.game.stage);
  assert.equal(f.level.pers2.sprite.x,250);
  assert.deepEqual(rendered,[{kind:'transform',x:250},{kind:'render',x:250}]);
  assert.equal(projector.inspect().actorRefsMatch,true);
  assert.ok(projector.inspect().presentationReplays>=1);
  projector.uninstall();
  assert.equal(f.game.renderer.render,originalRender);
});
test('beamer beams are repainted from the snapshot polyline without running update',()=>{
  const f=fixture();
  const calls={clear:0,lineStyle:[],moveTo:[],lineTo:[]};
  const graphics={clear(){calls.clear++;},lineStyle(w,c,a){calls.lineStyle.push([w,c,a]);},
    moveTo(x,y){calls.moveTo.push([x,y]);},lineTo(x,y){calls.lineTo.push([x,y]);}};
  const beamer={options:{type:'beamer'},sprite:sprite(640,672),lights:[],graphics,
    mpx(value){return value*32;}};
  f.level.objects.push(beamer);
  f.snapshot.mechanisms.push({...f.snapshot.mechanisms[0],id:'beam',kind:'beamer',
    sourcePaths:['level.objects[1]'],position:{x:640,y:672},
    display:{x:640,y:672,visible:true},state:1,graphicsColor:16777096,
    beam:[{type:null,x:-20,y:-21},{type:'line',x:-20,y:-4}]});
  const projector=installHtml5Spectator(f.game,{devices:f.devices});
  const result=projector.initialize(f.snapshot);
  assert.equal(result.liquids,0);
  assert.equal(calls.clear,1);
  assert.equal(calls.lineStyle.length,3);
  assert.deepEqual(calls.lineStyle[0],[30,16777096,0.05]);
  assert.deepEqual(calls.moveTo[0],[-640,-672]);
  assert.ok(calls.lineTo.some(([x,y])=>x===-640&&y===-128));
  // Same polyline again must not clear/redraw every frame.
  projector.apply({...f.snapshot,snapshotSeq:2});
  assert.equal(calls.clear,1);
  projector.uninstall();
});
test('liquid strip frames are projected onto the frozen viewer layer',()=>{
  class Liquid{}
  const f=fixture();
  const cell=(name)=>({x:0,y:0,rotation:0,alpha:1,visible:true,frameName:name,scale:{x:1,y:1}});
  const liquid=Object.assign(new Liquid(),{x:352,y:160,liquidGraphics:{
    children:[cell('GreenBoxLeft0000'),cell('GreenBox0000'),cell('GreenBoxRight0000')]},
    iceGraphics:{visible:false}});
  f.game.layers.liquids={children:[liquid]};
  f.devices.Liquid=Liquid;
  f.snapshot.liquids=[{type:7,frozen:false,position:{x:352,y:160},visible:true,
    iceVisible:false,frames:[{x:0,y:0,frameName:'GreenBoxLeft0007',visible:true},
      {x:0,y:0,frameName:'GreenBox0007',visible:true},
      {x:0,y:0,frameName:'GreenBoxRight0007',visible:true}]}];
  const projector=installHtml5Spectator(f.game,{devices:f.devices});
  const result=projector.initialize(f.snapshot);
  assert.equal(result.liquids,1);
  assert.equal(liquid.liquidGraphics.children[1].frameName,'GreenBox0007');
  assert.equal(liquid.frozen,false);
  projector.uninstall();
});
test('an authority mechanism with no local object degrades instead of freezing the viewer',()=>{
  const f=fixture();
  f.snapshot.mechanisms.push({...f.snapshot.mechanisms[0],id:'ghost',kind:'wind',
    sourcePaths:['level.objects[9]'],position:{x:1,y:1},display:null});
  const bridge=installHtml5Spectator(f.game,{devices:f.devices});
  const result=bridge.initialize(f.snapshot);
  assert.equal(result.accepted,true);
  const inspect=bridge.inspect();
  assert.equal(inspect.unmappedCount,1);
  assert.equal(inspect.unmapped[0].kind,'wind');
  assert.deepEqual(inspect.unmapped[0].paths,['level.objects[9]']);
  assert.equal(f.level.pers1.sprite.x,10);
  bridge.uninstall();
});
test('slider dot in the overChars layer follows the authority position',()=>{
  const f=fixture();
  const nativeBody={};
  const dot={...sprite(0,0),body:{data:nativeBody}};
  f.game.layers.overChars={children:[dot]};
  const slider={options:{type:'slider'},joint:{GetBodyA(){return nativeBody;}}};
  f.level.objects.push(slider);
  f.snapshot.mechanisms.push({...f.snapshot.mechanisms[0],id:'slide',kind:'slider',
    sourcePaths:['level.objects[1]'],position:{x:0,y:0},
    display:{x:300,y:872,visible:true,frameName:'SliderDot0000',scale:{x:1,y:1}}});
  const projector=installHtml5Spectator(f.game,{devices:f.devices});
  const result=projector.initialize(f.snapshot);
  assert.equal(result.sliders,1);
  assert.equal(dot.x,300);
  assert.equal(dot.y,872);
  assert.equal(dot.frameName,'SliderDot0000');
  projector.apply({...f.snapshot,snapshotSeq:2,mechanisms:[
    f.snapshot.mechanisms[0],
    {...f.snapshot.mechanisms[1],display:{...f.snapshot.mechanisms[1].display,x:380}}
  ]});
  assert.equal(dot.x,380);
  projector.uninstall();
});
