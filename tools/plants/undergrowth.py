"""林下的小植物:从侧面拍八丛,拼成四列两行一张。用法同 bake.py。"""
import sys,os
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from bake import *
root,out=sys.argv[1:3]
# 模型、挑哪几株、叠几株:荨麻和灌木的模型只有单独一枝,一丛要十来枝错开着叠。
PICK=[('fern_02',['_b'],1),('fern_02',['_c'],2),('fern_02',['_a','_d'],3),('nettle_plant',['tall_a','tall_b','medium_a'],15),('shrub_02',['_a','_b','_c','_d'],9),('shrub_02',['_d','_b','_a'],7),('shrub_03',['_a','_b','_c'],13),('shrub_04',['shrub_04'],1)]
rng=np.random.default_rng(5)
N=384; col=np.zeros((N*2,N*4,3)); alp=np.zeros((N*2,N*4))
for i,(m,names,many) in enumerate(PICK):
    ts=[Tree(f'{root}/{m}',p,strength=.25,G=32) for p in names]
    for t in ts:
        foot=t.P[t.P[:,1]<=np.quantile(t.P[:,1],.02)].mean(0); foot[1]=0; t.P-=foot; t.lo-=foot; t.hi-=foot
    r=max(float(np.abs(t.P[:,[0,2]]).max()) for t in ts); top=max(float(t.hi[1]) for t in ts); spread=min(r,top*.5)*.75 if many>1 else 0
    w=max(top*1.02,(r+spread)*2*(.8 if many>1 else 1.02))*.5; C=np.zeros((N,N,3)); K=np.zeros((N,N))
    for j in range(many):
        t=ts[j%len(ts)]; o=(rng.random()*2-1)*spread; s=1-.3*rng.random()*(many>1); b=t.shoot(around(rng.random()*6.3 if many>1 else 0),[(-w-o)/s,-.004,(w-o)/s,(w*2)/s-.004],-9,9,N,N,6)
        # 后面的先画、压暗一点,前面的盖上去。
        back=.55+.45*(j+1)/many; C=C*(1-b[...,7:8])+b[...,:3]*back; K=K*(1-b[...,7])+b[...,7]
    y,x=divmod(i,4); sl=(slice(y*N,y*N+N),slice(x*N,x*N+N)); h=(np.arange(N)[::-1]+.5)/N
    col[sl]=C/np.maximum(K,1e-4)[...,None]*(.45+.55*np.clip(h*2.2,0,1))[:,None,None]; A=K.copy(); A[:,:3]=A[:,-3:]=A[:3]=0; alp[sl]=cover(A)
    print(m,'格子宽(米)',round(w*2,2),'盖住',round(float(A.mean()),3),'均色',np.round((col[sl]*A[...,None]).sum((0,1))/A.sum(),3))
I=lambda a:Image.fromarray((np.clip(a,0,1)*255+.5).astype(np.uint8))
I(srgb(fill(col,(alp>.02).astype(float)))).save(f'{out}/undergrowth-color.webp',quality=82,method=6); I(alp).save(f'{out}/undergrowth-mask.webp',quality=75,method=6)
if len(sys.argv)>3: c=np.asarray(I(srgb(col))).copy(); c[alp<.5]=(120,140,170); Image.fromarray(c).save(sys.argv[3])
