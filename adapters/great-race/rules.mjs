import {ROLES, VEHICLES} from './protocol.mjs';

// These geometry/speed constants come from TypeGame.exe VB6 handlers. The
// native idle loop advances only after timeGetTime()-last >18ms, without
// catch-up. Fixed20ms browser-server scheduling and countdown are explicit
// adaptations; speed arithmetic, geometry and per-update decay are native.
export const ROUTE = Object.freeze([
  [0,4],[2,4],[0,2],[2,6],[0,3],[2,4],[3,4],[2,4],[3,5],[1,18],
].map(([direction,length])=>Object.freeze({direction,length:length*32})));
export const DIRECTIONS = Object.freeze([
  Object.freeze({x:-2,y:-1}),Object.freeze({x:-2,y:1}),
  Object.freeze({x:2,y:-1}),Object.freeze({x:2,y:1}),
]);
export const ROUTE_LENGTH=ROUTE.reduce((sum,segment)=>sum+segment.length,0);
export const START_GAP=128;
export const CAPTURE_GAP=24;
export const ACCELERATION=Math.fround(0.4);
export const DECELERATION=Math.fround(0.025);
export const STOP_SPEED=Math.fround(0.2);
export const MAX_SPEED=Object.freeze({bike:Math.fround(1.3),car:Math.fround(2)});
export const TICK_RATE=50; // Fixed20ms adaptation of native >18ms idle scheduling.
export const TICK_MS=1000/TICK_RATE;
export const SNAPSHOT_MS=100;
export const COUNTDOWN_MS=3000;
export const RECONNECT_MS=20_000;
export const SETUP_MS=180_000;
export const INPUT_BURST=16;
export const INPUTS_PER_SECOND=40;
export const DEFAULT_ROLE=Object.freeze(['police','thief']);

export function pointOnRoute(distance){
  if(!Number.isFinite(distance))throw new RangeError('Invalid route distance');
  let remainder=((distance%ROUTE_LENGTH)+ROUTE_LENGTH)%ROUTE_LENGTH,x=0,y=0;
  for(const segment of ROUTE){
    const vector=DIRECTIONS[segment.direction],step=Math.min(remainder,segment.length);
    x+=vector.x*step;y+=vector.y*step;
    if(remainder<segment.length)return{x,y,direction:segment.direction};
    remainder-=segment.length;
  }
  return{x:0,y:0,direction:ROUTE[0].direction};
}

export function accelerate(player){
  if(!VEHICLES.includes(player.vehicle))throw new RangeError('Invalid vehicle');
  // The original compares BEFORE adding: a final 0.4 increment may overshoot.
  if(player.speed<=MAX_SPEED[player.vehicle])player.speed=Math.fround(player.speed+ACCELERATION);
}

export function advancePlayer(player,traversal=1){
  player.position=((player.position+player.speed*traversal)%ROUTE_LENGTH+ROUTE_LENGTH)%ROUTE_LENGTH;
  player.speed=player.speed>STOP_SPEED?Math.fround(player.speed-DECELERATION):0;
  player.mode=player.speed>MAX_SPEED[player.vehicle]/2?(player.vehicle==='bike'?2:3):player.speed>0?1:0;
}

export function roleSeat(players,role){
  if(!ROLES.includes(role))throw new RangeError('Invalid role');
  return players.findIndex(player=>player.role===role);
}

// Native gap is police MINUS thief in the traversal direction. Being close
// behind is not capture; the police must overtake. Wrapping keeps the route
// continuous at its adjacent last/first segments.
export function chaseInteraction(policePosition,thiefPosition,traversal=1){
  const gap=(((policePosition-thiefPosition)*traversal)%ROUTE_LENGTH+ROUTE_LENGTH)%ROUTE_LENGTH;
  return gap>0&&gap<CAPTURE_GAP?'capture':gap>=CAPTURE_GAP&&gap<=160?'reverse':null;
}
