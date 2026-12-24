"""从 Poly Haven 下载 1k 的 glTF 模型(CC0)和单独放的透明通道。用法:python3 fetch.py <模型名…>,下到当前目录。"""
import json,sys,os,urllib.request,concurrent.futures as f
def one(u,p):
    os.makedirs(os.path.dirname(p),exist_ok=True)
    if not os.path.exists(p):
        r=urllib.request.Request(u,headers={'User-Agent':'curl/8'})
        with urllib.request.urlopen(r) as a, open(p+'.part','wb') as b:
            while c:=a.read(1<<20): b.write(c)
        os.rename(p+'.part',p)
for m in sys.argv[1:]:
    r=urllib.request.Request('https://api.polyhaven.com/files/'+m,headers={'User-Agent':'curl/8'})
    f0=json.load(urllib.request.urlopen(r)); g=f0['gltf']['1k']['gltf']
    js=[(g['url'],f'{m}/{m}.gltf')]
    for k,v in g['include'].items():
        assert '..' not in k and not k.startswith('/')
        js.append((v['url'],f'{m}/{k}'))
    for k,v in f0.items():
        if k.lower().endswith('alpha'):
            u=v['1k']['png']['url']; js.append((u,f'{m}/textures/{os.path.basename(u)}'))
    with f.ThreadPoolExecutor(6) as e: list(e.map(lambda a:one(*a),js))
    print(m,sum(os.path.getsize(p) for _,p in js)//10**6,'MB',flush=True)
