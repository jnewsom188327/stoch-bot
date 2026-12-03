const fs=require('fs');const L=fs.readFileSync(__dirname+'/../shadow_src/est_page.js','utf8').split('\n');
const take=(a,b)=>L.slice(a-1,b).join('\n');
let src=[take(23,24),take(26,26),take(28,29),take(35,69),take(79,101)].join('\n');
src=src.replace('if(cl>0)greenSeen=true;','if(P.cutf&&i===5&&P.cutf(m,i,cl))return out(cl,i);if(cl>0)greenSeen=true;');
module.exports=new Function('M',src+';return {pick,sim,tradeReturn,revOK};');
