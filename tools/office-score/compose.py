"""Render the original room score, full and focus orchestrations. python3 compose.py (numpy + ffmpeg)."""
import math,json,subprocess as sp,re
from pathlib import Path
from functools import lru_cache
import numpy as np
SR=32000
# Title, tempo, tonic, scale, harmonic outline, four-note hook (scale degrees), rhythmic family.
BOOK=[
('First Window',84,62,'maj','03414035',[2,4,6,4],2),('Quiet Platform',80,60,'lyd','05134041',[4,2,1,3],4),('Before the Kettle',88,65,'maj','15043040',[0,3,2,5],1),
('Maple Row',104,62,'maj','05340340',[2,4,5,4],0),('Side Door Shortcut',102,67,'maj','04150430',[0,2,4,1],3),('Postbox Parade',98,60,'mix','03403041',[4,6,4,2],1),
('Lunch Bell Lane',110,65,'maj','05143040',[4,2,5,3],0),('Corner Sandwich',108,62,'mix','01403410',[0,4,3,1],3),('Paper Kite Plaza',106,64,'maj','35040140',[2,5,6,4],5),
('Margin Notes',96,60,'maj','25034140',[2,1,4,3],4),('Mint Pencil',98,65,'lyd','03150410',[4,1,3,2],1),('Open Workbook',94,62,'dor','03104360',[0,2,3,6],2),
('Amber Desklight',90,60,'mix','03510430',[4,3,0,2],4),('Last Tram Home',92,65,'maj','50431240',[2,4,1,0],5),('Windows Turning Gold',86,62,'dor','03461030',[5,3,2,0],2),
('After the Bell',84,57,'min','05260340',[7,6,4,2],4),('Blue Monitor',78,62,'dor','03640310',[4,0,2,1],2),('Night Reception',76,60,'maj','35014040',[2,5,4,0],5)]
scales={'maj':[0,2,4,5,7,9,11],'min':[0,2,3,5,7,8,10],'dor':[0,2,3,5,7,9,10],'lyd':[0,2,4,6,7,9,11],'mix':[0,2,4,5,7,9,10]}
rh=[[(.5,.43),(1,.9),(2.5,.42),(3,.74)],[(0,.64),(.82,.42),(1.5,.92),(3.05,.68)],[(.5,1.12),(2,.45),(2.75,.92)],[(0,.68),(1.5,.42),(2,.7),(3.5,.38)],[(0,1.35),(2.5,.46),(3.13,.62)],[(.25,.68),(1,.43),(1.75,.82),(3,.85)]]
maple=[[(.5,66,.48),(1,69,.9),(2.5,71,.5),(3,69,.9)],[(0,66,1.45),(2,62,.48),(2.5,64,1.25)],[(.5,67,.48),(1,71,.94),(2.5,69,.48),(3,67,.75)],[(0,64,1.1),(1.5,61,.48),(2,64,1.18)],[(.5,66,.48),(1,69,.9),(2,74,.85),(3,73,.5)],[(0,71,1.45),(2,67,.48),(2.5,66,.95)],[(0,64,.9),(1.5,69,.46),(2,67,.85),(3,61,.5)],[(0,62,2.65)]]
def render(idx,row):
 title,bpm,key,mode,prog,hook,pattern=row;phase=idx//3;beat=60/bpm; groups=max(5,round(139/(32*beat)));bars=8*groups;N=round(SR*4*bars*beat)
 common=np.zeros((N,2),np.float32);lead=np.zeros_like(common);detail=np.zeros_like(common)
 rng=np.random.default_rng(4500+idx);scale=scales[mode]
 def pitch(d):return key+12*(d//7)+scale[d%7]
 @lru_cache(480)
 def voice(n,d,kind):
  z=np.arange(round(d*beat*SR))/SR; ph=2*np.pi*440*2**((n-69)/12)*z
  if kind=='bass': x=np.round(7.5*(1-4*abs((ph/(2*np.pi))%1-.5)))/7.5
  elif kind=='ep':x=np.sin(ph+.52*np.exp(-3*z)*np.sin(2*ph))+.12*np.sin(2*ph)
  else:
   duty=([.5,.375,.25][idx%3] if kind=='lead' else .25)
   x=sum(np.sin(np.pi*h*duty)/h*np.cos(h*ph) for h in range(1, min(10,int(5000/(440*2**((n-69)/12))))+1))
  attack=.026 if kind=='ep' else .012
  return (x*np.minimum(1,z/attack)*np.minimum(1,(len(z)/SR-z)/(.11 if kind=='ep' else .048))*(np.exp(-1.4*z) if kind=='ep' else .63+.37*np.exp(-4*z))).astype('f')
 def add(dest,at,x,g,pan):
  i=round(at*beat*SR)%N;k=min(len(x),N-i)
  for c,vol in enumerate([math.sqrt((1-pan)/2)*g,math.sqrt((1+pan)/2)*g]):
   dest[i:i+k,c]+=x[:k]*vol
   if k<len(x):dest[:len(x)-k,c]+=x[k:]*vol
 def play(dest,at,n,d,k,g,p=0):add(dest,at,voice(n,d,k),g,p)
 def drums(at,k,g):
  d={'kick':.205,'rim':.115,'hat':.056}[k];z=np.arange(int(d*SR))/SR
  if k=='kick':x=np.sin(2*np.pi*(48*z+1.15*(1-np.exp(-23*z))))*np.exp(-20*z)
  else:
   noise=np.convolve(rng.uniform(-1,1,len(z)),np.ones(5)/5,'same')
   x=(noise+(.42*np.sin(2*np.pi*174*z) if k=='rim' else 0))*np.exp(-(32 if k=='rim' else 73)*z)
  add(detail,at,x*np.minimum(1,z/.004),g,.10)
 for b in range(bars):
  gr,j=divmod(b,8);form=round(gr*6/(groups-1));br=form in [2,3];opening=form==0;closing=b>=bars-4
  root=int(prog[(j+(3 if br else 0))%8]);root=(root+(2 if form==3 else 0))%7
  if j==7 and form in [4,6]:root=0
  t=b*4
  # Chord voicing and bass movement also change in the bridge, breakdown and coda.
  for h,deg in enumerate([root,root+2,root+4,root+6]):
   nn=pitch(deg)
   while nn>73:nn-=12
   for st,d,g in ([(.06,2.9,.070)] if phase in [0,5] or form==4 else [(.05,1.5,.058),(2.57,1.1,.045)]):
    play(common,t+st+.023*h,nn,d,'ep',g,-.26+.13*h)
  base=pitch(root)-24
  if base<35:base+=12
  steps=([(0,0,1.25),(2,7,.8)] if phase in [0,5] or form==4 else [(0,0,.76),(1,7,.42),(2,0,.69),(3.5,7,.33)])
  for off,iv,d in steps:play(common,t+off,base+iv,d,'bass',.18)
  for h in range(2 if phase==5 else 4):
   off=(h*2+.42 if phase==5 else h+.47);nd=pitch(root+[0,4,2,4][(h+int(br))%4])
   play(common,t+off,nd,.36 if not br else .58,'pulse',.053,.20)
  # Phrase/answer: hook, inverted bridge, longer held notes, gaps and cadence.
  offmap=rh[(pattern+(1 if j%4==1 else 2 if j%4==3 else 0)+int(br)*2)%6]
  line=[]
  for h,(off,dur) in enumerate(offmap):
   degree=hook[(h+(j%2))%4]+(0,0,2,-1,0,2,1,-2)[j]
   if br:degree=7-degree+(j%3)
   if j in [3,7] and h==len(offmap)-1:degree=root+2
   n=pitch(degree);line.append((off,n,dur))
  if title=='Maple Row' and not br:line=maple[j]
  if form==4:line=line[::2]
  if closing and j==7:line=[(0,pitch(0),2.5)]
  for h,(off,n,dur) in enumerate(line):
   if (opening and j in (0,1) and h%2) or (phase==5 and (h+j)%4==1):continue
   play(lead,t+off,n+(12 if br and n<62 else 0),dur,'lead',.158 if phase!=5 else .126,-.08)
  if form in (1,3,5) and j%2:play(detail,t+3.48,pitch(root+4),.43,'pulse',.075,.29)
  density=[.68,1,1.05,.9,.7,.4][phase]*(.48 if form==4 or opening and j<2 else 1)
  for off in ([0,2.54] if pattern%2==0 else [0,2.05]):drums(t+off,'kick',.155*density)
  for off in [1.045,3.055]:drums(t+off,'rim',.128*density)
  for off in [.57,1.60,2.58,3.61]:drums(t+off,'hat',.029*density)
  if j==7 and not closing:drums(t+3.8,'rim',.06*density)
 slug=title.lower().replace(' ','-');files=[]
 for alt in [False,True]:
  # Focus leaves entire phrases lead-free, not merely attenuated.
  bed=common.copy()+detail*(.44 if alt else 1)
  if alt:
   for b in range(0,bars,8):
    start=round((b+4)*4*beat*SR);end=round((b+6)*4*beat*SR);bed[start:end]+=lead[start:end]*.42
  else:bed+=lead
  for ch in range(2):
   x=bed[:,ch].copy();bed[:,ch]=.77*x+.16*np.roll(x,1)+.07*np.roll(x,2)+.07*np.roll(x,int(SR*(.14+.014*ch)))
  dest=Path('tracks')/(slug+('-focus' if alt else '')+'.mp3')
  args=['ffmpeg','-hide_banner','-f','f32le','-ar',str(SR),'-ac','2','-i','-'];raw=bed.tobytes()
  report=sp.run(args+['-af','ebur128','-f','null','-'],input=raw,capture_output=True,check=True)
  loud=float(re.findall(r'I:\s*(-?[\d.]+) LUFS',report.stderr.decode())[-1])
  sp.run(args+['-loglevel','error','-y','-af',f'volume={(-23 if alt else -20)-loud}dB','-c:a','libmp3lame','-b:a','112k',str(dest)],input=raw,check=True)
 voice.cache_clear();print(idx+1,title,bars,round(N/SR,1),flush=True)
 return dict(title=title,id=slug,phase=['dawn','morning','midday','afternoon','evening','night'][phase],bpm=bpm,bars=bars,seconds=round(N/SR,4))
if __name__=='__main__':
 Path('tracks').mkdir(exist_ok=True);Path('catalog.json').write_text(json.dumps([render(i,r) for i,r in enumerate(BOOK)],indent=2))
