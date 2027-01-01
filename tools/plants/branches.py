"""近处的树:把整棵树拆成一两百根枝条,挑几十根有代表性的各拍两张(俯着、侧着),再记下每根枝条在树上的位置和朝向。
游戏里照着装回去,就是一棵立体的树。用法:python3 -I branches.py <模型目录> <输出目录> <木头.bin 放哪> [树名…](先编 raster.so,见 README.md)
树干和粗枝另存成 <树名>.bin,由 wood.mjs 减面。"""
import sys,os
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from bake import *
# 一棵树一张,一米一两百个像素:贴着路边的树也看得清针叶。
SIDE=1536
# 拆成几根、拍几根;哪些材质是叶子、哪些算树干(留成网格)。
KIT={'fir':(250,26,'twig','trunk|bark|dead'),'spruce':(210,26,'twig','branches'),'jacaranda':(220,22,'leaves','trunk'),'ash':(200,24,'leaves','trunk'),'olive':(200,24,'leaves','island_tree_01$')}
def means(X,k,rounds,rng):
    c=X[rng.choice(len(X),1)]; d=((X-c[0])**2).sum(1)
    for _ in range(k-1):
        n=X[rng.choice(len(X),p=d/d.sum())]; c=np.vstack([c,n]); d=np.minimum(d,((X-n)**2).sum(1))
    for _ in range(rounds):
        a=near(X,c); c=np.stack([X[a==i].mean(0) if (a==i).any() else c[i] for i in range(k)])
    return c
def near(X,c): return np.concatenate([((X[i:i+20000,None]-c[None])**2).sum(2).argmin(1) for i in range(0,len(X),20000)])
def go(root,out,bins,name,model,pick,radius,_):
    import re
    K,R,leaf,wood=KIT[name]; rng=np.random.default_rng(7); t=Tree(f'{root}/{model}',pick,strength=.35)
    mid=np.array([(t.lo[0]+t.hi[0])/2,0,(t.lo[2]+t.hi[2])/2],np.float32); t.P-=mid; t.lo-=mid; t.hi-=mid
    k=radius/float(np.hypot(t.P[:,0],t.P[:,2]).max()); P=t.P.reshape(-1,3,3); C=P.mean(1)
    ids=lambda rx:np.isin(t.M,[i for i,n in enumerate(t.names) if re.search(rx,n)])
    L1=ids(leaf); W=ids(wood); cards=~W|L1
    at=np.flatnonzero(W); trunk=next(i for i,n in enumerate(t.names) if re.search(wood.split('|')[0],n))
    i=at; np.concatenate([(P[i]*k).reshape(-1,3),t.N.reshape(-1,3)[(i[:,None]*3+np.arange(3)).ravel()],t.T.reshape(-1,2)[(i[:,None]*3+np.arange(3)).ravel()]],1).astype(np.float32).tofile(f'{bins}/{name}.bin')
    Image.fromarray(t.tex[trunk][...,:3]).resize((512,512),Image.BOX).save(f'{out}/{name}-bark.webp',quality=72,method=6)
    # 沿高度压扁一点再聚:枝条大多横着长,一层一层的。
    flat=np.array([1,1.5,1]); leaves=np.flatnonzero(L1); some=C[rng.choice(leaves,min(24000,len(leaves)),replace=False)]*flat
    c=means(some,K,7,rng); mine=np.full(len(C),-1); js=np.flatnonzero(cards); mine[js]=near(C[js]*flat,c)
    order=np.argsort(mine,kind='stable'); cut=np.searchsorted(mine[order],np.arange(K+1)); sets=[order[cut[i]:cut[i+1]] for i in range(K)]
    clusters=[]
    for s in sets:
        if L1[s].sum()<60: continue
        q=C[s]; lv=q[L1[s]] if L1[s].sum()>30 else q; m=lv.mean(0); w,v=np.linalg.eigh(np.cov((lv-m).T)); e1,e3=v[:,2],v[:,0]
        away=np.array([m[0],0,m[2]])+1e-3
        if e1@away<0: e1=-e1
        if e3[1]<0: e3=-e3
        e2=np.cross(e3,e1); F=np.stack([e1,e2,e3]); p=(P[s].reshape(-1,3)-m)@F.T; lo,hi=np.quantile(p,[.004,.996],axis=0)
        g=((m-t.lo)/(t.hi-t.lo)*t.G).astype(int).clip(0,t.G-1); clusters.append(dict(s=s,m=m,F=F,lo=lo,hi=hi,v=float(t.vis.reshape(t.G,t.G,t.G)[g[1],g[2],g[0]]),n=len(s)))
    D=np.stack([np.r_[c['hi']-c['lo'],c['F'][0][1],c['F'][2][1],np.log(c['n'])*.3] for c in clusters]); D[:,:3]/=D[:,:3].mean()
    q=means(D,R,12,rng); rep=near(D,q); pickd=[int(((D-q[i])**2).sum(1).argmin()) for i in range(R)]
    views=[]
    for r in pickd:
        c=clusters[r]; F=c['F']; lo,hi=c['lo'],c['hi']
        views.append((r,np.stack([F[0],F[1],F[2]]),(lo[0],lo[1],hi[0],hi[1]))); views.append((r,np.stack([F[0],F[2],-F[1]]),(lo[0],lo[2],hi[0],hi[2])))
    a,b=20.,2000.
    size=lambda g:[(int(np.ceil((v[2][2]-v[2][0])*g/4)*4)+8,int(np.ceil((v[2][3]-v[2][1])*g/4)*4)+8) for v in views]
    for _ in range(26):
        g=(a*b)**.5
        if pack(size(g),SIDE): a=g
        else: b=g
    sz=size(a); at=pack(sz,SIDE); col=np.zeros((SIDE,SIDE,3)); alp=np.zeros((SIDE,SIDE)); nor=np.zeros((SIDE,SIDE,3)); cell=[]
    for i,((r,F,bx),(w,h)) in enumerate(zip(views,sz)):
        c=clusters[r]; x,y=at[i]; W_,H=w-8,h-8; ss=4; idx=(c['s'][:,None]*3+np.arange(3)).ravel(); buf=np.zeros(W_*H*64*2,np.float32); z=np.zeros(W_*H*16,np.float32)
        p=(t.P.reshape(-1,3)[idx]-c['m']).astype(np.float32)
        L.shoot(len(c['s']),np.ascontiguousarray(p).reshape(-1),t.N.reshape(-1,3)[idx].reshape(-1).copy(),t.T.reshape(-1,2)[idx].reshape(-1).copy(),t.M[c['s']].copy(),t.ct,np.ascontiguousarray(F,np.float32).reshape(-1),np.array(bx,np.float32),-1e3,1e3,W_*ss,H*ss,(t.lo-c['m']).astype(np.float32),(t.hi-c['m']).astype(np.float32),t.G,t.vis,buf,z)
        m=buf.reshape(H*ss,W_*ss,8)[::-1].reshape(H,ss,W_,ss,8).mean((1,3)); A=m[...,7]; Q=np.maximum(A,1e-4)[...,None]
        n=m[...,3:6]/Q; n=np.stack([n@F[j] for j in range(3)],-1); n[...,2]=np.maximum(n[...,2],.15); n/=np.linalg.norm(n,axis=-1,keepdims=True)
        # 枝条自己里外的明暗:照不到天的地方暗,整根的明暗另记在每根上。
        light=np.clip(m[...,6:7]/Q/max(c['v'],.05),.3,1.6); sl=(slice(y+4,y+4+H),slice(x+4,x+4+W_)); col[sl]=m[...,:3]/Q*light**.7; nor[sl]=n; alp[sl]=cover(A)
        cell.append([round(v/SIDE,5) for v in (x+4,SIDE-y-4-H,W_,H)])
    keep=(alp>.02).astype(float); avg=(col*alp[...,None]).sum((0,1))/alp.sum(); I=lambda a:Image.fromarray((np.clip(a,0,1)*255+.5).astype(np.uint8))
    I(srgb(fill(col,keep))).save(f'{out}/{name}-near-color.webp',quality=78,method=6); I(alp).save(f'{out}/{name}-near-mask.webp',quality=60,method=6); I(fill(nor,keep)*.5+.5).resize((SIDE//2,SIDE//2),Image.BOX).save(f'{out}/{name}-near-normal.webp',quality=74,method=6)
    vmax=max(c['v'] for c in clusters); f=lambda v:[round(float(x),3) for x in v]
    rows=[[int(rep[i])]+f(c['m']*k)+f(c['F'][0])+f(c['F'][1])+f(c['lo']*k)+f(c['hi']*k)+[round(c['v']/vmax,3)] for i,c in enumerate(clusters)]
    print(name,len(rows),'根 每米',round(a/k),'像素 均色',avg.round(3),[os.path.getsize(f'{out}/{name}-near-{x}.webp')//1024 for x in('color','mask','normal')],'长',np.median([c['hi'][0]-c['lo'][0] for c in clusters])*k,flush=True)
    return {'mean':[round(float(v),4) for v in avg],'cells':cell,'twigs':rows}
if __name__=='__main__':
    root,out,bins=sys.argv[1:4]; only=sys.argv[4:]
    import glob
    for s in SPECIES:
        if not only or s[0] in only: json.dump(go(root,out,bins,*s),open(f'{bins}/{s[0]}-near.json','w'),separators=(',',':'))
    # 几棵树的清单并成一份,少几次请求。
    json.dump({os.path.basename(f)[:-10]:json.load(open(f)) for f in sorted(glob.glob(f'{bins}/*-near.json'))},open(f'{out}/near.json','w'),separators=(',',':'))
