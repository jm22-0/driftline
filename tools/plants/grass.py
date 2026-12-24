"""草丛:从正面拍八丛,拼成一张。用法同 bake.py。"""
import sys,os
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from bake import *
root,out=sys.argv[1:3]
# 每格 256²,放 0.34 米宽:真草丛就这么大,游戏里再放大成一丛深草。
PICK=[('grass_medium_01',x) for x in('tall_a','tall_b','tall_c','large_a','large_b','mid_a')]+[('grass_medium_02','_d'),('grass_medium_02','_e')]
N=256; col=np.zeros((N*2,N*4,3)); alp=np.zeros((N*2,N*4))
for i,(m,p) in enumerate(PICK):
    t=Tree(f'{root}/{m}',p,strength=.02,G=24); w=max(t.hi[1],(t.hi[0]-t.lo[0]))*.52; c=(t.lo[0]+t.hi[0])/2
    b=t.shoot(around(0),[c-w,-.004,c+w,w*2-.004],-9,9,N,N,6); y,x=divmod(i,4); A=b[...,7]; sl=(slice(y*N,y*N+N),slice(x*N,x*N+N))
    h=(np.arange(N)[::-1]+.5)/N; col[sl]=b[...,:3]/np.maximum(A,1e-4)[...,None]*(.35+.65*np.clip(h*2.2,0,1))[:,None,None]; A=A.copy(); A[:,:3]=A[:,-3:]=A[:3]=0; alp[sl]=cover(A)
    print(m,p,round(float(A.mean()),3),np.round(b[...,:3].sum((0,1))/A.sum(),3))
I=lambda a:Image.fromarray((np.clip(a,0,1)*255+.5).astype(np.uint8))
I(srgb(fill(col,(alp>.02).astype(float)))).save(f'{out}/grass-color.webp',quality=82,method=6); I(alp).save(f'{out}/grass-mask.webp',quality=75,method=6)
c=np.asarray(I(srgb(col))).copy(); c[alp<.5]=(120,140,170); Image.fromarray(c).save('grass.png')
