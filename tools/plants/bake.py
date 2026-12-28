"""把真树模型一层一层拍成透明照片,拼成图集。见 public/models/trees/SOURCES.md。
用法:python3 -I bake.py <模型目录> <输出目录>(先把 raster.c 编成 raster.so,命令见 README.md)"""
import sys,os
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from tree import *
# 名字、模型、挑哪一棵、缩放后的树冠半径(米)、沿每个方向切几层
SPECIES=[('fir','fir_tree_01','_a_',3.1,4),('spruce','fir_sapling_medium','_a_',3.4,4),('jacaranda','jacaranda_tree','',3.5,4),('ash','tree_small_02','',3.5,4),('olive','island_tree_01','',3.4,4)]
SIDE=2048
def cover(a):
    """细叶缩小后每个像素都是半透明的,直接按 0.5 裁会秃掉。改一改曲线,让裁完剩下的面积和原来一样。"""
    m=a.mean(); v=np.sort(a.ravel())[::-1]; t=float(np.clip(v[min(len(v)-1,int(m*len(v)))],.04,.9))
    return np.where(a<t,a*.5/t,.5+.5*(a-t)/(1-t))
def fill(c,a):
    """没有叶子的地方填上旁边的颜色,缩小后边缘才不会发黑。"""
    lv=[(c*a[...,None],a)]
    while min(lv[-1][1].shape)>1:
        x,w=lv[-1]; h=x.shape[0]//2*2; k=x.shape[1]//2*2
        lv.append((x[:h,:k].reshape(h//2,2,k//2,2,-1).mean((1,3)),w[:h,:k].reshape(h//2,2,k//2,2).mean((1,3))))
    up=lv[-1][0]/np.maximum(lv[-1][1],1e-6)[...,None]
    for x,w in lv[-2::-1]:
        b=np.repeat(np.repeat(up,2,0),2,1); b=np.pad(b,((0,max(0,x.shape[0]-b.shape[0])),(0,max(0,x.shape[1]-b.shape[1])),(0,0)),'edge')[:x.shape[0],:x.shape[1]]
        up=np.where(w[...,None]>1e-4,x/np.maximum(w,1e-6)[...,None],b)
    return up
def pack(sizes,side):
    x=y=row=0; out={}
    for i,(w,h) in sorted(enumerate(sizes),key=lambda s:-s[1][1]):
        if x+w>side: x,y,row=0,y+row,0
        if y+h>side or w>side: return None
        out[i]=(x,y); x+=w; row=max(row,h)
    return out
def run(root,out,name,model,pick,radius,slabs):
    t=Tree(f'{root}/{model}',pick,strength=.35); leafy=t.P[::97]
    # 以树冠为中心,不以树干为中心:歪着长的树绕着树干转会伸到赛道上去。
    mid=np.array([(t.lo[0]+t.hi[0])/2,0,(t.lo[2]+t.hi[2])/2],np.float32); t.P-=mid; t.lo-=mid; t.hi-=mid; leafy=t.P[::97]
    r=float(np.hypot(t.P[:,0],t.P[:,2]).max()); k=radius/r
    views=[]
    for g in range(3): 
        ax=around(g*np.pi/3); d=leafy@ax[2]; q=np.quantile(d,np.linspace(0,1,slabs+1)); q[0],q[-1]=-1e3,1e3
        for i in range(slabs): views.append((g,ax,q[i],q[i+1],1.0,0))
        views.append((g,ax,-1e3,1e3,.42,1))
    top=np.array([[1,0,0],[0,0,-1],[0,1,0]],np.float32); d=leafy@top[2]; h=np.quantile(d,.55)
    views+= [(3,top,-1e3,h,.6,0),(3,top,h,1e3,.6,0),(3,top,-1e3,1e3,.3,1)]
    boxes=[]
    for g,ax,a,b,s,f in views:
        p=t.P@ax.T; p=p[(p[:,2]>=a)&(p[:,2]<=b)]; boxes.append((p[:,0].min(),p[:,1].min(),p[:,0].max(),p[:,1].max(),float(np.average(p[:,2]))))
    lo,hi=4.,400.
    for _ in range(24):
        ppm=(lo*hi)**.5; sz=[(int(np.ceil((b[2]-b[0])*ppm*v[4]/4)*4)+8,int(np.ceil((b[3]-b[1])*ppm*v[4]/4)*4)+8) for b,v in zip(boxes,views)]
        if pack(sz,SIDE): lo=ppm
        else: hi=ppm
    ppm=lo; sz=[(int(np.ceil((b[2]-b[0])*ppm*v[4]/4)*4)+8,int(np.ceil((b[3]-b[1])*ppm*v[4]/4)*4)+8) for b,v in zip(boxes,views)]; at=pack(sz,SIDE)
    col=np.zeros((SIDE,SIDE,3)); alp=np.zeros((SIDE,SIDE)); nor=np.zeros((SIDE,SIDE,3)); vis=t.vis.max(); cards=[]
    for i,((g,ax,a,b,s,f),bx,(w,h)) in enumerate(zip(views,boxes,sz)):
        x,y=at[i]; W,H=w-8,h-8; m=t.shoot(ax,bx[:4],a,b,W,H,4 if s==1 else 6); A=m[...,7]; D=np.maximum(A,1e-4)[...,None]
        Y,X=np.mgrid[0:H,0:W]; px=bx[0]+(X+.5)/W*(bx[2]-bx[0]); py=bx[3]-(Y+.5)/H*(bx[3]-bx[1])
        # 整团树冠要像一个毛茸茸的球那样受光:叶子自己的朝向和「从中间往外」各占一半。
        c0=(t.lo+t.hi)/2; q=ax@np.array([0,c0[1]*1.1,0]); ball=np.stack([(px-q[0])/r,(py-q[1])/((t.hi[1]-t.lo[1])*.6),np.full_like(px,.55)],-1)
        # 相机坐标里的法线。
        n=m[...,3:6]/D; n=np.stack([n@ax[j] for j in range(3)],-1); n=n*.55+ball*.9; n[...,2]=np.maximum(n[...,2],.05); n/=np.linalg.norm(n,axis=-1,keepdims=True)
        sl=(slice(y+4,y+4+H),slice(x+4,x+4+W)); light=np.clip(m[...,6:7]/D/vis,0,1); col[sl]=m[...,:3]/D*(.3+.7*light**.8); nor[sl]=n; alp[sl]=cover(A) if A.max()>0 else A
        c=[g,f]+[round(float(v*k),4) for v in bx]+[round(v/SIDE,6) for v in (x+4,SIDE-y-4-H,W,H)]; cards.append(c)
    keep=(alp>.02).astype(float); avg=(col*alp[...,None]).sum((0,1))/alp.sum()
    I=lambda a:Image.fromarray((np.clip(a,0,1)*255+.5).astype(np.uint8))
    os.makedirs(out,exist_ok=True)
    I(srgb(fill(col,keep))).save(f'{out}/{name}-color.webp',quality=80,method=6); I(alp).save(f'{out}/{name}-mask.webp',quality=70,method=6)
    I(fill(nor,keep)*.5+.5).resize((SIDE//2,SIDE//2),Image.BOX).save(f'{out}/{name}-normal.webp',quality=80,method=6)
    print(name,'每米',round(ppm/k),'像素 高',round(float(t.hi[1]*k),1),'均色',np.round(avg,3),[os.path.getsize(f'{out}/{name}-{x}.webp')//1024 for x in('color','mask','normal')],flush=True)
    return {'height':round(float(t.hi[1]*k),3),'cards':cards,'mean':[round(float(v),4) for v in avg]}
if __name__=='__main__':
    root,out=sys.argv[1:3]; only=sys.argv[3:]; p=f'{out}/trees.json'; d=json.load(open(p)) if os.path.exists(p) else {}
    for s in SPECIES:
        if not only or s[0] in only: d[s[0]]=run(root,out,*s)
    json.dump(d,open(p,'w'),separators=(',',':')); print(sum(os.path.getsize(f'{out}/{f}') for f in os.listdir(out))//1024,'KB')
