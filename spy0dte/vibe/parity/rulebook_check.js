const fs=require('fs');const [, ,marksF,csvF]=process.argv;
const M=JSON.parse(fs.readFileSync(marksF));
const rows=fs.readFileSync(csvF,'utf8').trim().split('\n');const H=rows[0].split(',');
const R={};for(const l of rows.slice(1)){const v=l.split(',');const o={};H.forEach((h,i)=>o[h]=v[i]);const d=o.date.slice(5).split('-').map(Number).join('/');
 const k=o.kind==='white dot'?'D':o.kind==='arrow'?'A':'P';const src=k==='P'?o.chart:'';R[[d,o.time,k,src,o.side==='call'?'C':'P'].join('|')]=o}
const G=m=>(m.k==='A'?'Arrow':m.k==='D'?'White dot':m.src==='SPY'?'SPY pane':m.src==='call'?'Call pane':'Put pane')+' '+(m.s==='C'?'calls':'puts');
const md=d=>d.split('/').map(Number);const isTest=d=>{const [a,b]=md(d);return a>11||b>=19};
// entries: return index i of entry minute and price (permille vs mark e), or null
const E={
 'at the mark':m=>({i:0,p:0}),
 'bid 5% under':m=>{for(let i=0;i<=5;i++)if(m.l[i]<=-50)return{i,p:-50};return null},
 'first green close':m=>{for(let i=1;i<=10;i++)if(m.c[i]>m.c[i-1])return{i,p:m.c[i]};return null},
 'dip 5% then green close':m=>{let dip=false;for(let i=0;i<=15;i++){if(m.l[i]<=-50)dip=true;if(dip&&i>0&&m.c[i]>m.c[i-1])return{i,p:m.c[i]}}return null},
 'trend line turns your way':m=>{for(let i=0;i<=10;i++)if(m.tl[i]==='0')return{i,p:i?m.c[i]:0};return null},
 'holds 3 min (close above mark)':m=>m.c[3]>0?{i:3,p:m.c[3]}:null};
const RB=JSON.parse(fs.readFileSync(process.argv[4]));
const rd=(m,a)=>{const r=R[[m.d,m.t,m.k,m.src||'',m.s].join('|')];return r?r[a]==='1':false};
const tod=hm=>{const [h,mi]=hm.split(':').map(Number);return h*60+mi-570};
const trig=(m,t)=>{const kind=m.k==='D'?'white dot':m.k==='A'?'arrow':'pane arrow';return kind===t.mark&&(m.s==='C'?'call':'put')===t.side&&(!t.chart||m.src===t.chart)};
const ENT={at_mark:E['at the mark'],dip_then_green:E['dip 5% then green close'],first_green_close:E['first green close'],bid_under:E['bid 5% under']};
function ex(m,en,o){const px=m.e*(1+en.p/1000)+.01;const P=j=>m.e*(1+m.h[j]/1000)/px-1,L=j=>m.e*(1+m.l[j]/1000)/px-1,C=j=>m.e*(1+m.c[j]/1000)/px-1;
 let bank=0,held=1,best=0,trimmed=false,green=false;const end=Math.min(m.h.length,en.i+61);
 for(let j=en.i+1;j<end;j++){const stop=trimmed?(o.trail?Math.max(0,best-o.trail):0):-o.sl;
  if(L(j)<=stop)return[bank+held*(stop-.01/px),j];
  if(!trimmed&&P(j)>=o.tp){bank+=o.part*o.tp;held-=o.part;trimmed=true;if(held<1e-9)return[bank,j]}
  best=Math.max(best,P(j));if(C(j)>0)green=true;
  if(o.cut&&!trimmed&&j-en.i===o.cut&&!green)return[bank+held*C(j),j];
  if(trimmed&&o.tl&&m.tl[j]==='1')return[bank+held*C(j),j]}
 return[bank+held*C(end-1),end-1]}
const xo=s=>{const x=s.exit;return{tp:x.trim.at_pct/100,part:x.trim.share,sl:x.stop_pct/100,tl:/trend line/.test(x.after_trim||'')?1:0,trail:/trails 15/.test(x.after_trim||'')?.15:0,cut:x.cut_if_not_green_by_min||0}};
// candidate trades
const C=[];for(const m of M){for(const s of RB.setups){if(!trig(m,s.trigger))continue;if(!s.require.every(a=>rd(m,a)))continue;if(s.veto.some(a=>rd(m,a)))continue;
 const en=ENT[s.entry.type](m);if(!en)continue;const t0=m.tod+en.i;if(t0<tod(s.window[0])||t0>=tod(s.window[1])||t0<15)continue;
 let size=s.size.base==='full'?1:.5;if((s.size.full_if_any||[]).some(a=>rd(m,a)))size=1;if((s.size.half_if_any||[]).some(a=>rd(m,a)))size=.5;
 const [v,j]=ex(m,en,xo(s));C.push({d:m.d,t:m.t,s:s.id,start:t0,stop:m.tod+j,v,px:m.e*(1+en.p/1000)+.01,size,pr:RB.priority.indexOf(s.id)})}}
const mo=d=>d.split('/').map(Number);C.sort((a,b)=>{const x=mo(a.d),y=mo(b.d);return x[0]-y[0]||x[1]-y[1]||a.start-b.start||a.pr-b.pr});
function run(cands,start=1000,label){let eq=start,pk=eq,mdd=0,log=[],day=null,ds,losses,lostSet,dpk,locked,busy=-1;
 for(const c of cands){if(c.d!==day){day=c.d;ds=eq;losses=0;lostSet=new Set();dpk=0;locked=false;busy=-1}
  if(locked||losses>=RB.day_rules.stop_after_losses||lostSet.has(c.s)||c.start<busy)continue;
  const q=Math.floor(eq*RB.account.size_pct_of_account*c.size/(c.px*100));if(q<1)continue;
  const pnl=q*100*c.px*c.v;eq+=pnl;busy=c.stop+1;log.push({...c,q,pnl,eq});
  if(c.v<0){losses++;lostSet.add(c.s)}pk=Math.max(pk,eq);mdd=Math.max(mdd,(pk-eq)/pk);
  const g=eq/ds-1;dpk=Math.max(dpk,g);if(dpk>=.25&&g<=dpk*(1-RB.day_rules.lock_gains.stop_if_gives_back_share))locked=true}
 const W=log.filter(x=>x.v>0).length;const days=[...new Set(log.map(x=>x.d))];
 console.log(`${label}: $${start.toLocaleString()} -> $${Math.round(eq).toLocaleString()} · ${log.length} trades · ${W} won (${Math.round(W/log.length*100)}%) · worst trade ${(Math.min(...log.map(x=>x.v))*100).toFixed(0)}% · worst drop ${Math.round(mdd*100)}%`);return log}
const L=run(C,1000,'ALL DAYS Nov 3-30');
run(C.filter(c=>{const [a,b]=mo(c.d);return a>11||b>=19}),1000,'HELD DAYS Nov 19-30');
console.log('\nBY SETUP:');for(const id of RB.priority){const a=L.filter(x=>x.s===id);if(a.length)console.log(`  ${id}: ${a.length} trades · ${a.filter(x=>x.v>0).length} won · avg ${(a.reduce((p,q)=>p+q.v,0)/a.length*100).toFixed(1)}%`)}
console.log('\nBY DAY:');const dd=[...new Set(L.map(x=>x.d))];let prev=1000;for(const d of dd){const a=L.filter(x=>x.d===d);const end=a[a.length-1].eq;console.log(`  ${d}: ${a.map(x=>`${x.t} ${x.s} ${(x.v*100).toFixed(0)}%${x.size<1?' (half)':''}`).join(', ')} → $${Math.round(end).toLocaleString()} (${((end/prev-1)*100).toFixed(1)}%)`);prev=end}
const all=[...new Set(M.map(m=>m.d))];console.log('  no trade:',all.filter(d=>!dd.includes(d)).join(', ')||'none');
// Forward account from a start day (argv[5], M/D): every trade the rulebook takes since then, as JSON for the hub.
if(process.argv[5]){const [sa,sb]=process.argv[5].split('/').map(Number);const F=C.filter(c=>{const [a,b]=mo(c.d);return a>sa||(a===sa&&b>=sb)});
 console.log('\nFORWARD since '+process.argv[5]+':');const FL=run(F,1000,'FORWARD');
 const days=[...new Set(M.map(m=>m.d))];const last=days[days.length-1];
 fs.writeFileSync(process.argv[6]||'rulebook_forward.json',JSON.stringify({last,trades:FL.map(x=>({d:x.d,t:x.t,s:x.s,size:x.size,q:x.q,px:+x.px.toFixed(2),ret:+(x.v*100).toFixed(1),pnl:Math.round(x.pnl),eq:Math.round(x.eq)})),
  setups_today:C.filter(c=>c.d===last).map(c=>({t:c.t,s:c.s,ret:+(c.v*100).toFixed(1)}))}))}
