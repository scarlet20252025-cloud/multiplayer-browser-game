"""Author-owned removal of the original two-tick movement-start gate.

This is an intentional input-response change, not an original-byte-equivalent
optimization. Four keyUpdate direction branches retain checkWalkable, viewport
bounds, walk(direction), original movement speed, collision, shooting guards
and native frame progression. No coordinates or gameplay end flags are written.

Usage: responsive-input.py PRIVATE_PLAYER_SOURCE PRIVATE_OUTPUT
"""
from pathlib import Path
import sys
source,target=map(Path,sys.argv[1:3])
text=source.read_text(encoding='utf-8').replace('\r\n','\n')
start=text.index('      private function keyUpdate() : void')
end=text.index('\n      ',text.index('\n      }',start)+8)
section=text[start:end]
for direction in ('LEFT','RIGHT','UP','DOWN'):
    anchor=f'if(turnTimer >= 2 && checkWalkable({direction}))'
    if section.count(anchor)!=1:raise ValueError('Unexpected original direction gate: '+direction)
    section=section.replace(anchor,f'if(checkWalkable({direction}))',1)
text=text[:start]+section+text[end:]
target.parent.mkdir(parents=True,exist_ok=True)
target.write_text(text,encoding='utf-8')
print('Generated private immediate movement controls:',target)
