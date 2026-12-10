import pandas as pd, numpy as np, sys
d=sys.argv[1] if len(sys.argv)>1 else '20261210'
f=pd.read_csv(f'/tmp/flow/spx_flow_{d}.csv')
f=f[f.ts_et>='09:31']
spy=f.groupby('ts_et').spy.first()
rows=[]
ts=list(spy.index)
for a,b in zip(ts[:-1],ts[1:]):
    A=f[f.ts_et==a].set_index('strike');B=f[f.ts_et==b].set_index('strike')
    k=A.index.intersection(B.index)
    dc=(B.call_vol[k]-A.call_vol[k]).clip(lower=0);dp=(B.put_vol[k]-A.put_vol[k]).clip(lower=0)
    spot=B.spy.iloc[0]/0.0998
    near=[s for s in k if abs(s-spot)<=15]   # within ~15 pts of spot
    rows.append(dict(ts=b,spy=B.spy.iloc[0],dc=dc.sum(),dp=dp.sum(),dc_near=dc[near].sum(),dp_near=dp[near].sum()))
t=pd.DataFrame(rows)
t['dv']=t.dc+t.dp;t['pc']=t.dp/t.dc
t['z']=(t.dv-t.dv.expanding(3).mean().shift(1))/t.dv.expanding(3).std().shift(1)
t['net']=t.dp-t.dc
t['ret_now']=(t.spy/t.spy.shift(1)-1)*100
for h in (1,3):t[f'fwd{h}']=(t.spy.shift(-h)/t.spy-1)*100
pd.set_option('display.width',200)
print(t[['ts','spy','dc','dp','pc','z','ret_now','fwd1','fwd3']].round(3).to_string(index=False))
hi=t[t.z>1];lo=t[t.z<=1]
print(f'\nPICKUP (z>1): n={len(hi)} fwd10m {hi.fwd1.mean():.3f}% fwd30m {hi.fwd3.mean():.3f}%  | REST: n={len(lo)} fwd10m {lo.fwd1.mean():.3f}% fwd30m {lo.fwd3.mean():.3f}%')
print('corr(put-call volume, next 10m ret)=%.2f ; corr(put-call, same-window ret)=%.2f ; corr(PC ratio, next ret)=%.2f'%(t.net.corr(t.fwd1),t.net.corr(t.ret_now),t.pc.corr(t.fwd1)))
t.to_csv(f'/tmp/flow/spx_intervals_{d}.csv',index=False)
