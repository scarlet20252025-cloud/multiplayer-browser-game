package {
  import flash.display.*;
  import flash.events.*;
  import flash.external.ExternalInterface;
  import flash.net.*;
  import flash.system.*;
  import flash.utils.*;

  /** Author-owned driver. The private original supplies the complete game. */
  [SWF(width="550",height="400",frameRate="25",backgroundColor="#101628")]
  public final class NetplayHost extends Sprite {
    private var movie:Loader=new Loader();
    private var domain:ApplicationDomain=new ApplicationDomain(ApplicationDomain.currentDomain);
    private var rootMovie:MovieClip;
    private var controller:Object;
    private var forceBlock:Object;
    private var button:Object;
    private var score:Object;
    private var pendingLevel:int;
    private var ready:Boolean;
    private var tickNumber:int;
    private var held:Object={};
    private var fields:Dictionary=new Dictionary();
    private var classNames:Dictionary=new Dictionary(true);
    private var ids:Dictionary;
    private var queue:Array;
    private var chunks:Array;

    public function NetplayHost() {
      ExternalInterface.addCallback("netplayEnter",enter);
      ExternalInterface.addCallback("netplayInput",input);
      ExternalInterface.addCallback("netplayState",state);
      ExternalInterface.addCallback("netplayStatus",status);
      ExternalInterface.addCallback("netplayPaint",paint);
      movie.contentLoaderInfo.addEventListener(Event.COMPLETE,function(e:Event):void {
        rootMovie=movie.content as MovieClip;
        // Finish the original optional preload overlay before the synchronized
        // boot. Its late callback would otherwise resume the menu timeline.
        domain.getDefinition("MochiAd").unload(rootMovie);
        rootMovie.stop();
        controller=domain.getDefinition("com.nitrome.flipside.Controller");
        forceBlock=domain.getDefinition("com.nitrome.flipside.objects.ForceBlock");
        button=domain.getDefinition("com.nitrome.flipside.objects.Button");
        score=domain.getDefinition("com.nitrome.game.Score");
        trace("ROTATE_RACER_BRIDGE_READY");
      });
      // Keep a real loader URL: the original resolves level XML beside its SWF.
      movie.load(new URLRequest(String(loaderInfo.parameters.originalUrl)),new LoaderContext(false,domain));
      addChild(movie);addEventListener(Event.ENTER_FRAME,tick);
    }
    private function enter(seed:Number,level:int):Boolean {
      if(pendingLevel||ready)return false;pendingLevel=level;return true;
    }
    private function tick(e:Event):void {
      if(ready){rootMovie.stop();tickNumber++;return;}
      if(rootMovie==null||pendingLevel==0)return;
      if(controller.level==null){
        var game:Object=domain.getDefinition("NitromeGame");
        game.init(rootMovie,"flipside","trailblazing",15);
        controller.multiplayerGame=true;controller.startingLevel=pendingLevel;
        controller.startingRawXML=null;
        rootMovie.gotoAndStop(110);return;
      }
      if(controller.cars&&controller.cars.length>=2&&controller.cars[0].axle){
        ready=true;tickNumber=0;trace("ROTATE_RACER_READY");
      }
    }
    private function input(a:int,b:int):Boolean {
      if(!ready)return false;
      var codes:Array=[37,39,38,65,68,87],masks:Array=[a,b],next:Object={};
      for(var s:int=0;s<2;s++)for(var i:int=0;i<3;i++)if((masks[s]&(1<<i))!=0)next[codes[s*3+i]]=true;
      for each(var code:int in codes)if(Boolean(next[code])!=Boolean(held[code]))
        stage.dispatchEvent(new KeyboardEvent(next[code]?KeyboardEvent.KEY_DOWN:KeyboardEvent.KEY_UP,true,false,0,code));
      held=next;return true;
    }
    private function paint(enabled:Boolean):Boolean {
      if(!ready)return false;
      if(!("netplaySkipDraw" in controller.viewport))return enabled;
      controller.viewport.netplaySkipDraw=!enabled;
      if(controller.viewport2)controller.viewport2.netplaySkipDraw=!enabled;
      return true;
    }
    private function atom(o:*):String {
      if(o===null)return "null";if(o===undefined)return "undefined";
      if(o is Number||o is Boolean)return String(o);
      if(o is String)return "s"+o.length+":"+o;
      if(o is Function||o is Class||o is BitmapData||o is Bitmap)return "[visual]";
      var existing:*=ids[o];if(existing)return "@"+existing;
      // These value records have no identity-dependent behaviour. Encode every
      // field inline instead of thousands of repeated class and reference tags.
      var kind:String=classNames[o];if(!kind){kind=getQualifiedClassName(o);classNames[o]=kind;}
      if(kind=="Box2D.Common.Math::b2Vec2")return "v("+o.x+","+o.y+")";
      if(kind=="Box2D.Common.Math::b2Mat22")return "m("+atom(o.col1)+","+atom(o.col2)+")";
      if(kind=="Box2D.Collision::b2Bound")return "b("+o.value+","+o.proxyId+","+o.stabbingCount+")";
      if(kind=="Box2D.Collision.Shapes::b2FilterData")return "filter("+o.categoryBits+","+o.maskBits+","+o.groupIndex+")";
      if(kind=="Box2D.Collision::b2Pair")return "pair("+o.proxyId1+","+o.proxyId2+","+o.status+","+o.next+","+atom(o.userData)+")";
      if(kind=="com.nitrome.flipside::Tile")return "tile("+o["\x01\x01\x0f\t"]+","+o["\x01\x01\x0f\n"]+","+o["\x01\x01\x0f\b"]+","+atom(o.tileName)+","+o.large+","+atom(o["\x01\x01\x0f\x07"])+")";
      if(queue.length>=200000)throw new Error("ROTATE_STATE_NODE_LIMIT");
      queue.push(o);ids[o]=queue.length;return "@"+queue.length;
    }
    private function put(text:String):void {
      chunks.push(text);
    }
    private function pairPool(a:Array):Array {
      var result:Array=["slots",a.length],start:int=-1,end:int=-1,firstNext:int=0,lastNext:int=0;
      for(var i:int=0;i<a.length;i++){
        var item:*=a[i],free:Boolean=item.proxyId1==65535,next:int=item.next;
        if(free&&start>=0&&next==lastNext+1){end=i;lastNext=next;continue;}
        if(start>=0){result.push("free:"+start+":"+end+":"+firstNext);start=-1;}
        if(free){start=end=i;firstNext=lastNext=next;}
        else{result.push(i,item);}
      }
      if(start>=0)result.push("free:"+start+":"+end+":"+firstNext);
      return result;
    }
    private function fieldValue(o:*,kind:String,name:String):* {
      // Pool slots outside the active prefix are scratch storage overwritten before
      // reuse. Preserve allocation order/free links, not stale scratch payload.
      var a:Array,result:Array=[],i:int,item:*;
      if(kind=="Box2D.Collision::b2BroadPhase"){
        if(name=="m_bounds")return [o[name][0].slice(0,2*o.m_proxyCount),o[name][1].slice(0,2*o.m_proxyCount)];
        if(name=="\x01\x03\x01\x02")return o[name].slice(0,o["\x01\x02\x10\n"]);
        if(name=="m_proxyPool"){
          a=o[name];for(i=0;i<a.length;i++){item=a[i];result.push(item==null?null:item.overlapCount==65535?"free:"+item.lowerBounds[0]:item);}return result;
        }
      }
      if(kind=="Box2D.Collision::b2PairManager"){
        if(name=="\x01\x03\x06\x10")return o[name].slice(0,o["\x01\x03\x07\x05"]);
        if(name=="m_pairs"){
          // Consecutive slot/next sequences are losslessly represented as a
          // range. Every free-list edge and every active pool slot is retained.
          return pairPool(o[name]);
        }
      }
      return o[name];
    }
    private function encode(root:*):String {
      ids=new Dictionary();queue=[];chunks=[];put(atom(root));
      // Breadth-first references preserve linked physics graphs without depth truncation.
      for(var n:int=0;n<queue.length;n++){
        var o:*=queue[n],kind:String=classNames[o],names:Array;
        if(!kind){kind=getQualifiedClassName(o);classNames[o]=kind;}
        put("|"+(n+1)+":"+kind+"{");
        if(o is Array){
          put("length="+o.length+",");var last:String="",run:int=0,current:String;
          for(var j:int=0;j<o.length;j++){
            current=atom(o[j]);
            if(current==last)run++;else{if(run)put(run+"*"+last+",");last=current;run=1;}
          }
          if(run)put(run+"*"+last+",");
        }
        else{
          if(o is DisplayObject)put("x="+o.x+",y="+o.y+",visible="+o.visible+",");
          if(o is MovieClip)put("frame="+o.currentFrame+",");
          names=fields[kind];
          if(!names){names=[];var info:XML=describeType(o);for each(var p:XML in info.variable)names.push(String(p.@name));for each(p in info.method)if(String(p.@name).indexOf("netplayPrivate_")==0)names.push(String(p.@name));names.sort();fields[kind]=names;}
          if(kind=="Object"){
            names=names.concat();for(var key:String in o)if(!(o[key] is Function)&&names.indexOf(key)<0)names.push(key);names.sort();
          }
          for each(var name:String in names)put(name.length+":"+name+"="+atom(name.indexOf("netplayPrivate_")==0?o[name]():fieldValue(o,kind,name))+",");
        }
        put("}");
      }
      return chunks.join("");
    }
    private function state():String {
      if(!ready)return "loading";
      return "f="+tickNumber+"|native="+controller.frameNumber+"|cars="+controller.cars[0].getCenterX()+","+controller.cars[0].getCenterY()+";"+controller.cars[1].getCenterX()+","+controller.cars[1].getCenterY()+"|"+encode({nativeFrame:controller.frameNumber,intro:controller.introTime,
        running:controller.gameplayRunning,level:controller.level,cars:controller.cars,
        world:controller.world,player1Score:controller.player1Score,player2Score:controller.player2Score,
        forceBlockDisabled:forceBlock.disabledTime,forceBlockLastFrame:forceBlock.lastFrameStatic,
        buttons:button.buttonDown,score:score.value,heldKeys:held,
        popup:controller.popup.isOpen});
    }
    private function status():int {
      if(!ready||!controller.cars[0].finished||!controller.cars[1].finished)return 0;
      return controller.cars[0].rank==1?1:2;
    }
  }
}
