import os,subprocess,json,sys
from pathlib import Path
p=Path(__file__).parent
N=sys.argv[1] if len(sys.argv)>1 else '12000'
procs=[]
for v in ['main','head']:
 e=dict(os.environ,V=v,N=N,SEED='20270102',GUARDED='1')
 procs.append(subprocess.Popen(['node','--no-warnings',str(p/'sol-mix.ts')],env=e,stdout=subprocess.PIPE,text=True))
s={'rows':0,'broken':{},'fixed':{},'outsideChanged':0,'countAway':0,'rootChanged':0,'errorsChanged':0,'waiterChanged':0,'samples':[]}
for a,b in zip(procs[0].stdout,procs[1].stdout):
 a=json.loads(a);b=json.loads(b); s['rows']+=1
 ai,ao,bi,bo=a['i'],a['o'],b['i'],b['o']
 # x0 is mutable input bookkeeping; compare observations, not the input record.
 if ao!=bo:s['outsideChanged']+=1
 bad=[]
 for k in ['frame','later','after']:
  if ai.get(k)==ao.get(k) and bi.get(k)!=bo.get(k):
   s['broken'][k]=s['broken'].get(k,0)+1;bad.append(k)
  if ai.get(k)!=ao.get(k) and bi.get(k)==bo.get(k):s['fixed'][k]=s['fixed'].get(k,0)+1
 ad=ai['afterEnds']-ai['ends'];bd=bi['afterEnds']-bi['ends'];od=bo['afterEnds']-bo['ends']
 if ad!=bd and bd!=od:s['countAway']+=1;bad.append('count')
 if ai['root']!=bi['root'] or ai['afterRoot']!=bi['afterRoot']:s['rootChanged']+=1;bad.append('root')
 if ai['errs']!=bi['errs'] or ai.get('thrown')!=bi.get('thrown'):s['errorsChanged']+=1;bad.append('errors')
 if ai['set']!=bi['set']:s['waiterChanged']+=1;bad.append('waiters')
 if bad and len(s['samples'])<15:s['samples'].append({'row':s['rows']-1,'bad':bad,'main':a,'head':b})
for x in procs:
 if x.wait()!=0:raise RuntimeError('probe failed')
(Path('out')/'sol-mix.json').write_text(json.dumps(s,indent=2))
print(json.dumps(s))
