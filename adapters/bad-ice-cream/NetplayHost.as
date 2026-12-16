package {
  import flash.display.*;
  import flash.events.*;
  import flash.external.ExternalInterface;
  import flash.net.*;
  import flash.system.*;
  import flash.utils.*;

  /** Authored host; all rules and art are supplied by the private original SWF. */
  [SWF(width="550",height="550",frameRate="30",backgroundColor="#e6f1ff")]
  public final class NetplayHost extends Sprite {
    private var movie:Loader=new Loader();
    private var domain:ApplicationDomain=new ApplicationDomain(ApplicationDomain.currentDomain);
    private var rootMovie:MovieClip;
    private var controller:Object;
    private var score:Object;
    private var pendingLevel:int=0;
    private var ready:Boolean=false;
    private var tickNumber:int=0;
    private var held:Object={};
    private var seen:Dictionary;
    private var nextId:int;
    private var fields:Dictionary=new Dictionary();

    public function NetplayHost() {
      trace("BAD_ICE_CREAM_CTOR");
      ExternalInterface.addCallback("netplayEnter",enter);
      ExternalInterface.addCallback("netplayInput",input);
      ExternalInterface.addCallback("netplayState",state);
      ExternalInterface.addCallback("netplayStatus",status);
      ExternalInterface.addCallback("netplayNativeFrame",nativeFrame);
      var bytes:URLLoader=new URLLoader();bytes.dataFormat=URLLoaderDataFormat.BINARY;
      bytes.addEventListener(Event.COMPLETE,function(e:Event):void {
        movie.contentLoaderInfo.addEventListener(Event.COMPLETE,function(e:Event):void {
          rootMovie=movie.content as MovieClip;
          controller=domain.getDefinition("com.nitrome.badicecream.Controller");
          score=domain.getDefinition("com.nitrome.game.Score");
          trace("BAD_ICE_CREAM_BRIDGE_READY");
        });
        movie.loadBytes(bytes.data as ByteArray,new LoaderContext(false,domain));
      });
      bytes.load(new URLRequest(String(loaderInfo.parameters.originalUrl||"original.swf")));
      addChild(movie);addEventListener(Event.ENTER_FRAME,tick);
    }
    private function enter(seed:Number,level:int):Boolean {
      if(pendingLevel||ready)return false;pendingLevel=level;return true;
    }
    private function tick(e:Event):void {
      if(ready){tickNumber++;return;}
      if(rootMovie==null||pendingLevel==0)return;
      if(controller.level==null){
        rootMovie.removeEventListener(Event.ENTER_FRAME,rootMovie.stepFrame);
        var inputClass:Object=domain.getDefinition("com.nitrome.badicecream.Input");
        inputClass.setup(stage);
        controller.selectedLevel=pendingLevel;controller.startCoop=true;
        controller.startPlayer1Type=0;controller.startPlayer2Type=1;
        rootMovie.gotoAndStop(125);
        return;
      }
      if(controller.level.gameLoaded&&controller.level.player2&&controller.level.frameNumber>0){
        controller.level.shownHint=true;
        ready=true;tickNumber=0;trace("BAD_ICE_CREAM_READY");
      }
    }
    private function input(a:int,b:int):Boolean {
      if(!ready)return false;
      var codes:Array=[37,39,38,40,32,65,68,87,83,70];
      var masks:Array=[a,b];var next:Object={};
      for(var s:int=0;s<2;s++)for(var i:int=0;i<5;i++)if((masks[s]&(1<<i))!=0)next[codes[s*5+i]]=true;
      for each(var code:int in codes)if(Boolean(next[code])!=Boolean(held[code]))
        stage.dispatchEvent(new KeyboardEvent(next[code]?KeyboardEvent.KEY_DOWN:KeyboardEvent.KEY_UP,true,false,0,code));
      held=next;return true;
    }
    private function value(o:*,depth:int=0):String {
      if(o===null)return "null";if(o===undefined)return "undefined";
      if(o is Number||o is Boolean||o is String)return String(o);
      if(o is Function||o is Class||o is BitmapData||o is Bitmap)return "[visual]";
      if(depth>32)throw new Error("BADICE_STATE_DEPTH_LIMIT");
      if(nextId>20000)throw new Error("BADICE_STATE_NODE_LIMIT");
      if(seen[o])return "@"+seen[o];seen[o]=++nextId;
      var out:String=getQualifiedClassName(o)+"#"+nextId+"{";
      if(o is Array){for(var j:int=0;j<o.length;j++)out+=j+":"+value(o[j],depth+1)+",";return out+"}";}
      if(o is DisplayObject)out+="x="+o.x+",y="+o.y+",v="+o.visible+",";
      if(o is MovieClip)out+="frame="+o.currentFrame+",";
      var names:Array=fields[getQualifiedClassName(o)];
      if(!names){
        names=[];var info:XML=describeType(o);
        for each(var prop:XML in info.variable)names.push(String(prop.@name));
        for each(prop in info.accessor)if(String(prop.@name).indexOf("netplayPrivate_")==0||String(prop.@name)=="value")names.push(String(prop.@name));
        for each(prop in info.method)if(String(prop.@name).indexOf("netplayPrivate_")==0)names.push(String(prop.@name));
        names.sort();fields[getQualifiedClassName(o)]=names;
      }
      names=names.concat();
      for(var dynamicName:String in o)if(!(o[dynamicName] is Function)&&names.indexOf(dynamicName)<0)names.push(dynamicName);
      names.sort();
      for each(var name:String in names){
        if(name=="bitmap"||name=="bitmapData"||name=="loader"||name=="indicatorPanel"||name=="collectibleIndicators")continue;
        try{out+=name+":"+value(name.indexOf("netplayPrivate_")==0?o[name]():o[name],depth+1)+",";}catch(error:Error){throw new Error("NETPLAY_STATE_FIELD "+name+" "+error.message);}
      }
      return out+"}";
    }
    private function state():String {
      if(!ready)return "loading";
      seen=new Dictionary();nextId=0;
      return "f="+tickNumber+"|level="+controller.selectedLevel+"|world="+value(controller.level)+"|popup="+controller.popup.popupType+
        "|score="+score.value+"|wins="+controller.player1Wins+","+controller.player2Wins+"|lastWinner="+controller.lastWinner+"|held="+value(held);
    }
    private function nativeFrame():Number {return controller&&controller.level?controller.level.frameNumber:-1;}
    private function status():int {
      if(!ready||!controller.level.ended)return 0;
      return controller.popup.popupType=="failed"?2:1;
    }
  }
}
