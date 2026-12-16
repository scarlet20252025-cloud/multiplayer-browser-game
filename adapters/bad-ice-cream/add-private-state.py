"""Add read-only authored inspectors to private local FFDec sources.

No original decompiled source is checked into the repository. These helpers
return private gameplay fields without changing the game's update methods.
"""
from pathlib import Path
import re, sys
source, target = map(Path, sys.argv[1:3])
count = 0
for file in (source / 'com/nitrome/badicecream').glob('*.as'):
    text = file.read_text(encoding='utf-8')
    fields = re.findall(r'(?:private|protected)\s+var\s+([A-Za-z_$][\w$]*)\s*:\s*([^;=]+)', text)
    fields = [(name,kind.strip()) for name,kind in fields
              if name not in {'bitmap','frameBitmaps','fastRender','localX','localY'}
              and kind.strip() not in {'BitmapData','Bitmap','Sprite','MovieClip','DisplayObject'}]
    if not fields:
        continue
    method = '\n      public function netplayPrivate_' + file.stem + '():Object\n      {\n         return {'
    method += ','.join('"'+name+'":'+name for name,_ in fields)
    method += '};\n      }\n'
    package_end = text.rstrip().rfind('}')
    class_end = text.rfind('}',0,package_end)
    text = text[:class_end] + method + text[class_end:]
    out = target / file.relative_to(source)
    out.parent.mkdir(parents=True,exist_ok=True)
    out.write_text(text,encoding='utf-8')
    count += 1
for name in ['Collectible','Walker','StaticObject']:
    file=source / ('com/nitrome/badicecream/'+name+'.as')
    out=target/file.relative_to(source)
    if not out.exists():
        out.parent.mkdir(parents=True,exist_ok=True)
        out.write_text(file.read_text(encoding='utf-8'),encoding='utf-8')
# FFDec regenerates protected namespaces for imported base classes. Import the
# complete descendant closure with them, or an untouched descendant can retain
# an old namespace reference (TeleportingCollectible.getTile on native level 24).
changed = {file.stem for file in target.rglob('*.as')}
files = list((source / 'com/nitrome/badicecream').glob('*.as'))
while True:
    added = False
    for file in files:
        text = file.read_text(encoding='utf-8')
        parent = re.search(r'\bclass\s+\w+\s+extends\s+(\w+)', text)
        if file.stem not in changed and parent and parent[1] in changed:
            out = target / file.relative_to(source)
            out.parent.mkdir(parents=True,exist_ok=True)
            out.write_text(text,encoding='utf-8')
            changed.add(file.stem)
            added = True
    if not added:
        break
# The platform owns results and replay/next-level controls. Preserve the native
# terminal result and score bookkeeping, without constructing the old popup's
# incompatible nested timeline font controls under the modern runtime.
file = source / 'com/nitrome/game/IngamePopup.as'
text = file.read_text(encoding='utf-8')
needle = 'public function open(param1:String) : void\n      {'
assert needle in text
text = text.replace(needle, needle + '''
         if(param1 == "failed" || param1 == "complete" || param1 == "completed" || param1 == "1p_win" || param1 == "2p_win" || param1 == "draw")
         {
            popupType = param1;
            stop();
            return;
         }
''')
out = target / file.relative_to(source)
out.parent.mkdir(parents=True,exist_ok=True)
out.write_text(text,encoding='utf-8')
print('Authored private-state helpers:',count)
