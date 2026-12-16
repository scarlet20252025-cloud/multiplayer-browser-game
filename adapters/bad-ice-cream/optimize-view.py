"""Generate an experimental private GPU-blit Renderable from a private export.

Usage: python adapters/bad-ice-cream/optimize-view.py SOURCE.as TARGET.as

Only authored transformations are stored here. The input/output are private
local FFDec sources; they must differ. No published/stable SWF is modified.

The only two copyPixels calls in this class copy the complete source bitmap,
with null alpha bitmap/point and mergeAlpha=true, into Level's nontransparent
550x550 target. A normal BitmapData.draw of that same bitmap uses source-over
alpha too. The generated helper uses an integer destination (copyPixels pixel
alignment), an untranslated source origin, no scale, no color transform and
no smoothing. Whole-bitmap source bounds are the clip: there is no cropped
source rectangle to reinterpret. Partial-alpha shadows already use draw and
are left unchanged. This is not a generic copyPixels replacement and must
not be applied to mergeAlpha=false, alpha-mask, cropped or transparent-target
paths without separate semantics work.

GPU/CPU alpha rounding can still differ at low alpha. Full semantic-state A/B
and actual original-art screenshot comparisons are required before publishing.
Original update/timeline methods, object positions, shadow alpha, order, tile
invalidation and all gameplay are left unchanged. This candidate cannot be
called visually equivalent solely because its full gameplay state matches.
"""
from pathlib import Path
import argparse


def once(text: str, anchor: str, replacement: str) -> str:
    count = text.count(anchor)
    if count != 1:
        raise ValueError(f"Expected one Renderable anchor, found {count}: {anchor[:80]}")
    return text.replace(anchor, replacement, 1)


def optimize(text: str) -> str:
    text = text.replace("\r\n", "\n")
    if "netplayGpuBlit" in text:
        raise ValueError("Renderable already contains the experimental GPU blit")
    if text.count(".copyPixels(") != 2:
        raise ValueError("Expected exactly the two audited full-rectangle copies")
    text = once(
        text,
        "Controller.level.bitmapData.copyPixels(bitmap,bitmap.rect,new Point(x + Math.floor(Controller.level.cameraX) + localX,y + Math.floor(Controller.level.cameraY) + localY),null,null,true);",
        "netplayGpuBlit(bitmap,new Point(x + Math.floor(Controller.level.cameraX) + localX,y + Math.floor(Controller.level.cameraY) + localY));",
    )
    text = once(
        text,
        "Controller.level.bitmapData.copyPixels(shadowDoublesize,shadowDoublesize.rect,_loc1_,null,null,true);",
        "netplayGpuBlit(shadowDoublesize,_loc1_);",
    )
    return once(
        text,
        "      public function render() : void",
        "      // Experimental source-over blit into the original opaque canvas.\n"
        "      // Both audited callers copy source.rect with mergeAlpha=true.\n"
        "      private static function netplayGpuBlit(source:BitmapData,destination:Point):void\n"
        "      {\n"
        "         var pixelX:int = int(destination.x);\n"
        "         var pixelY:int = int(destination.y);\n"
        "         Controller.level.bitmapData.draw(source,new Matrix(1,0,0,1,pixelX,pixelY),null,null,null,false);\n"
        "      }\n\n"
        "      public function render() : void",
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("target", type=Path)
    args = parser.parse_args()
    if args.source.resolve() == args.target.resolve():
        parser.error("source and target must differ; stable input is read-only")
    patched = optimize(args.source.read_text(encoding="utf-8"))
    args.target.parent.mkdir(parents=True, exist_ok=True)
    args.target.write_text(patched, encoding="utf-8")
    print("Generated experimental private GPU-blit Renderable:", args.target)


if __name__ == "__main__":
    main()
