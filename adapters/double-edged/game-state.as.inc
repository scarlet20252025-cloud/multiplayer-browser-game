      public var netplayMainFrame:int = 0;

      public function netplaySnapshot():String
      {
         var visited:Dictionary = new Dictionary(true);
         var budget:Object = {count:0};
         var proof:String = "p1="+[p1Character.xPos,p1Character.yPos,p1Character.zPos,p1Character.health,p1Character.mode,p1Character.currentFrame,p1Character.attackMove,p1Character.attackFrame].join(",");
         proof += "|p2="+[p2Character.xPos,p2Character.yPos,p2Character.zPos,p2Character.health,p2Character.mode,p2Character.currentFrame,p2Character.attackMove,p2Character.attackFrame].join(",");
         proof += "|enemies="+activeBaddies.length;
         var enemyPositions:Array=[];
         for each (var enemy:CharacterFinal in activeBaddies) enemyPositions.push([enemy.index,enemy.xPos,enemy.zPos,enemy.health,enemy.mode].join(","));
         proof += "|enemyPos="+enemyPositions.join("/");
         return "main="+netplayMainFrame+"|"+proof+"|"+netplayAtom(this,0,visited,budget);
      }

      private static function netplayAtom(value:*, depth:int, visited:Dictionary, budget:Object):String
      {
         if (value === null) return "null";
         if (value === undefined) return "undefined";
         if (value is Number || value is Boolean || value is String) return String(value);
         if (visited[value] !== undefined) return "@"+visited[value];
         if (depth > 32 || budget.count >= 12000) throw new Error("DOUBLE_EDGED_STATE_LIMIT");
         var id:int = ++budget.count;
         visited[value] = id;
         if (value is Array)
         {
            var items:Array=[];
            for (var i:int=0;i<value.length;i++) items.push(netplayAtom(value[i],depth+1,visited,budget));
            return "#"+id+"["+items.join(",")+"]";
         }
         var state:Object = {};
         if (value is DisplayObject)
         {
            state.pose=[value.x,value.y,value.visible,value.alpha,value.scaleX,value.scaleY];
            if (value is MovieClip) state.frame=value.currentFrame;
         }
         if ("netplayFields" in value)
         {
            state.base=value.netplayFields();
            if ("netplayFieldsCPU" in value) state.cpu=value.netplayFieldsCPU();
         }
         else if (getQualifiedClassName(value)=="Object") state=value;
         else state.type=getQualifiedClassName(value);
         for each (var method:String in NETPLAY_DECLARED)
            if (method in value) state[method]=value[method]();
         if (value is Point) state.point=[value.x,value.y];
         var keys:Array=[];
         for (var key:String in state) keys.push(key);
         keys.sort();
         var out:Array=[];
         for each (key in keys) out.push(key+":"+netplayAtom(state[key],depth+1,visited,budget));
         return "#"+id+"{"+out.join(";")+"}";
      }
