"""Experimental finite timeline raster cache. Private generated sources only.

Cache slow vector draws by the exact current timeline/child transform tree.
Unknown bitmap/text/filter/mask content and nonintegral destinations keep the
original draw path. Animation scripts and updates always execute normally.
Requires exact state + raster A/B before adoption; never enabled by default.
"""
from pathlib import Path
import sys

target = Path(sys.argv[1]) / 'com/nitrome/badicecream/Renderable.as'
text = target.read_text(encoding='utf-8')
anchor = '            Controller.level.bitmapData.draw(this,new Matrix(1,0,0,1,x + Math.floor(Controller.level.cameraX),y + Math.floor(Controller.level.cameraY)),this.transform.colorTransform);'
assert text.count(anchor) == 1
text = text.replace('   import flash.display.DisplayObject;', '   import flash.display.DisplayObject;\n   import flash.display.DisplayObjectContainer;\n   import flash.display.Shape;\n   import flash.utils.getQualifiedClassName;')
text = text.replace(anchor, '            if(!netplaySpriteRaster())\n' + anchor)
methods = '''
      private static var netplaySpriteCache:Object = {};
      private static var netplaySpriteBytes:int = 0;

      private static function netplayVisualKey(object:DisplayObject,root:Boolean=false,depth:int=0):String
      {
         if(!object || !object.transform || depth>8 || object.mask || (object.filters && object.filters.length) || object.blendMode!="normal")return null;
         if(!(object is MovieClip) && !(object is Shape))return null;
         var key:String = getQualifiedClassName(object) + ":" + object.visible;
         if(object is MovieClip)key += ":" + MovieClip(object).currentFrame;
         if(!root)
         {
            var matrix:Matrix = object.transform.matrix;
            if(!matrix)return null;
            key += ":" + matrix.a + "," + matrix.b + "," + matrix.c + "," + matrix.d + "," + matrix.tx + "," + matrix.ty;
         }
         var color:ColorTransform = object.transform.colorTransform;
         if(!color)return null;
         key += ":" + color.redMultiplier + "," + color.greenMultiplier + "," + color.blueMultiplier + "," + color.alphaMultiplier + "," + color.redOffset + "," + color.greenOffset + "," + color.blueOffset + "," + color.alphaOffset;
         if(object is DisplayObjectContainer)
         {
            var container:DisplayObjectContainer = DisplayObjectContainer(object);
            for(var i:int=0;i<container.numChildren;i++)
            {
               var childKey:String = netplayVisualKey(container.getChildAt(i),false,depth+1);
               if(childKey===null)return null;
               key += "[" + childKey + "]";
            }
         }
         return key;
      }

      private function netplaySpriteRaster():Boolean
      {
         var atX:Number = x + Math.floor(Controller.level.cameraX);
         var atY:Number = y + Math.floor(Controller.level.cameraY);
         if(atX!=int(atX) || atY!=int(atY))return false;
         var key:String = netplayVisualKey(this,true);
         if(key===null)return false;
         var stamp:Object = netplaySpriteCache[key];
         if(!stamp)
         {
            var bounds:Rectangle = getBounds(this);
            var left:int = Math.floor(bounds.x)-1;
            var top:int = Math.floor(bounds.y)-1;
            var width:int = Math.ceil(bounds.right)-left+1;
            var height:int = Math.ceil(bounds.bottom)-top+1;
            if(width<1 || height<1 || width>256 || height>256)return false;
            if(netplaySpriteBytes + width*height*4 > 8388608)
            {
               for each(var old:Object in netplaySpriteCache)old.pixels.dispose();
               netplaySpriteCache = {};netplaySpriteBytes = 0;
            }
            var pixels:BitmapData = new BitmapData(width,height,true,0);
            pixels.draw(this,new Matrix(1,0,0,1,-left,-top),transform.colorTransform);
            stamp = {pixels:pixels,left:left,top:top};
            netplaySpriteCache[key] = stamp;netplaySpriteBytes += width*height*4;
         }
         Controller.level.bitmapData.copyPixels(stamp.pixels,stamp.pixels.rect,new Point(atX+stamp.left,atY+stamp.top),null,null,true);
         return true;
      }

'''
assert text.count('      public function render() : void') == 1
text = text.replace('      public function render() : void', methods + '      public function render() : void')
target.write_text(text,encoding='utf-8')
print('Generated experimental finite timeline raster cache:',target)
