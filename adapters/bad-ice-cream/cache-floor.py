"""Author-owned, opt-in raster cache for the original immutable terrain floor.

Only the first, non-wall Tile pass of Level.render is cached. IceTile objects,
actors, shadows, animated decorations, row occlusion and all game updates remain
on their original paths. Tile.create initializes its bitmap/position, and the
original Tile.wall assignments occur only during map/static-object construction.
The cache uses the same source bitmap, row-major order, mergeAlpha=true and
integer coordinates as the original floor copies. Fractional coordinates,
non-fast-render terrain or oversized rasters cause a permanent per-level
fallback to the untouched original pass. Camera scroll is an integer copy of
the world raster; no GPU draw, scaling or alpha reinterpretation is introduced.

Usage: cache-floor.py ORIGINAL_EXPORT_ROOT PRIVATE_PATCH_ROOT
The original export is read-only; only the private generated import tree changes.
"""
from pathlib import Path
import sys

source, patch = map(Path, sys.argv[1:3])
if source.resolve() == patch.resolve():
    raise ValueError('The original export and private patch tree must differ')

def once(text, old, new):
    if text.count(old) != 1:
        raise ValueError('Unexpected original floor-cache anchor: '+old[:90])
    return text.replace(old,new,1)

relative=Path('com/nitrome/badicecream')
file=patch/relative/'Renderable.as'
text=file.read_text(encoding='utf-8')
text=once(text,'      public function render() : void', '''      // Read-only raster access for the immutable floor pass. Never called for
      // IceTile/actors, and does not change the original animation or bitmap.
      public function netplayFloorPixels():BitmapData
      {
         return fastRender ? bitmap : null;
      }
      public function netplayFloorPosition():Point
      {
         return new Point(x + localX,y + localY);
      }

      public function render() : void''')
file.write_text(text,encoding='utf-8')

file=patch/relative/'Level.as'
text=(file if file.exists() else source/relative/'Level.as').read_text(encoding='utf-8')
text=once(text,'   import flash.net.URLLoader;', '   import flash.net.URLLoader;\n   import flash.geom.Point;\n   import flash.geom.Rectangle;')
text=once(text,'      public var bitmapData:BitmapData;', '''      public var bitmapData:BitmapData;
      // Presentation-only cache; no gameplay field or private inspector changes.
      private var netplayFloorRaster:BitmapData;
      private var netplayFloorTried:Boolean = false;
      private var netplayFloorX:int;
      private var netplayFloorY:int;''')
# FFDec exports this computed-constructor expression in syntax its importer
# does not accept. An explicit local Class preserves the identical selection.
text=once(text,'      private function addPlayer(param1:Number, param2:Number, param3:Number) : void\n      {',
          '      private function addPlayer(param1:Number, param2:Number, param3:Number) : void\n      {\n         var netplayPlayerClass:Class;')
for player in (1,2):
    expression=f'player{player} = new [PlayerVanilla,PlayerStrawberry,PlayerChocolate][Controller.startPlayer{player}Type]();'
    replacement=f'netplayPlayerClass = [PlayerVanilla,PlayerStrawberry,PlayerChocolate][Controller.startPlayer{player}Type];\n            player{player} = new netplayPlayerClass();'
    text=once(text,expression,replacement)
anchor='''         _loc2_ = 0;
         while(_loc2_ < tileGrid.gridHeight)
         {
            _loc1_ = 0;
            while(_loc1_ < tileGrid.gridWidth)
            {
               _loc3_ = tileGrid.getTile(_loc1_,_loc2_);
               if(Boolean(_loc3_) && !_loc3_.wall)
               {
                  _loc3_.render();
               }
               _loc1_++;
            }
            _loc2_++;
         }
         for each(_loc3_ in tileGrid.list)'''
text=once(text,anchor,'''         if(!netplayPaintFloor())
         {
'''+anchor.split('         for each')[0]+'''         }
         for each(_loc3_ in tileGrid.list)''')
methods='''      private function netplayPaintFloor():Boolean
      {
         if(!netplayFloorTried)netplayBuildFloor();
         if(!netplayFloorRaster)return false;
         bitmapData.copyPixels(netplayFloorRaster,netplayFloorRaster.rect,
            new Point(netplayFloorX + Math.floor(cameraX),netplayFloorY + Math.floor(cameraY)));
         return true;
      }

      private function netplayBuildFloor():void
      {
         netplayFloorTried = true;
         var stamps:Array = [];
         var left:Number = 0;
         var top:Number = 0;
         var right:Number = tileGrid.gridWidth * TILE_SIZE;
         var bottom:Number = tileGrid.gridHeight * TILE_SIZE;
         for(var row:int=0;row<tileGrid.gridHeight;row++)
            for(var column:int=0;column<tileGrid.gridWidth;column++)
            {
               var tile:Tile = tileGrid.getTile(column,row);
               if(!tile || tile.wall || !tile.visible)continue;
               var pixels:BitmapData = tile.netplayFloorPixels();
               var at:Point = tile.netplayFloorPosition();
               if(!pixels || !isFinite(at.x) || !isFinite(at.y) || at.x!=int(at.x) || at.y!=int(at.y))return;
               stamps.push([pixels,at]);
               left = Math.min(left,at.x);top = Math.min(top,at.y);
               right = Math.max(right,at.x+pixels.width);bottom = Math.max(bottom,at.y+pixels.height);
            }
         var width:int = int(right-left);
         var height:int = int(bottom-top);
         if(width<=0 || height<=0 || width>2048 || height>2048 || width*height>4194304)return;
         netplayFloorX = int(left);netplayFloorY = int(top);
         netplayFloorRaster = new BitmapData(width,height,false,4294377214);
         for each(var stamp:Array in stamps)
            netplayFloorRaster.copyPixels(stamp[0],stamp[0].rect,
               new Point(stamp[1].x-left,stamp[1].y-top),null,null,true);
      }

'''
text=once(text,'      public function render() : void',methods+'      public function render() : void')
text=once(text,'      public function destroy() : void\n      {', '''      public function destroy() : void
      {
         if(netplayFloorRaster){netplayFloorRaster.dispose();netplayFloorRaster=null;}''')
file.write_text(text,encoding='utf-8')
print('Generated private immutable floor raster cache:',file)
