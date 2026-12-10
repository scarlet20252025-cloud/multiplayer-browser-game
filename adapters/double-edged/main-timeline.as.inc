      private var netplayRegistered:Boolean = false;
      private var netplayEntered:Boolean = false;
      private var netplayStarted:Boolean = false;
      private var netplayFrames:int = 0;
      private var netplayLevel:int = 1;
      private var netplayEndWait:int = 0;
      private var netplayLastKeys:Object = {};

      private function netplayBootstrap(event:Event):void
      {
         if (!netplayRegistered)
         {
            if (NitromeGame.level_id == null)
               NitromeGame.init(this,"doubleedged","squibbidee",12,[38,40,37,39,188,190,87,83,65,68,71,72]);
            if (!Controller.inited) { gotoAndStop(20); return; }
            netplayRegistered = true;
            ExternalInterface.addCallback("netplayEnter", netplayEnter);
            ExternalInterface.addCallback("netplayInput", netplayInput);
            ExternalInterface.addCallback("netplayState", netplayState);
            ExternalInterface.addCallback("netplayStatus", netplayStatus);
            trace("DOUBLE_EDGED_BRIDGE_READY");
         }
         if (!netplayEntered) return;
         if (!netplayStarted)
         {
            if (myFightingGame != null)
            {
               netplayStarted = true;
               netplayFrames = 0;
               var game:* = myFightingGame;
               game.netplayMainFrame = 0;
               trace("DOUBLE_EDGED_READY");
            }
            else if (Controller["netplayInfoReady"]()) gotoAndStop(130);
            return;
         }
         netplayFrames++;
         if (Controller.selectedLevel != netplayLevel || Controller.gameOver) netplayEndWait++;
      }

      public function netplayEnter(seed:Number, level:int):Boolean
      {
         if (netplayEntered || !Controller.inited || level < 1 || level > 12) return false;
         netplayEntered = true;
         netplayLevel = level;
         Controller.selectedLevel = level;
         Controller.startPlayers = 2;
         Controller.resetStats();
         Controller.loadSelectedLevel();
         return true;
      }

      public function netplayInput(a:int,b:int):Boolean
      {
         if (!netplayStarted) return false;
         var mapping:Array = [[37,39,38,40,188,190],[65,68,87,83,71,72]];
         var masks:Array = [a,b];
         for (var seat:int=0;seat<2;seat++)
         {
            var mask:int = masks[seat];
            if (mask & 64) mask |= 48;
            for (var i:int=0;i<6;i++)
            {
               var code:int = mapping[seat][i];
               var held:Boolean = (mask & (1 << i)) != 0;
               if (Boolean(netplayLastKeys[code]) == held) continue;
               netplayLastKeys[code] = held;
               stage.dispatchEvent(new KeyboardEvent(held ? "keyDown" : "keyUp",true,false,0,code));
            }
         }
         return true;
      }

      public function netplayState():String
      {
         if (!netplayStarted || myFightingGame == null) return "loading:"+currentFrame;
         var game:* = myFightingGame;
         return "f="+netplayFrames+"|level="+Controller.selectedLevel+"|outcome="+netplayStatus()+"|wait="+netplayEndWait+"|score="+Controller.totalScore+"|game="+game.netplaySnapshot();
      }

      public function netplayStatus():int
      {
         if (netplayEndWait < 30) return 0;
         return Controller.gameOver ? 2 : 1;
      }
