/**
 * AI Breakout Radar — independent 0–100 evidence scores.
 * Uses only already-loaded 5m candles and the existing option-chain snapshot.
 * No network requests, persistence, broker actions, or feed changes.
 */
const n = v => v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v)) ? Number(v) : null;
const clamp = v => Math.max(0, Math.min(100, Number.isFinite(v) ? v : 0));
const round = v => Math.round(clamp(v) * 10) / 10;
const avg = xs => xs.length ? xs.reduce((a,b)=>a+b,0)/xs.length : null;

function candleTime(c) {
  const raw=c?.time ?? c?.timestamp;
  if (raw===null || raw===undefined) return null;
  const numeric=typeof raw==="string"&&raw.trim()!==""?Number(raw):null;
  const value=typeof raw==="number" ? (raw<1e12?raw*1000:raw) : (numeric!==null&&Number.isFinite(numeric)?(numeric<1e12?numeric*1000:numeric):Date.parse(raw));
  return Number.isFinite(value) ? value : null;
}
function ema(values, period) {
  if (values.length<period) return [];
  const alpha=2/(period+1), out=[];
  let value=avg(values.slice(0,period));
  out[period-1]=value;
  for(let i=period;i<values.length;i++){value=values[i]*alpha+value*(1-alpha);out[i]=value;}
  return out;
}
function atr14(rows) {
  const tr=[];
  for(let i=1;i<rows.length;i++){
    const h=n(rows[i].high),l=n(rows[i].low),pc=n(rows[i-1].close);
    if(h===null||l===null||pc===null)return null;
    tr.push(Math.max(h-l,Math.abs(h-pc),Math.abs(l-pc)));
  }
  if(tr.length<14)return null;
  let value=avg(tr.slice(0,14));
  for(let i=14;i<tr.length;i++)value=(value*13+tr[i])/14;
  return Number.isFinite(value)?value:null;
}
function candleParts(c) {
  const o=n(c.open),h=n(c.high),l=n(c.low),cl=n(c.close),height=h-l;
  if([o,h,l,cl].some(v=>v===null)||height<=0)return {body:0,upper:0,lower:0};
  return {body:Math.abs(cl-o)/height*100,upper:(h-Math.max(o,cl))/height*100,lower:(Math.min(o,cl)-l)/height*100};
}
function makeSignal(name,color,score,reason) {
  return {name,color,status:"CHECKED",confidence:round(score),score:round(score),active:false,reason};
}

export function buildBreakoutRadar({ indicators = {}, optionChain = null, optionChainStatus = "pending", breakout = null } = {}) {
  const raw=Array.isArray(breakout?.candles)?breakout.candles:[];
  const now=Date.now();
  const completed=raw.filter(c=>{
    const t=candleTime(c);
    return t!==null && t+300000<=now && n(c.open)!==null && n(c.high)!==null && n(c.low)!==null && n(c.close)!==null && n(c.high)>=n(c.low);
  });
  const blankSignals=[
    makeSignal("REAL BREAKOUT","#20B879",0,"Waiting for 50 completed 5m candles."),
    makeSignal("FAKE BREAKOUT","#E5A51A",0,"Waiting for 50 completed 5m candles."),
    makeSignal("BULL TRAP","#E34D55",0,"Waiting for 50 completed 5m candles."),
    makeSignal("BEARISH TRAP","#22B8CF",0,"Waiting for 50 completed 5m candles.")
  ];
  const pending=(reason)=>({axes:[],signals:blankSignals,availableCount:0,overall:0,status:"checked",active_signal:null,trade_opportunity:null,reason,note:"Scores are evidence-strength measures, not probabilities or trade recommendations.",diagnostics:{candles_received:completed.length,minimum_candles:50}});
  if(completed.length<50)return pending("CHECKED • NO SIGNAL — 50 completed 5-minute candles are required; received "+completed.length+".");
  const rows=completed.slice(-120), closes=rows.map(c=>n(c.close));
  const e20=ema(closes,20),e50=ema(closes,50),e12=ema(closes,12),e26=ema(closes,26);
  const macdLine=closes.map((_,i)=>e12[i]!==undefined&&e26[i]!==undefined?e12[i]-e26[i]:null);
  const validMacd=macdLine.filter(v=>v!==null);
  const macdSignalValues=ema(validMacd,9);
  const macdValue=validMacd[validMacd.length-1]??null, macdSignal=macdSignalValues[macdSignalValues.length-1]??null;
  const atr=atr14(rows), atrReady=atr!==null&&atr>0;
  const last=rows[rows.length-1], previous=rows.slice(-21,-1);
  const volumeBase=avg(previous.map(c=>n(c.volume)).filter(v=>v!==null&&v>0));
  const rvol=volumeBase>0&&n(last.volume)!==null?n(last.volume)/volumeBase:null;
  const volumeScore=rvol===null?0:clamp(rvol/1.5*100);
  const sessionDate=candleTime(last);
  const sameSession=rows.filter(c=>{const t=candleTime(c);return t!==null&&new Date(t).toDateString()===new Date(sessionDate).toDateString();});
  const vwapVolume=sameSession.reduce((s,c)=>s+Math.max(0,n(c.volume)||0),0);
  const vwap=vwapVolume>0?sameSession.reduce((s,c)=>s+((n(c.high)+n(c.low)+n(c.close))/3)*Math.max(0,n(c.volume)||0),0)/vwapVolume:null;
  const trendRatio=atrReady?(e20[e20.length-1]-e50[e50.length-1])/atr:null;
  const momentumRatio=atrReady&&macdValue!==null&&macdSignal!==null?(macdValue-macdSignal)/atr:null;
  const vwapRatio=atrReady&&vwap!==null?(n(last.close)-vwap)/atr:null;
  const trendScore=atrReady&&trendRatio!==null?clamp(50+trendRatio*100):0;
  const momentumScore=atrReady&&momentumRatio!==null?clamp(50+momentumRatio*500):0;
  const vwapScore=atrReady&&vwapRatio!==null?clamp(50+vwapRatio*100):0;
  const pcr=n(optionChain?.summary?.pcr);
  const pcrScore=pcr!==null?clamp((pcr-0.5)*100):0;
  const oiLive=optionChainStatus==="live"&&pcr!==null;
  const rowsOI=Array.isArray(optionChain?.options_chain)?optionChain.options_chain:[];
  const writing=(type)=>{
    const matched=rowsOI.filter(r=>r.option_type===type&&n(r.oi_change)>0&&n(r.change??r.ltp_change)<0);
    return matched.reduce((s,r)=>s+Math.max(0,n(r.oi_change)||0),0);
  };
  const callWriting=writing("CE"),putWriting=writing("PE"),writingTotal=callWriting+putWriting;
  const callWriteScore=writingTotal>0?clamp(callWriting/writingTotal*100):null;
  const putWriteScore=writingTotal>0?clamp(putWriting/writingTotal*100):null;
  const writingPriceChangeAvailable=rowsOI.some(r=>n(r.change??r.ltp_change)!==null);
  const realCandidate=rows[rows.length-2],follow=rows[rows.length-1],reference=rows.slice(-22,-2);
  const resistance=Math.max(...reference.map(c=>n(c.high))),support=Math.min(...reference.map(c=>n(c.low)));
  const realParts=candleParts(realCandidate),realBase=avg(reference.map(c=>n(c.volume)).filter(v=>v!==null&&v>0));
  const realRvol=realBase>0&&n(realCandidate.volume)!==null?n(realCandidate.volume)/realBase:null;
  const realVolumeScore=realRvol===null?0:clamp(realRvol/1.5*100);
  const up=realCandidate.close>resistance,down=realCandidate.close<support;
  const direction=up?"UP":down?"DOWN":(realCandidate.close>=(resistance+support)/2?"UP":"DOWN");
  const align=v=>direction==="UP"?v:100-v;
  const realWeighted=align(trendScore)*.25+align(momentumScore)*.25+align(vwapScore)*.20+realVolumeScore*.20+align(pcrScore)*.10;
  const nearBoundary=direction==="UP"?realCandidate.high>resistance||realCandidate.close>resistance:realCandidate.low<support||realCandidate.close<support;
  const followThrough=direction==="UP"?follow.high>realCandidate.high:follow.low<realCandidate.low;
  const distance=direction==="UP"?Math.max(0,resistance-realCandidate.close):Math.max(0,realCandidate.close-support);
  const proximity=atrReady?clamp((1-distance/(2*atr))*25):0;
  const realStructure=nearBoundary?(direction==="UP"?(realCandidate.close>resistance?1:.5):(realCandidate.close<support?1:.5)):(proximity/100);
  const realScore=realWeighted*realStructure*(followThrough?1:.5);
  const trapRef=rows.slice(-21,-1),trapResistance=Math.max(...trapRef.map(c=>n(c.high))),trapSupport=Math.min(...trapRef.map(c=>n(c.low)));
  const trapBase=avg(trapRef.map(c=>n(c.volume)).filter(v=>v!==null&&v>0));
  const trapRvol=trapBase>0&&n(last.volume)!==null?n(last.volume)/trapBase:null;
  const trapVolScore=trapRvol===null?0:clamp(trapRvol/1.5*100);
  const parts=candleParts(last),bullSweep=Math.max(0,last.high-trapResistance),bullReclaim=Math.max(0,trapResistance-last.close);
  const bearSweep=Math.max(0,trapSupport-last.low),bearReclaim=Math.max(0,last.close-trapSupport);
  const bullPrice=atrReady&&last.high>trapResistance?clamp((clamp(bullSweep/(atr*.5)*100)+clamp(bullReclaim/(atr*.5)*100))/2):0;
  const bearPrice=atrReady&&last.low<trapSupport?clamp((clamp(bearSweep/(atr*.5)*100)+clamp(bearReclaim/(atr*.5)*100))/2):0;
  const bullWick=clamp(parts.upper/50*100),bearWick=clamp(parts.lower/50*100);
  const lowVolume=clamp((50-trapVolScore)/50*100);
  const fakeVolume=clamp((45-trapVolScore)/45*100);
  const bearishMomentum=100-momentumScore;
  const bullishMomentum=momentumScore;
  const bullPcrTilt=clamp((50-pcrScore)/50*100);
  const bearPcrTilt=clamp(pcrScore/60*100);
  // The current read-only chain snapshot has OI change and LTP, but no verified
  // LTP-change field. Missing price-change must not be treated as zero writing.
  // Until both are present, use the available PCR tilt without inventing writing.
  const bullWritingPCR=callWriteScore===null?bullPcrTilt:(callWriteScore+bullPcrTilt)/2;
  const bearWritingPCR=putWriteScore===null?bearPcrTilt:(putWriteScore+bearPcrTilt)/2;
  const bullScore=bullPrice*.35+bullWick*.20+lowVolume*.15+bullWritingPCR*.20+bearishMomentum*.10;
  const bearScore=bearPrice*.35+bearWick*.20+bearWritingPCR*.25+clamp((momentumScore-50)/50*100)*.20;
  const fakeUp=realCandidate.high>resistance&&realCandidate.close<=resistance&&follow.close<=resistance;
  const fakeDown=realCandidate.low<support&&realCandidate.close>=support&&follow.close>=support;
  const fakeSweep=fakeUp?Math.max(0,realCandidate.high-resistance):fakeDown?Math.max(0,support-realCandidate.low):0;
  const fakeReclaim=fakeUp?Math.max(0,resistance-follow.close):fakeDown?Math.max(0,follow.close-support):0;
  const fakePrice=atrReady&&(fakeUp||fakeDown)?clamp((clamp(fakeSweep/(atr*.5)*100)+clamp(fakeReclaim/(atr*.5)*100))/2):0;
  const fakeMomentum=clamp((45-(fakeUp?momentumScore:100-momentumScore))/45*100);
  const fakeScore=fakePrice*.40+fakeVolume*.30+fakeMomentum*.30;
  const ready=atrReady&&realRvol!==null&&trapRvol!==null&&oiLive&&vwap!==null&&macdValue!==null&&macdSignal!==null;
  const signals=[
    makeSignal("REAL BREAKOUT","#20B879",realScore,"Trend, momentum, VWAP, relative volume and PCR weighted 25/25/20/20/10; breakout structure and follow-through are also checked."),
    makeSignal("FAKE BREAKOUT","#E5A51A",fakeScore,"Graded range rejection, weak relative-volume score and weak directional momentum."),
    makeSignal("BULL TRAP","#E34D55",bullScore,"Graded resistance rejection, upper wick, low relative volume, call-writing/PCR tilt and bearish momentum."),
    makeSignal("BEARISH TRAP","#22B8CF",bearScore,"Graded support reclaim, lower wick, put-writing/PCR tilt and momentum recovery.")
  ];
  const sorted=signals.map((s,i)=>({name:s.name,score:s.score,index:i})).sort((a,b)=>b.score-a.score);
  const max=sorted[0],second=sorted[1],margin=round(max.score-second.score);
  let status="checked",activeSignal=null,reason=ready?"CHECKED • NO SIGNAL — score threshold or 15-point separation not met.":"CHECKED • NO SIGNAL — required ATR, VWAP, volume or live OI/PCR input is unavailable.";
  if(ready&&max.score>=75&&margin>=15){status="active";activeSignal=max.name;signals[max.index].status="ACTIVE";signals[max.index].active=true;reason="Confirmed by independent signal scores: MaxScore "+round(max.score)+", SecondScore "+round(second.score)+", margin "+margin+".";}
  const axes=[
    {label:"Trend bias",value:round(trendScore),detail:"EMA20−EMA50 normalized by ATR(14); ±0.50 ATR maps to 0–100."},
    {label:"Momentum bias",value:round(momentumScore),detail:"MACD(12,26,9) histogram normalized by ATR(14); ±0.10 ATR maps to 0–100."},
    {label:"VWAP position",value:round(vwapScore),detail:"Close−session VWAP normalized by ATR(14); ±0.50 ATR maps to 0–100."},
    {label:"Relative volume",value:round(volumeScore),detail:rvol===null?"Volume baseline unavailable":rvol.toFixed(2)+"x vs prior 20 completed candles; 1.5x maps to 100."},
    {label:"OI / PCR tilt",value:round(pcrScore),detail:pcr===null?"Live PCR unavailable":"PCR "+pcr.toFixed(2)+"; 0.50–1.50 maps to 0–100."}
  ];
  return {axes,signals,availableCount:5,overall:round((trendScore+momentumScore+vwapScore+volumeScore+pcrScore)/5),status,active_signal:activeSignal,trade_opportunity:null,reason,max_score:round(max.score),second_score:round(second.score),score_margin:margin,note:"Scores are evidence-strength measures, not probabilities, accuracy estimates or trade recommendations.",diagnostics:{candles_received:completed.length,minimum_candles:50,reference_candles:reference.length,atr14:atr,atr_ready:atrReady,volume_baseline_ready:realRvol!==null&&trapRvol!==null,pcr_ready:oiLive,oi_writing_price_change_available:writingPriceChangeAvailable,real_breakout_direction:direction,guardrail_max_score:75,guardrail_min_margin:15}};
}
