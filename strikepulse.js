/**
 * StrikePulse calculations. Pure local calculations over the already-loaded
 * read-only option-chain snapshot. No network, storage, or broker actions.
 */
const clamp=(v,min=0,max=100)=>Math.max(min,Math.min(max,Number.isFinite(v)?v:min));
const num=v=>v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v))?Number(v):null;
const erf=x=>{const sign=x<0?-1:1,a=Math.abs(x),t=1/(1+0.3275911*a);const y=1-(((((1.061405429*t-1.453152027)*t)+1.421413741)*t-0.284496736)*t+0.254829592)*t*Math.exp(-a*a);return sign*y;};
const cdf=x=>0.5*(1+erf(x/Math.SQRT2));
const pdf=x=>Math.exp(-0.5*x*x)/Math.sqrt(2*Math.PI);
function expiryTime(value){
 if(!value||value==='--')return null;
 let d=null;
 if(/^\d{4}-\d{2}-\d{2}/.test(String(value)))d=new Date(String(value).slice(0,10)+'T15:30:00');
 else if(/^\d{2}-\d{2}-\d{4}$/.test(String(value))){const [dd,mm,yy]=String(value).split('-');d=new Date(Number(yy),Number(mm)-1,Number(dd),15,30,0);}
 else d=new Date(value);
 return Number.isFinite(d?.getTime())?d:null;
}
function calcGreeks({spot,strike,type,ivPercent,years,rate=0.07}){
 if(!(spot>0&&strike>0&&ivPercent>0&&years>0))return null;
 const sigma=ivPercent/100,root=Math.sqrt(years),d1=(Math.log(spot/strike)+(rate+0.5*sigma*sigma)*years)/(sigma*root),d2=d1-sigma*root,discount=Math.exp(-rate*years),density=pdf(d1);
 const delta=type==='CE'?cdf(d1):cdf(d1)-1;
 const gamma=density/(spot*sigma*root);
 const theta=(type==='CE'?(-spot*density*sigma/(2*root)-rate*strike*discount*cdf(d2)):(-spot*density*sigma/(2*root)+rate*strike*discount*cdf(-d2)))/365;
 const vega=spot*density*root/100;
 return {delta,gamma,theta,vega,iv:ivPercent,d1,d2,source:'ESTIMATED'};
}
function blackScholesPrice({spot,strike,type,sigma,years,rate=0.07}){
 if(!(spot>0&&strike>0&&sigma>0&&years>0))return null;
 const root=Math.sqrt(years),d1=(Math.log(spot/strike)+(rate+0.5*sigma*sigma)*years)/(sigma*root),d2=d1-sigma*root,discount=Math.exp(-rate*years);
 return type==='CE'?spot*cdf(d1)-strike*discount*cdf(d2):strike*discount*cdf(-d2)-spot*cdf(-d1);
}
function impliedVolatility({spot,strike,type,premium,years,rate=0.07}){
 if(!(spot>0&&strike>0&&premium>0&&years>0&&['CE','PE'].includes(type)))return null;
 const discount=Math.exp(-rate*years);
 const intrinsic=type==='CE'?Math.max(0,spot-strike*discount):Math.max(0,strike*discount-spot);
 const upper=type==='CE'?spot:strike*discount;
 if(premium<intrinsic-0.05||premium>upper+0.05)return null;
 let low=0.0001,high=5;
 for(let i=0;i<72;i++){
  const mid=(low+high)/2,model=blackScholesPrice({spot,strike,type,sigma:mid,years,rate});
  if(model===null)return null;
  if(model>premium)high=mid;else low=mid;
 }
 const sigma=(low+high)/2;
 return Number.isFinite(sigma)&&sigma>0?sigma*100:null;
}
function getGreeks(row,spot,strike,type,years,rate){
 const vals={delta:num(row?.delta),gamma:num(row?.gamma),theta:num(row?.theta),vega:num(row?.vega),iv:num(row?.iv??row?.implied_volatility)};
 const rawIvPercent=vals.iv===null?null:(vals.iv>0&&vals.iv<=1?vals.iv*100:vals.iv);
 const marketPremium=num(row?.ltp??row?.last_price??row?.premium);
 const derivedIv=rawIvPercent===null?impliedVolatility({spot,strike,type,premium:marketPremium,years,rate}):null;
 const ivPercent=rawIvPercent??derivedIv;
 const estimated=calcGreeks({spot,strike,type,ivPercent,years,rate});
 const merged={
  delta:vals.delta??estimated?.delta??null,
  gamma:vals.gamma??estimated?.gamma??null,
  theta:vals.theta??estimated?.theta??null,
  vega:vals.vega??estimated?.vega??null,
  iv:ivPercent,
 };
 const apiCount=['delta','gamma','theta','vega'].filter(k=>vals[k]!==null).length;
 const estimatedCount=['delta','gamma','theta','vega'].filter(k=>vals[k]===null&&estimated?.[k]!==undefined).length;
 if(apiCount===4&&ivPercent!==null)merged.source='FYERS';
 else if(apiCount>0&&estimatedCount>0)merged.source='MIXED';
 else if(estimatedCount>0)merged.source='ESTIMATED';
 else if(apiCount>0)merged.source='FYERS PARTIAL';
 else return null;
 return merged;
}
function buildOptionGreeks({rows=[],spot,expiry,now=new Date(),rate=0.07}){
 const s=num(spot),expiryDate=expiryTime(expiry);
 const years=expiryDate?Math.max(0,(expiryDate.getTime()-now.getTime())/31557600000):null;
 return rows.map(row=>{
  const strike=num(row?.strike_price),type=String(row?.option_type||'').toUpperCase();
  const greeks=s>0&&strike>0&&years>0&&['CE','PE'].includes(type)?getGreeks(row,s,strike,type,years,rate):null;
  return {...row,greeks};
 });
}
function buildStrikePulse({rows=[],spot,atm,expiry,selectedIndex,lots=1,targetMove=100,hours=3,deltaIV=0,rate=0.07,now=new Date(),lotSizeOverride=null}){
 const s=num(spot),a=num(atm),expiryDate=expiryTime(expiry);
 const remaining=expiryDate?Math.max(0,(expiryDate.getTime()-now.getTime())/31557600000):null;
 const stepMap={NIFTY:50,BANKNIFTY:100,FINNIFTY:50,SENSEX:100};
 const step=stepMap[selectedIndex]||50;
 const indexLotSizeFallback={NIFTY:65};
 const lotSize=num(lotSizeOverride)??num(indexLotSizeFallback[selectedIndex]);
 if(!(s>0&&a>0&&remaining>0))return {rows:[],lotSize,expiryReady:!!(remaining>0),reason:remaining===null?'Expiry date unavailable':remaining<=0?'Expiry has passed':'Spot or ATM data unavailable'};
 const specs=[];
 const atmOffsets=[-2,-1,0,1,2,3];
 for(const type of ['CE','PE']){
  const itmDirection=type==='CE'?-1:1;
  const otmDirection=-itmDirection;
  for(let i=1;i<=6;i++)specs.push({type,kind:'ITM',strike:a+itmDirection*(i+(type==='PE'?3:2))*step});
  atmOffsets.forEach(offset=>specs.push({type,kind:'ATM',strike:a+offset*step}));
  for(let i=1;i<=6;i++)specs.push({type,kind:'OTM',strike:a+otmDirection*(i+(type==='CE'?3:2))*step});
 }
 const out=specs.map(spec=>{
  const row=rows.find(x=>String(x.option_type).toUpperCase()===spec.type&&Math.abs(Number(x.strike_price)-spec.strike)<0.001);
  const premium=num(row?.ltp??row?.last_price??row?.premium);
  const ivRaw=num(row?.iv??row?.implied_volatility);
  const ivPercent=ivRaw===null?null:(ivRaw>0&&ivRaw<=1?ivRaw*100:ivRaw);
  const g=getGreeks(row,s,spec.strike,spec.type,remaining,rate);
  if(!row||premium===null||premium<=0||!g||!(g.iv>0)||['delta','gamma','theta','vega'].some(k=>!Number.isFinite(g[k])))return {...spec,row:row||null,ready:false,reason:!row?'Contract missing':premium===null||premium<=0?'LTP unavailable':!g||!(g.iv>0)?'IV / expiry unavailable':'One or more Greeks unavailable'};
  const signedMove=(spec.type==='CE'?1:-1)*Math.abs(num(targetMove)??100);
  const targetPremium=Math.max(0.05,premium+g.delta*signedMove+0.5*g.gamma*signedMove*signedMove+g.theta*(Math.max(0,num(hours)??3)/24)+g.vega*(num(deltaIV)??0));
  const selectedLots=Math.max(1,Math.min(5,Number(lots)||1));
  const financialReady=lotSize!==null&&lotSize>0;
  const capital=financialReady?premium*lotSize*selectedLots:null;
  const fee=financialReady?60*selectedLots:null;
  const netProfit=financialReady?(targetPremium-premium)*lotSize*selectedLots-fee:null;
  const roi=capital>0?netProfit/capital*100:null;
  const breakeven=spec.type==='CE'?spec.strike+premium:spec.strike-premium;
  const beD2=(Math.log(s/breakeven)+(rate-0.5*Math.pow(g.iv/100,2))*remaining)/(g.iv/100*Math.sqrt(remaining));
  const pop=spec.type==='CE'?cdf(beD2)*100:cdf(-beD2)*100;
  const dailyDecayPct=Math.abs(g.theta)/Math.max(premium,1)*100;
  return {...spec,row,ready:true,financialReady,premium,greeks:g,targetPremium,capital,netProfit,roi,breakeven,pop,deltaScore:clamp(100-Math.abs(Math.abs(g.delta)-0.55)*200),popScore:clamp(pop),pnlScore:roi===null?null:clamp((roi/20)*100),thetaScore:clamp(100-dailyDecayPct),efficiency:financialReady?Math.abs(g.delta)/(premium*lotSize):null,score:null};
 });
 const maxEff=Math.max(0,...out.filter(x=>x.ready&&x.financialReady&&Number.isFinite(x.efficiency)).map(x=>x.efficiency));
 out.forEach(x=>{if(!x.ready||!x.financialReady||x.pnlScore===null||!Number.isFinite(x.pop))return;const capScore=maxEff>0?clamp(x.efficiency/maxEff*100):0;x.score=Math.round(0.25*x.popScore+0.20*x.deltaScore+0.25*x.pnlScore+0.15*x.thetaScore+0.15*capScore);});
 for(const type of ['CE','PE']){
  const eligible=out.filter(x=>x.type===type&&x.score!==null).sort((x,y)=>y.score-x.score);
  if(eligible.length)eligible[0].pick=true;
 }
 return {rows:out,lotSize,expiryReady:true,remainingYears:remaining,reason:null};
}
export {buildStrikePulse,buildOptionGreeks};
