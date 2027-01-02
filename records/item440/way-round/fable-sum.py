import json, sys, collections
allrows = json.load(open(sys.argv[1]))
M = ('none','callback','then','between')
rows = [r for r in allrows if all(r[m]['asked'] for m in M)]
print('cases', len(allrows), 'callback ran in all four', len(rows))
for k in ('fault', 'thenNotNone', 'thenNotBetween'):
    print(k, sum(r[k] for r in rows))
print('then: cut never made', sum(r['then']['cut'] < 0 for r in rows), '; made after the later .to()', sum((not r['then']['cutBeforeLater']) and r['later'] for r in rows))
print('answers: none', collections.Counter(r['none']['code'] for r in rows), 'then', collections.Counter(r['then']['code'] for r in rows), 'callback', collections.Counter(r['callback']['code'] for r in rows))
print('page errors', sum(bool(r[m]['page']) for r in rows for m in M))
def by(key, flag, sel=lambda r: True):
    c = collections.Counter(); t = collections.Counter()
    for r in rows:
        if not sel(r): continue
        t[str(r[key])] += 1
        if r[flag]: c[str(r[key])] += 1
    return {k: f'{c[k]}/{t[k]}' for k in t}
for flag in ('fault', 'thenNotNone', 'thenNotBetween'):
    print('--', flag)
    for key in ('action', 'skipAnimation', 'from', 'pattern', 'shape', 'nested', 'later'):
        print('  ', key, by(key, flag))
print('-- fault by action x skip')
c = collections.Counter(); t = collections.Counter()
for r in rows:
    k = (r['action'], r['skipAnimation']); t[k] += 1; c[k] += r['fault']
for k in sorted(t): print('  ', k, f'{c[k]}/{t[k]}')
print('-- thenNotNone, later False:', sum(r['thenNotNone'] for r in rows if not r['later']), ' thenNotBetween, later False:', sum(r['thenNotBetween'] for r in rows if not r['later']))
print('then: cut, frames after the ask', sorted(collections.Counter((r['action'], r['skipAnimation'], r['then']['cut'] - (0)) for r in rows).items(), key=str)[:40])
