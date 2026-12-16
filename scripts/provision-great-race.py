"""Build private original-art resources for the Kingsoft Great Race browser port.

The input binaries remain private. This script reads PE resources only; it does
not run/register any executable, installer, updater or DirectPlay component.
Requires Python pefile/Pillow. Never substitutes generated illustrations.
"""
from pathlib import Path
import argparse,hashlib,io,json,re,shutil,struct
import pefile
from PIL import Image,ImageOps

EXPECTED={'TypeGame.exe':'09c842e82b1d9ab580f0e40095adfe8aba6e350c922526c339b466b531b8a479',
'game/GameRes.dll':'4d07ac608faef9e2ccdaaed62f5c0cf2d30606e9f32e7818ec82a363bf328e56',
'game/GameSnd.dll':'162a4fb96e844d2a233056c81616a2f3faa6ff3120018d3409ce3c267d4d6fd7'}

def digest(data): return hashlib.sha256(data).hexdigest()
def resources(file,kind):
    pe=pefile.PE(str(file))
    for group in pe.DIRECTORY_ENTRY_RESOURCE.entries:
        if (str(group.name) if group.name else group.id)!=kind: continue
        for item in group.directory.entries:
            entry=item.directory.entries[0].data.struct
            yield str(item.name) if item.name else str(item.id),pe.get_data(entry.OffsetToData,entry.Size)

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source',default='local/great-race/original')
    parser.add_argument('--output',required=True)
    args=parser.parse_args();source=Path(args.source).resolve();out=Path(args.output).resolve()
    if out==source or out.is_relative_to(source) or source.is_relative_to(out): raise ValueError('Separate output required')
    for name,sha in EXPECTED.items():
        if digest((source/name).read_bytes())!=sha: raise ValueError('Original version mismatch: '+name)
    out.mkdir(parents=True,exist_ok=False);(out/'assets').mkdir()
    images={};audio={};cover=None
    def save(data,ext):
        name='assets/'+digest(data)[:20]+ext;(out/name).write_bytes(data);return name
    rows={(0,0):3,(0,1):3,(0,2):6,(0,3):4,(1,0):4,(1,1):3,(1,2):4,(1,3):4}
    for name,data in resources(source/'game/GameRes.dll',2):
        if not name.startswith('POLICE_'): continue
        hs=struct.unpack_from('<I',data)[0];bits=struct.unpack_from('<H',data,14)[0]
        comp=struct.unpack_from('<I',data,16)[0];colors=struct.unpack_from('<I',data,32)[0]
        palette=(colors or (1<<bits)) if bits<=8 else colors
        offset=14+hs+palette*4+(12 if hs==40 and comp==3 else 0)
        image=Image.open(io.BytesIO(struct.pack('<2sIHHI',b'BM',14+len(data),0,0,offset)+data))
        if name=='POLICE_MAINMENU_BG':
            cover=ImageOps.fit(image.convert('RGB'),(640,360),method=Image.Resampling.LANCZOS)
        sprite=re.fullmatch(r'POLICE_([01])_([0-3])_([0-3])',name)
        if sprite:
            rgba=image.convert('RGBA');key=image.getpixel((0,0))
            rgba.putalpha(Image.new('L',image.size,255))
            alpha=Image.new('L',image.size);alpha.putdata([0 if pixel==key else 255 for pixel in image.get_flattened_data()]);rgba.putalpha(alpha);image=rgba
        data_out=io.BytesIO();image.save(data_out,format='PNG',optimize=True)
        record={'file':save(data_out.getvalue(),'.png'),'width':image.width,'height':image.height}
        if sprite:
            role,mode,direction=map(int,sprite.groups());nrows=rows[(role,mode)]
            if image.width%3 or image.height%nrows:raise ValueError('Sprite geometry changed: '+name)
            record.update(role=role,mode=mode,direction=direction,columns=3,rows=nrows,frameWidth=image.width//3,frameHeight=image.height//nrows,frames=3*nrows)
        images[name]=record
    for name,data in resources(source/'game/GameSnd.dll','WAVE'):
        if not data.startswith(b'RIFF'):raise ValueError('Unexpected original audio resource')
        audio[name]={'file':save(data,'.wav'),'bytes':len(data)}
    articles=[]
    for file in sorted((source/'Data/English/E_General').glob('*.txt'),key=lambda p:p.name.casefold()):
        data=file.read_bytes()
        try:text=data.decode('utf-8-sig')
        except UnicodeDecodeError:text=data.decode('gb18030')
        text=re.sub(r'\s+',' ',text).strip()
        if not text or len(text)>20000:raise ValueError('Invalid passage')
        articles.append({'id':len(articles),'title':file.stem,'text':text,'sourceSha256':digest(data)})
    if len(images)<45 or not articles:raise ValueError('Incomplete original assets')
    if cover is None:raise ValueError('Original menu cover missing')
    cover.save(out/'cover.webp',format='WEBP',quality=90,method=6)
    content={'articles':articles,'source':{'edition':'Kingsoft TypeGame 2010 / Great Race','binaries':EXPECTED}}
    (out/'assets.json').write_text(json.dumps({'images':images,'audio':audio},ensure_ascii=False,indent=2),encoding='utf-8')
    (out/'content.json').write_text(json.dumps(content,ensure_ascii=False,indent=2),encoding='utf-8')
    (out/'levels.json').write_text(json.dumps({'levels':[{'id':0,'title':'双人追逐','type':'typing'}]},ensure_ascii=False),encoding='utf-8')
    for shared in ['protocol.mjs','rules.mjs']:
        file=Path(__file__).resolve().parent.parent/'adapters/great-race'/shared
        if file.is_file():shutil.copyfile(file,out/shared)
    for file in (Path(__file__).resolve().parent.parent/'adapters/great-race/web').iterdir():
        if file.is_file():shutil.copyfile(file,out/file.name)
    (out/'source-build.json').write_text(json.dumps({'originalBinaries':EXPECTED,'images':len(images),'sounds':len(audio),'articles':len(articles),'method':'PE bitmap/WAVE extraction; no original executable execution'},indent=2),encoding='utf-8')
    print(json.dumps({'output':str(out),'images':len(images),'sounds':len(audio),'articles':len(articles)}))
if __name__=='__main__':main()
