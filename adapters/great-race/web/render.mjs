import {readResource} from './resources.mjs';
import {pointOnRoute} from './rules.mjs';

// Original PE bitmaps are rendered locally. No video frames cross the network.
export async function createRenderer(canvas,{onProgress=()=>{},signal}={}) {
  const metadata=await readResource('./assets.json','json',{signal});
  const images=new Map();let loaded=0;
  const entries=Object.entries(metadata.images);let cursor=0;
  await Promise.all(Array.from({length:Math.min(4,entries.length)},async()=>{
    while(cursor<entries.length){
      signal?.throwIfAborted();
      const [name,record]=entries[cursor++];
      const blob=await readResource(new URL(record.file,location.href).href,'blob',{signal});
      const objectUrl=URL.createObjectURL(blob),image=new Image();
      try{image.src=objectUrl;await image.decode();images.set(name,image);onProgress(++loaded,entries.length);}
      finally{URL.revokeObjectURL(objectUrl);}
    }
  }));
  const ctx=canvas.getContext('2d',{alpha:false});
  const scale=Math.min(devicePixelRatio||1,2);canvas.width=800*scale;canvas.height=600*scale;
  let model,receivedAt=performance.now(),camera={x:0,y:0},lastDrawAt=performance.now();
  const audio=new Map();let audioEnabled=true;
  function sound(name,{loop=false}={}) {
    if(!audioEnabled||!metadata.audio[name])return;
    let player=audio.get(name);
    if(!player){player=new Audio(new URL(metadata.audio[name].file,location.href).href);player.volume=name==='LAMISTER_BG'?.22:.4;player.loop=loop;audio.set(name,player)}
    if(!loop)player.currentTime=0;
    void player.play().catch(()=>{});
  }
  function setAudio(enabled){audioEnabled=enabled;if(!enabled)for(const player of audio.values())player.pause();else sound('LAMISTER_BG',{loop:true})}
  const origins={police:{x:324,y:880,frameW:61,frameH:85},thief:{x:304,y:872,frameW:95,frameH:101}};
  function drawPlayer(player,at,now) {
    const role=player.role==='thief'?1:0;
    const max=player.vehicle==='car'?2:1.3;
    const mode=player.speed>max/2?(player.vehicle==='car'?3:2):player.speed>0?1:0;
    const sprite=metadata.images[`POLICE_${role}_${mode}_${at.direction}`];
    const image=images.get(`POLICE_${role}_${mode}_${at.direction}`);if(!sprite||!image)return;
    const frame=model.phase==='playing'&&!model.paused&&player.speed>0?Math.floor(now/(mode===3?62:75))%sprite.frames:0;
    const origin=origins[player.role]??origins.police;
    const x=origin.x+at.x-camera.x+(origin.frameW-sprite.frameWidth)/2;
    const y=origin.y+at.y-camera.y+origin.frameH-sprite.frameHeight;
    ctx.drawImage(image,(frame%sprite.columns)*sprite.frameWidth,Math.floor(frame/sprite.columns)*sprite.frameHeight,
      sprite.frameWidth,sprite.frameHeight,x,y,sprite.frameWidth,sprite.frameHeight);
    ctx.font='bold 13px system-ui';ctx.textAlign='center';
    const caption=player.seat===model.seat?'你':player.role==='police'?'警察':'小偷';
    ctx.lineWidth=3;ctx.strokeStyle='#201222';ctx.fillStyle=player.role==='police'?'#a7e5ff':'#ffe887';
    ctx.strokeText(caption,x+sprite.frameWidth/2,y-6);ctx.fillText(caption,x+sprite.frameWidth/2,y-6);
  }
  function render(now) {
    const delta=Math.min(100,now-lastDrawAt);lastDrawAt=now;
    ctx.setTransform(scale,0,0,scale,0,0);ctx.imageSmoothingEnabled=false;ctx.fillStyle='#201b27';ctx.fillRect(0,0,800,600);
    const map=images.get('POLICE_BACKGROUND');
    if(model?.players?.length){
      const own=model.players[model.seat]??model.players[0];
      const extrapolate=model.phase==='playing'&&!model.paused?Math.min(100,now-receivedAt)/20:0;
      const points=model.players.map(player=>{
        const at=pointOnRoute((player.position??0)+(player.speed??0)*extrapolate*(model.traversal??1));
        if(model.traversal===-1)at.direction=3-at.direction;
        return {player,at};
      });
      const point=points[own.seat]?.at??points[0].at;const origin=origins[own.role]??origins.police;
      const target={x:Math.max(0,Math.min(800,origin.x+point.x-400)),y:Math.max(0,Math.min(600,origin.y+point.y-250))};
      const blend=1-Math.exp(-delta/100);camera.x+=(target.x-camera.x)*blend;camera.y+=(target.y-camera.y)*blend;
      if(map)ctx.drawImage(map,-camera.x,-camera.y);
      points.sort((a,b)=>origins[a.player.role].y+a.at.y-(origins[b.player.role].y+b.at.y)).forEach(({player,at})=>drawPlayer(player,at,now));
    }else if(map)ctx.drawImage(map,0,0,map.width,map.height,0,0,800,600);
    request=requestAnimationFrame(render);
  }
  let request=requestAnimationFrame(render);
  const previews=new Map();
  return {
    update(state,seat){const before=model;model={...state,seat};receivedAt=performance.now();
      if(before?.phase!==state.phase&&state.phase==='playing')sound(state.players[seat]?.role==='thief'?'PT_THIEF_ENTRY':'PT_POLICE_ENTRY');
      if(before?.phase!==state.phase&&state.phase==='completed')sound(state.winner===state.players.find(player=>player.role==='police')?.seat?'PT_POLICE_CATCH':'PT_THIEF_AWAY');
    },
    sound,setAudio,
    image(name){return metadata.images[name]?.file},
    preview(role,vehicle){
      const mode=vehicle==='car'?3:vehicle==='bike'?2:0;
      const key=`POLICE_${role==='thief'?1:0}_${mode}_3`;
      if(!previews.has(key)){
        const source=metadata.images[key],image=images.get(key),thumb=document.createElement('canvas');
        thumb.width=source.frameWidth;thumb.height=source.frameHeight;
        thumb.getContext('2d').drawImage(image,0,0,source.frameWidth,source.frameHeight,0,0,source.frameWidth,source.frameHeight);
        previews.set(key,thumb.toDataURL('image/png'));
      }
      return previews.get(key);
    },
    dispose(){cancelAnimationFrame(request);for(const player of audio.values())player.pause()},
  };
}
