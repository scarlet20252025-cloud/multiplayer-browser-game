"""Generate a private Viewport patch from an existing private FFDec export.

Usage:
    python adapters/rotate-racer/optimize-view.py SOURCE.as TARGET.as
    python adapters/rotate-racer/optimize-view.py SOURCE.as TARGET.as --replay-skip
    python adapters/rotate-racer/optimize-view.py SOURCE.as TARGET.as --gpu-blit

Only authored transformations are stored here; the original class stays local.
SOURCE and TARGET must differ. This tool never edits a SWF or a published pack.

The original renderer interleaves CPU getPixel sampling and GPU BitmapData.draw
for decorative flares. Each subsequent sample can force another GPU readback.
The patch samples all flares against one pre-flare scene, then draws the same
bitmaps, matrices, blend mode and order as before. RGB thresholds and occlusion
strength calculations remain unchanged. Overlapping decorative flares no longer
affect later flares' occlusion samples: they share the same frame's occlusion
base. This is a deliberate rendering change, not a physics or gameplay change.

--replay-skip additionally exposes `netplaySkipDraw:Boolean = false` and guards
only the viewport paint method. It is an opt-in interface; no host/runtime here
sets it. A future replay driver must restore false and repaint at its final
frame. Physics, Level.advance and native frame counting remain outside this
method. Original state equality and visual checks are still required before
publishing either optimization.

--gpu-blit is a separate opt-in experiment, off by default. It replaces the
single copyPixels blit with a GPU BitmapData.draw using the same original
bitmap and translated position, without smoothing. This avoids alternating
GPU draws and CPU blits in the main scene. The original nontransparent target's
copyPixels semantics and draw's GPU alpha composition can differ subtly.
Screenshot and full semantic-state A/B checks are mandatory before release;
this flag neither replaces artwork nor changes any physics operation.
"""

from pathlib import Path
import argparse


def replace_once(text: str, needle: str, replacement: str, label: str) -> str:
    count = text.count(needle)
    if count != 1:
        raise ValueError(f"Viewport {label}: expected one anchor, found {count}")
    return text.replace(needle, replacement, 1)


def optimize(text: str, replay_skip: bool = False, gpu_blit: bool = False) -> str:
    text = text.replace("\r\n", "\n")
    if "netplayFlareDrawQueue" in text or "netplaySkipDraw" in text:
        raise ValueError("Viewport already contains a netplay rendering patch")
    pixel = text.find("target.getPixel(_loc23_,_loc24_)")
    if pixel < 0:
        raise ValueError("Viewport occlusion sampler not found")
    start = text.rfind("      public function ", 0, pixel)
    end = text.find("      public function drawRotated(", pixel)
    if start < 0 or end < 0:
        raise ValueError("Viewport paint method boundaries not found")
    method = text[start:end]
    method = replace_once(
        method,
        "         var _loc30_:Matrix = null;",
        "         var _loc30_:Matrix = null;\n"
        "         // Sample a single pre-flare occlusion base before GPU draws.\n"
        "         var netplayFlareDrawQueue:Array = [];",
        "queue declaration",
    )
    method = replace_once(
        method,
        '                           target.draw(_loc29_.bitmapData,_loc30_,null,"screen");',
        "                           netplayFlareDrawQueue.push([_loc29_.bitmapData,_loc30_]);",
        "deferred flare draw",
    )
    method = replace_once(
        method,
        "            _loc6_++;\n         }\n      }",
        "            _loc6_++;\n         }\n"
        "         // Preserve the original flare bitmap, matrix and draw order.\n"
        "         for each (var netplayFlare:Array in netplayFlareDrawQueue)\n"
        '            target.draw(netplayFlare[0],netplayFlare[1],null,"screen");\n'
        "      }",
        "queued draw flush",
    )
    if replay_skip:
        # Guard after local declarations, so the authored source stays valid AS3
        # and skips neither native engine advancement nor physics substeps.
        method = replace_once(
            method,
            "         _loc1_ = new Point();",
            "         if (netplaySkipDraw) return;\n         _loc1_ = new Point();",
            "optional replay guard",
        )
    text = text[:start] + method + text[end:]
    if gpu_blit:
        text = replace_once(
            text,
            "         target.copyPixels(_loc4_.bitmapData,_loc4_.bitmapRect,new Point(param2 + _loc4_.dx,param3 + _loc4_.dy));",
            "         // Opt-in GPU blit; verify alpha composition against the original.\n"
            "         target.draw(_loc4_.bitmapData,new Matrix(1,0,0,1,param2 + _loc4_.dx,param3 + _loc4_.dy),null,null,null,false);",
            "optional GPU blit",
        )
    if replay_skip:
        text = replace_once(
            text,
            "      public var target:BitmapData;",
            "      public var target:BitmapData;\n\n"
            "      // A replay driver may suppress paint; default play is unchanged.\n"
            "      public var netplaySkipDraw:Boolean = false;",
            "optional replay interface",
        )
    return text


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("target", type=Path)
    parser.add_argument("--replay-skip", action="store_true")
    parser.add_argument("--gpu-blit", action="store_true")
    args = parser.parse_args()
    if args.source.resolve() == args.target.resolve():
        parser.error("source and target must differ; original source is read-only")
    original = args.source.read_text(encoding="utf-8")
    patched = optimize(original, args.replay_skip, args.gpu_blit)
    args.target.parent.mkdir(parents=True, exist_ok=True)
    args.target.write_text(patched, encoding="utf-8")
    print("Generated private batched-flare Viewport:", args.target)


if __name__ == "__main__":
    main()
