import json,sys,collections
m=json.load(open(sys.argv[1]));r=json.load(open(sys.argv[2]))
K=['frame','later','after','ends','afterEnds','set','root','afterRoot','errs','thrown']
C=collections.Counter();ex=collections.defaultdict(list);late=0
for n,(a,b) in enumerate(zip(m,r)):
    assert a['c']==b['c'] and a['h']==b['h']
    for k in K:
        mi,mo,ci,co=(x.get(k) for x in (a['i'],a['o'],b['i'],b['o']))
        if mo!=co: C[k,'OUTCHG']+=1; ex[k,'OUTCHG'].append(n)
        if mi==mo and ci!=co: C[k,'broken']+=1; ex[k,'broken'].append(n)
        elif mi!=mo and ci==co: C[k,'fixed']+=1
        elif mi!=mo and ci!=mi: C[k,'moved']+=1; ex[k,'moved'].append(n)
        elif mi!=mo: C[k,'same wrong']+=1
for k in K: print(k.ljust(10),{t:C[k,t] for t in ['fixed','broken','moved','same wrong','OUTCHG']})
lim=int(sys.argv[3]) if len(sys.argv)>3 else 0
for key in ex:
    for n in ex[key][:lim]:
        a,b=m[n],r[n];k=key[0]
        print(key,n,a['c'],'pre',a['h']['pre'],{q:v for q,v in a['h'].items() if q not in('pre',)},'| main',a['i'].get(k),'| out',a['o'].get(k),'| cand',b['i'].get(k))
json.dump({'/'.join(k):v for k,v in ex.items()},open('out/ex.json','w'))
