# reduce each broken row without 'rf': drop ops / simplify h while head still breaks the same kind
import json,subprocess,sys,os
V=sys.argv[1]; tag=sys.argv[2]; skip=set(sys.argv[3].split(',')) if len(sys.argv)>3 else set()
DROP=set(os.environ.get("DROP","").split(","))
L=lambda r:r['after'].split('|')[-1]
G={'frame':lambda r:r['frame'],'end':lambda r:r['later'],'last':L,'call':lambda r:r['afterEnds']-r['ends'],'ends':lambda r:r['ends'],'root':lambda r:r['root'],'errs':lambda r:r['errs'],'set':lambda r:r['set']}
def bad(a,b):
  i,o,j=a['i'],a['o'],b['i']
  if any('thrown' in q for q in(i,o,j)) or i['late']: return []
  return [k for k,g in G.items() if g(i)==g(o)!=g(j)]
M,W=[json.load(open(f'out/mix-{k}-{tag}.json')) for k in('main',V)]
cur=[(n,a['c'],a['h'],bad(a,b)) for n,(a,b) in enumerate(zip(M,W)) if [k for k in bad(a,b) if k not in DROP] and not(set(a['c'].split(','))&skip)]
del M,W
def run(specs):
  json.dump(specs,open('out/spec.json','w')); r=[]
  ps=[subprocess.Popen(['node','--no-warnings','attempt-1/opus-mix.ts'],env={**os.environ,'V':v,'SPEC':'out/spec.json','OUT':f'out/spec-{v}.json'},stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL) for v in('main',V)]
  [p.wait() for p in ps]
  return [json.load(open(f'out/spec-{v}.json')) for v in('main',V)]
simple={'pre':[],'second':False,'hguard':False,'when':'now','host':None,'repeatDelay':0,'nested':0,'stall':20,'frame':20,'gap':1,'after':'none','extra':'','repeat':1,'yoyo':False,'from':'child'}
act=list(range(len(cur)))
while act:
  specs=[];own=[]
  for z in act:
    n,c,h,k=cur[z]; q=c.split(',')
    for x in range(len(q)):
      if len(q)>1: specs.append({'c':','.join(q[:x]+q[x+1:]),'h':h}); own.append(z)
    for f,v in simple.items():
      if h.get(f)!=v: specs.append({'c':c,'h':{**h,f:v}}); own.append(z)
  if not specs: break
  A,B=run(specs); done=set()
  for s,z,a,b in zip(specs,own,A,B):
    if z in done: continue
    k=bad(a,b)
    if k: cur[z]=(cur[z][0],s['c'],s['h'],k); done.add(z); cur[z]+=()
  act=[z for z in act if z in done]
A,B=run([{'c':c,'h':h} for _,c,h,_ in cur]); seen={}
for (n,c,h,k),a,b in zip(cur,A,B):
  key=(c,json.dumps({f:h[f] for f in h if f in simple and h[f]!=simple[f]}),','.join(k)); seen.setdefault(key,[a,b,[]])[2].append(n)
f=lambda r:f"{r['frame']} | {r['later']} | {L(r)} n{r['ends']}+{r['afterEnds']-r['ends']} r{r['root']}"
for (c,h,k),(a,b,ns) in sorted(seen.items(),key=lambda e:-len(e[1][2])):
  print(f"{len(ns)}x {ns[:4]} [{k}] {c}  {h}\n   main {f(a['i'])}\n   out  {f(a['o'])}\n   {V}   {f(b['i'])}")
