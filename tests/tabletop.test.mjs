import test from 'node:test';
import assert from 'node:assert/strict';
import {tableAction,tableState} from '../server/tabletop.mjs';
function setup(gameId,n=2){
 const room={gameId,members:Array.from({length:n},(_,token)=>({token,connected:true}))};
 const play=(op,index,dice,seat=room.table.turn)=>tableAction(room,seat,{rev:tableState(room).rev,ready:true,op,index},()=>dice);
 room.members.forEach((m,i)=>play('ready',0,0,i));
 return {room,b:room.table,play};
}
test('turn, replay, gap and diagonal five',()=>{
 const {room,b,play}=setup('gomoku');
 assert.throws(()=>play('move',0,0,1));
 play('move',0);
 assert.throws(()=>play('move',0));
 assert.throws(()=>tableAction(room,1,{op:'move',index:2,rev:1}));
 room.members[1].connected=false;
 assert.throws(()=>play('move',1));
 room.members[1].connected=true;
 for(const i of [1,16,2,32,3,48,4,64])play('move',i);
 assert.equal(b.winner,0);
 play('ready',0,0,0);play('ready',0,0,0);play('ready',0,0,1);
 assert.equal(room.table.turn,1);
 assert.equal(room.table.cells.filter(Boolean).length,0);
});
test('complete reversi with automatic passes',()=>{
 const {b,play}=setup('reversi');
 assert.throws(()=>play('move',0));
 while(b.status==='live')play('move',b.legal[0]);
 assert.ok(b.cells.filter(Boolean).length<=64);
 assert.ok([-1,0,1].includes(b.winner));
});
test('flight launch, jump, capture, bounce, finish',()=>{
 const {b,play}=setup('aeroplane',4);
 play('roll',0,6);play('move',0);
 assert.equal(b.planes[0][0],0);
 b.planes[1][1]=45;
 play('roll',0,2);play('move',0);
 assert.equal(b.planes[0][0],6);assert.equal(b.planes[1][1],-1);
 b.planes[1]=[56,56,56,55];
 play('roll',0,3);play('move',3);
 assert.equal(b.planes[1][3],54);
 for(let i=0;i<3;i++){play('roll',0,1);if(b.die)play('move',0);}
 play('roll',0,2);play('move',3);
 assert.equal(b.winner,1);
});
test('lost seats do not transfer a game',()=>{
 const {room}=setup('aeroplane',3);
 room.members[0]=null;
 assert.ok(tableState(room).aborted);
});
import {expireUndo} from '../server/tabletop.mjs';
test('only opponent can grant undo, requesting player can withdraw, pending moves blocked',()=>{
 const {b,room,play}=setup('gomoku');
 const cmd=(seat,op)=>play(op,0,0,seat);
 play('move',112);cmd(0,'undo');
 assert.throws(()=>cmd(0,'accept'));
 assert.throws(()=>cmd(1,'withdraw'));
 assert.throws(()=>play('move',111));
 cmd(1,'decline');assert.equal(b.cells[112],1);
 assert.throws(()=>cmd(0,'undo'));
 play('move',113);cmd(0,'undo');cmd(1,'accept');
 assert.equal(b.turn,0);assert.equal(b.moves.length,0);assert.equal(b.cells.filter(Boolean).length,0);
 play('move',10);cmd(0,'undo');cmd(0,'withdraw');
 play('move',11);cmd(1,'undo');b.undo.until=1;
 assert.ok(expireUndo(room));assert.throws(()=>cmd(0,'accept'));
 play('move',12);cmd(0,'undo');cmd(1,'accept');
 assert.equal(b.last,11);assert.equal(b.turn,0);assert.equal(b.cells[12],0);
});
test('launch is separate, bridge crosses opponent home lane, direct and chained jumps differ',()=>{
 for(const [start,end] of [[17,34],[13,30]]){
  const {b,play}=setup('aeroplane',4);
  b.planes[0][0]=start;b.planes[2][0]=54;
  play('roll',0,1);play('move',0);
  assert.equal(b.planes[0][0],end);assert.equal(b.planes[2][0],-1);
 }
});
