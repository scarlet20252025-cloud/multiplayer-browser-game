"""Generate authored read-only state accessors in private local decompiler output."""
from pathlib import Path
import re, sys, json
source, target = map(Path, sys.argv[1:3])
count = 0
for file in (source / 'com/nitrome/flipside').rglob('*.as'):
    text = file.read_text(encoding='utf-8')
    fields = re.findall(r'(?:private|protected)\s+var\s+([^:;=]+)\s*:\s*([^;=]+)', text)
    fields = [(name.strip(), kind.strip()) for name,kind in fields
              if kind.strip() not in {'BitmapData','Bitmap','Sprite','MovieClip','DisplayObject','Matrix'}]
    if not fields:
        continue
    method = '\n      public function netplayPrivate_' + file.stem + '():Object\n      {\n         return {'
    method += ','.join(json.dumps(str(index))+':'+name for index,(name,_) in enumerate(fields))
    method += '};\n      }\n'
    package_end = text.rstrip().rfind('}')
    class_end = text.rfind('}',0,package_end)
    text = text[:class_end] + method + text[class_end:]
    out = target / file.relative_to(source)
    out.parent.mkdir(parents=True,exist_ok=True)
    out.write_text(text,encoding='utf-8')
    count += 1
print('Authored private-state helpers:',count)
