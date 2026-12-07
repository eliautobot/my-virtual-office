from pathlib import Path
import subprocess as sp,json,numpy as np
v=json.loads(Path('catalog.json').read_text());count=0
for t in v:
 levels=[]
 for alt in ('','-focus'):
  p=Path('tracks',t['id']+alt+'.mp3');x=np.frombuffer(sp.check_output(['ffmpeg','-v','error','-i',str(p),'-ar','12000','-ac','1','-f','f32le','-']),dtype='f')
  assert abs(len(x)/12000-t['seconds'])<.04 and np.max(abs(x))<1
  rms=[float(np.sqrt(np.mean(y*y))) for y in np.array_split(x,round(t['seconds']/2))];assert min(rms)>.003
  levels.append(x[::200].copy());count+=1
 assert not np.allclose(levels[0],levels[1]);assert np.corrcoef(*levels)[0,1]<.97
print(count,'full-length non-silent files decoded; all quiet arrangements differ.')
