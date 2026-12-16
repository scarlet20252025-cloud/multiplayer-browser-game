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
 b.planes[1][1]=47;
 play('roll',0,4);play('move',0);
 assert.equal(b.planes[0][0],8);assert.equal(b.planes[1][1],-1);
 b.planes[1]=[57,57,57,56];
 play('roll',0,3);play('move',3);
 assert.equal(b.planes[1][3],55);
 for(let i=0;i<3;i++){play('roll',0,1);if(b.die)play('move',0);}
 play('roll',0,2);play('move',3);
 assert.equal(b.winner,1);
});
test('lost seats do not transfer a game',()=>{
 const {room}=setup('aeroplane',3);
 room.members[0]=null;
 assert.ok(tableState(room).aborted);
});
