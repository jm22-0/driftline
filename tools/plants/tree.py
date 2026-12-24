import ctypes,json,sys,os
import numpy as np
from PIL import Image
HERE=os.path.dirname(os.path.abspath(__file__)); L=ctypes.CDLL(HERE+'/raster.so')
F=np.ctypeslib.ndpointer(np.float32,flags='C'); U=np.ctypeslib.ndpointer(np.uint8,flags='C')
class Tex(ctypes.Structure): _fields_=[('w',ctypes.c_int),('h',ctypes.c_int),('px',ctypes.c_void_p)]
L.density.argtypes=[ctypes.c_long,F,F,F,ctypes.c_int,F]; L.sky.argtypes=[ctypes.c_int,F,F,ctypes.c_float,F]
L.shoot.argtypes=[ctypes.c_long,F,F,F,U,ctypes.c_void_p,F,F,ctypes.c_float,ctypes.c_float,ctypes.c_int,ctypes.c_int,F,F,ctypes.c_int,F,F,F]
def load(root,pick):
    m=os.path.basename(root); d=json.load(open(f'{root}/{m}.gltf')); bins=[np.memmap(f"{root}/{b['uri']}",np.uint8,'r') for b in d['buffers']]
    def acc(i):
        a=d['accessors'][i]; v=d['bufferViews'][a['bufferView']]; t={5126:np.float32,5125:np.uint32,5123:np.uint16}[a['componentType']]; k={'SCALAR':1,'VEC2':2,'VEC3':3,'VEC4':4}[a['type']]
        o=v.get('byteOffset',0)+a.get('byteOffset',0); st=v.get('byteStride') or 0; assert st in(0,np.dtype(t).itemsize*k)
        return np.frombuffer(bins[v['buffer']],t,a['count']*k,o).reshape(-1,k)
    P,N,T,M=[],[],[],[]; tex=[]; names=[]
    for mt in d['materials']:
        uri=d['images'][d['textures'][mt['pbrMetallicRoughness']['baseColorTexture']['index']]['source']]['uri']; im=Image.open(f'{root}/{uri}').convert('RGBA'); al=f'{root}/{uri}'.replace('_diff_1k.jpg','_alpha_1k.png');
        if os.path.exists(al):
            A=Image.open(al); A=A.convert('I').point(lambda v:v/256) if A.mode.startswith('I') else A; im.putalpha(A.convert('L'))
        names.append(mt['name']); tex.append(np.ascontiguousarray(np.asarray(im)))
    for n in d['nodes']:
        if 'mesh' in n and pick in n['name']:
            for p in d['meshes'][n['mesh']]['primitives']:
                i=acc(p['indices']).ravel(); at=p['attributes']; P.append(acc(at['POSITION'])[i]); N.append(acc(at['NORMAL'])[i]); T.append(acc(at['TEXCOORD_0'])[i] if 'TEXCOORD_0' in at else np.zeros((len(i),2),np.float32)); M.append(np.full(len(i)//3,p['material'],np.uint8))
    return np.ascontiguousarray(np.concatenate(P)),np.ascontiguousarray(np.concatenate(N)),np.ascontiguousarray(np.concatenate(T)),np.concatenate(M),tex,names
class Tree:
    def __init__(s,root,pick,strength=1.0,G=72):
        s.P,s.N,s.T,s.M,s.tex,s.names=load(root,pick); s.n=len(s.M)
        s.lo=s.P.min(0)-.01; s.hi=s.P.max(0)+.01; s.G=G; g=np.zeros(G**3,np.float32); L.density(s.n,s.P.reshape(-1),s.lo,s.hi,G,g)
        s.vis=np.zeros(G**3,np.float32); L.sky(G,((s.hi-s.lo)/G).astype(np.float32),g,strength,s.vis)
        s.ct=(Tex*len(s.tex))(*[Tex(t.shape[1],t.shape[0],t.ctypes.data) for t in s.tex])
    def shoot(s,axes,box,near,far,w,h,ss=4):
        W,H=w*ss,h*ss; b=np.zeros(W*H*8,np.float32); z=np.zeros(W*H,np.float32)
        L.shoot(s.n,s.P.reshape(-1),s.N.reshape(-1),s.T.reshape(-1),s.M,s.ct,np.ascontiguousarray(axes,np.float32).reshape(-1),np.array(box,np.float32),near,far,W,H,s.lo,s.hi,s.G,s.vis,b,z)
        b=b.reshape(H,W,8)[::-1]; return b.reshape(h,ss,w,ss,8).mean((1,3))   # 预乘的
def around(a): c,q=np.cos(a),np.sin(a); return np.array([[c,0,-q],[0,1,0],[q,0,c]],np.float32)
def srgb(x): x=np.clip(x,0,1); return np.where(x<=.0031308,x*12.92,1.055*x**(1/2.4)-.055)
