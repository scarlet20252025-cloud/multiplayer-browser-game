stop();
// Authored integration only. Import this one action into a privately supplied SWF.
// ExternalInterface.addCallback in AS2 takes (name, instance, method).
if (_root.netplayInstalled != true)
{
   _root.netplayInstalled = true;
   _root.netplayFrame = 0;
   _root.netplayEndWait = 0;
   _root.netplayOutcome = 0;
   _root.netplayMasks = [0, 0];
   _root.netplayInput = function(a, b)
   {
      _root.netplayMasks = [int(a), int(b)];
      return true;
   };
   _root.netplayEnter = function(seed, level)
   {
      if (_root.netplayEntered == true) return false;
      _root.netplayEntered = true;
      _root.netplaySeed = Number(seed);
      _root.gcs = "hjsmga_";
      _root.sf = new com.nitrome.game.SaveFunctions();
      _root.sf.init();
      _root.gsf = new com.nitrome.game.GameSaveFunctions();
      _root.player_num = 2;
      _root.selected_level = int(level);
      _root.score = 0;
      _root.gotoAndStop(90);
      return true;
   };
   // Canonical primitive fields plus all three collision grids. No mutating getters.
   _root.netplayObject = function(o)
   {
      if (o == undefined) return "-";
      var keys = [];
      for (var k in o)
      {
         var t = typeof(o[k]);
         if (t == "number" || t == "string" || t == "boolean") keys.push(k);
      }
      keys.sort();
      var out = "x=" + o._x + ";y=" + o._y + ";frame=" + o._currentframe + ";visible=" + o._visible;
      for (var i = 0; i < keys.length; i++) out += ";" + keys[i] + "=" + o[keys[i]];
      if (o.timer != undefined && o.timer != o) out += ";timer:{" + _root.netplayObject(o.timer) + "}";
      return out;
   };
   _root.netplayState = function()
   {
      var gh = _root.game_holder;
      if (gh == undefined || gh.map_holder.player == undefined) return "loading:" + _root._currentframe;
      var out = "f=" + _root.netplayFrame + "|main=" + _root.netplayMainFrame + "|level=" + _root.selected_level + "|score=" + _root.score + "|paused=" + _root.game_paused + "|complete=" + _root.level_complete + "|endWait=" + _root.netplayEndWait + "|outcome=" + _root.netplayOutcome;
      out += "|engine:" + _root.netplayObject(gh);
      var names = [];
      for (var n in gh.map_holder)
      {
         if (typeof(gh.map_holder[n]) == "movieclip") names.push(n);
      }
      names.sort();
      for (var j = 0; j < names.length; j++) out += "|" + names[j] + ":" + _root.netplayObject(gh.map_holder[names[j]]);
      out += "|tiles=" + gh.level_map.join("/") + "|tileNames=" + gh.level_map_tiles.join("/") + "|players=" + gh.level_map_players.join("/") + "|movers=" + gh.level_map_movers.join("/");
      return out;
   };
   _root.netplayStatus = function()
   {
      return _root.netplayEndWait >= 25 ? _root.netplayOutcome : 0;
   };
   // A separate clip survives root timeline handlers installed by the original game.
   var driver = _root.createEmptyMovieClip("__netplayDriver", 1048570);
   driver.onEnterFrame = function()
   {
      var gh = _root.game_holder;
      if (gh == undefined || gh.map_holder.player == undefined) return;
      if (gh.netplayHooked == true)
      {
         _root.netplayFrame++;
         var mh = gh.map_holder;
         if (_root.level_complete == true || mh.player.cheering == true || mh.player2.cheering == true) _root.netplayOutcome = 1;
         else if (mh.player.dead == true && mh.player2.dead == true) _root.netplayOutcome = 2;
         if (_root.netplayOutcome != 0) _root.netplayEndWait++;
         return;
      }
      gh.netplayHooked = true;
      _root.netplayMainFrame = 0;
      gh.onKeyDown = function() {};
      gh.onKeyUp = function() {};
      gh.getDirPressed = function(pn)
      {
         var mask = _root.netplayMasks[pn - 1];
         return (mask & 1) != 0 ? "LEFT" : ((mask & 2) != 0 ? "RIGHT" : ((mask & 4) != 0 ? "UP" : ((mask & 8) != 0 ? "DOWN" : "")));
      };
      gh.getSpacePressed = function(pn) { return (_root.netplayMasks[pn - 1] & 16) != 0; };
      var main = gh.main;
      gh.main = function()
      {
         // Responsive controls: keep the original target/collision/movement
         // code, but do not spend two logic ticks turning in place first.
         if (_root.game_paused != true && _root.level_complete != true)
         {
            for (var pn = 1; pn <= 2; pn++)
            {
               var player = this.map_holder[pn == 1 ? "player" : "player2"];
               if (player.dead != true && player.cheering != true && player.moving != true && player.slipping != true && player.eating != true && player.spitting != true && this.getSpacePressed(pn) != true)
               {
                  var desired = this.getDirPressed(pn);
                  if (desired != "")
                  {
                     player.dir = desired;
                     player.turning = false;
                     player.turn_count = 0;
                  }
               }
            }
         }
         main.apply(this, arguments);
         _root.netplayMainFrame++;
      };
      trace("SQUARE_MEAL_READY");
   };
   flash.external.ExternalInterface.addCallback("netplayEnter", _root, _root.netplayEnter);
   flash.external.ExternalInterface.addCallback("netplayInput", _root, _root.netplayInput);
   flash.external.ExternalInterface.addCallback("netplayState", _root, _root.netplayState);
   flash.external.ExternalInterface.addCallback("netplayStatus", _root, _root.netplayStatus);
   trace("SQUARE_MEAL_BRIDGE_READY");
}
