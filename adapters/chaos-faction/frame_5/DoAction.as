stop();
// Authored netplay bootstrap; its compiled actions are appended to original frame 2.
if (_root.netplayInstalled != true)
{
   _root.netplayInstalled = true;
   _root.netplayFrame = 0;
   _root.netplayMasks = [0,0];
   _root.netplayKeyMap = {};
   _root.netplayInput = function(a,b)
   {
      _root.netplayMasks = [int(a),int(b)];
      var keys = {};
      var codes = [[37,39,38,40,90,88,220],[65,68,87,83,84,89,85]];
      var bits = [1,2,4,8,16,32,64];
      for(var p=0;p<2;p++)for(var k=0;k<bits.length;k++)keys[codes[p][k]] = (_root.netplayMasks[p]&bits[k]) != 0;
      _root.netplayKeyMap = keys;
      return Key.isDown(39) == (keys[39] == true) && Key.isDown(65) == (keys[65] == true);
   };
   ASSetPropFlags(Key,"isDown",0,7);
   Key.isDown = function(code) { return _root.netplayKeyMap[code] == true; };
   trace("CHAOS_INPUT_HOOK " + Key.isDown(999));
   _root.netplayEnter = function(seed,level)
   {
      if (_root.netplayEntered == true) return false;
      _root.netplayEntered = true;
      _root.netplaySeed = Number(seed);
      _root.gotomainmenu = false;
      _root.gototest = false;
      _root.campaignmode = false;
      _root.gamemode = 1;
      _root.mapnumber = int(level);
      _root.playerlives = 5;
      _root.totalpoints = 10;
      _root.totallives = 5;
      _root.GAMEPAUSED = false;
      var save = SharedObject.getLocal("arenagamedata");
      save.data.cratearray = [true,true,true,true,true,true,true,true,true,true,true,true,true];
      save.data.crateON = true;
      save.data.powerON = true;
      for(var p=1;p<=4;p++)
      {
         _root["p"+p+"name"] = "P"+p;
         _root["p"+p+"color"] = p;
         _root["p"+p+"shirt"] = 1;
         _root["p"+p+"hat"] = 1;
         _root["p"+p+"face"] = p;
         _root["p"+p+"gun"] = 1;
         _root["p"+p+"perk"] = 1;
         _root["p"+p+"ptype"] = p<=2 ? 1 : 0;
         _root["p"+p+"team"] = p;
      }
      _root.gotoAndStop(10);
      return true;
   };
   _root.netplayObject = function(o)
   {
      if (o == undefined) return "-";
      var keys=[];
      for(var key in o)
      {
         var kind=typeof(o[key]);
         if(kind=="number"||kind=="string"||kind=="boolean")keys.push(key);
      }
      keys.sort();
      var out="x="+o._x+";y="+o._y+";sx="+o._xscale+";sy="+o._yscale+";frame="+o._currentframe+";visible="+o._visible;
      for(var i=0;i<keys.length;i++)out+=";"+keys[i]+"="+o[keys[i]];
      return out;
   };
   _root.netplayState = function()
   {
      var ev=_root.EVERYTHING;
      if(ev==undefined||ev.netplayHooked!=true)return "loading:"+_root._currentframe;
      var out="f="+_root.netplayFrame+"|map="+_root.mapnumber+"|mode="+_root.gamemode+"|paused="+_root.GAMEPAUSED;
      out+="|stats="+_root.pgsdata.join("/");
      out+="|engine:"+_root.netplayObject(ev);
      var names=[];
      for(var name in ev)if(typeof(ev[name])=="movieclip")names.push(name);
      names.sort();
      for(var j=0;j<names.length;j++)
      {
         var object=ev[names[j]];
         out+="|"+names[j]+":"+_root.netplayObject(object);
         if(names[j]=="player1"||names[j]=="player2")
         {
            out+="|"+names[j]+".hand1:"+_root.netplayObject(object.hand1);
            out+="|"+names[j]+".playeranim:"+_root.netplayObject(object.playeranim);
         }
      }
      // CP can rename several dropped crates to the same display name.
      // Enumerate live dynamic depths too so an older crate is never omitted.
      for(var d=4000;d<=4990;d++)
      {
         var particle=ev.getInstanceAtDepth(d);
         if(particle!=undefined)out+="|depth"+d+":"+_root.netplayObject(particle);
      }
      return out;
   };
   _root.netplayStatus = function()
   {
      var winner=_root.EVERYTHING.winner;
      if(_root.EVERYTHING.activeplayers.length==0&&_root.EVERYTHING.wintimer>=30)return 3;
      if(winner==undefined||winner==null)return 0;
      return winner._name=="player1"?1:(winner._name=="player2"?2:3);
   };
   var driver=_root.createEmptyMovieClip("__netplayDriver",1048570);
   driver.onEnterFrame=function()
   {
      var ev=_root.EVERYTHING;
      if(ev==undefined)return;
      if(ev.netplayHooked==true){_root.netplayFrame++;return;}
      if(ev.player1==undefined||ev.player2==undefined)return;
      ev.netplayHooked=true;
      trace("CHAOS_FACTION_READY");
   };
   flash.external.ExternalInterface.addCallback("netplayEnter",_root,_root.netplayEnter);
   flash.external.ExternalInterface.addCallback("netplayInput",_root,_root.netplayInput);
   flash.external.ExternalInterface.addCallback("netplayState",_root,_root.netplayState);
   flash.external.ExternalInterface.addCallback("netplayStatus",_root,_root.netplayStatus);
   trace("CHAOS_FACTION_BRIDGE_READY");
}
