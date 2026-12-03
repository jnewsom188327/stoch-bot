const S=__dirname;const M=require(process.env.ST+'/marks.json');const X=require(process.env.ST+'/itm.json');for(const m of M)m.x=X[[m.d,m.t,m.k,m.src||'',m.s].join('|')]||null;const {pick,sim}=require(S+'/est.js')(M);
const base={kinds:new Set(["A","D","P:SPY","P:call","P:put"]),win:"all",prem:"any",start:2000,pct:1,sl:null,tp:null,style:"scale",hold:120,slip:+(process.argv[2]||0),one:true,whole:true,entry:0.05,ctx:"revvf",cut5:false,xr:true,be:true,run:"15",dg:null,dm:null,strike:"i1",side:"both"};
const lo5=m=>Math.min(...m.l.slice(0,6))/1000;
const CUTS={none:null,
 'low<=-20 in 5m':(m,i,cl)=>lo5(m)<=-.2,
 'still -20 at 5m':(m,i,cl)=>cl<=-.2,
 'low<=-20 & red bar 5':(m,i,cl)=>lo5(m)<=-.2&&m.c[5]<m.c[4],
 'still -10 at 5m':(m,i,cl)=>cl<=-.1,
 'low<=-30 in 5m':(m,i,cl)=>lo5(m)<=-.3};
const day=d=>{const [mo,da]=d.split('/').map(Number);return mo*100+da};
const sets={'all 11/3-12/2':()=>true,'fit 11/3-11/27':m=>day(m.d)<=1127,'new 11/30-12/2':m=>day(m.d)>=1130,'early 11/3-11/16':m=>day(m.d)<=1116,'late 11/17-12/2':m=>day(m.d)>=1117};
for(const [sn,f] of Object.entries(sets)){console.log('== '+sn);for(const [cn,c] of Object.entries(CUTS)){const P={...base,cutf:c};const ms=pick(P).filter(f);const r=sim(P,ms);
 const big=r.log.filter(x=>x.r<=-.5).length;console.log(`${cn.padEnd(22)} $2,000 -> $${Math.round(r.eq).toLocaleString().padStart(10)} | ${r.n} trades ${(r.win*100).toFixed(0)}% won | worst drop ${(r.mdd*100).toFixed(0)}% | -50%+ losers ${big} | worst trade ${(Math.min(0,...r.log.map(x=>x.r))*100).toFixed(0)}%`)}}
