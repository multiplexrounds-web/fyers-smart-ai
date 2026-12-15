/**
 * Read-only breakout radar scores from snapshots already present in App state.
 * Scores are evidence-strength indicators, not probabilities or accuracy.
 */
const n = value => value !== null && value !== undefined && Number.isFinite(Number(value)) ? Number(value) : null;

export function buildBreakoutRadar({ indicators = {}, optionChain = null, optionChainStatus = "pending", breakout = null, centralDecision = null } = {}) {
  const ema20=n(indicators.ema20), ema50=n(indicators.ema50), rsi=n(indicators.rsi14);
  const macd=n(indicators.macd), signal=n(indicators.macd_signal), vwap=n(indicators.vwap);
  const pcr=n(optionChain?.summary?.pcr), calls=n(optionChain?.summary?.call_oi), puts=n(optionChain?.summary?.put_oi);
  const candles=Array.isArray(breakout?.candles)?breakout.candles:[];
  const last=candles[candles.length-1];
  const prior=candles.slice(-21,-1);
  const avg=prior.length?prior.reduce((s,c)=>s+Math.max(0,n(c.volume)||0),0)/prior.length:0;
  const vol=n(last?.volume);
  const volumeRatio=avg>0&&vol!==null?vol/avg:null;
  const price=n(last?.close);
  const centralTrend=centralDecision?.tool_contexts?.trend_detection;
  const centralTrendReady=centralDecision?.status==="ready"&&centralTrend?.status==="ready";
  const trend=centralTrendReady?(centralTrend.signal==="BULLISH"?100:centralTrend.signal==="BEARISH"?0:50):(ema20!==null&&ema50!==null)?(ema20>ema50?100:ema20<ema50?0:50):(rsi!==null?Math.max(0,Math.min(100,(rsi-30)/40*100)):50);
  const momentum=macd!==null&&signal!==null?(macd>signal?100:macd<signal?0:50):(rsi!==null?Math.max(0,Math.min(100,(rsi-30)/40*100)):50);
  const vwapScore=price!==null&&vwap!==null?(price>vwap?100:price<vwap?0:50):50;
  const oiReady=optionChainStatus==="live"&&calls!==null&&puts!==null&&calls>0&&puts>0;
  const oiScore=oiReady&&pcr!==null?Math.max(0,Math.min(100,50+(pcr-1)*100)):null;
  const volumeScore=volumeRatio===null?null:Math.max(0,Math.min(100,volumeRatio/1.5*100));
  const centralBreakout=centralDecision?.tool_contexts?.breakout_detection;
  const centralBreakoutReady=centralDecision?.status==="ready"&&centralBreakout?.status&&centralBreakout.status!=="PENDING";
  const breakScore=centralBreakoutReady?(centralBreakout.status==="BREAKOUT"?100:centralBreakout.status==="BREAKDOWN"?0:50):(breakout?.score===null||breakout?.score===undefined?null:Math.max(0,Math.min(100,Number(breakout.score))));
  const axes=[
    {label:"Trend bias",value:Math.round(trend),detail:centralTrendReady?"Central Engine trend: "+centralTrend.signal:(ema20!==null&&ema50!==null?"EMA20 "+(ema20>ema50?"above":"below")+" EMA50":rsi!==null?"RSI-based fallback":"EMA/RSI unavailable")},
    {label:"Momentum bias",value:Math.round(momentum),detail:macd!==null&&signal!==null?"MACD "+(macd>signal?"above":"below")+" signal line":rsi!==null?"RSI-based fallback":"MACD/RSI unavailable"},
    {label:"VWAP position",value:Math.round(vwapScore),detail:price!==null&&vwap!==null?"Price "+(price>vwap?"above":price<vwap?"below":"at")+" VWAP":"Price or VWAP unavailable"},
    {label:"Relative volume",value:volumeScore===null?null:Math.round(volumeScore),detail:volumeRatio===null?"Current/average volume unavailable":volumeRatio.toFixed(2)+"x vs prior 20 candles; 1.5x maps to 100"},
    {label:"OI / PCR tilt",value:oiScore===null?null:Math.round(oiScore),detail:oiReady&&pcr!==null?"Aggregate PCR "+pcr.toFixed(2)+"; directional tilt only":"Live aggregate call/put OI or PCR unavailable"},
    {label:"Breakout state",value:breakScore===null?null:Math.round(breakScore),detail:centralBreakoutReady?"Central breakout state: "+centralBreakout.status:(breakScore===null?"No breakout score available":"Local breakout heuristic; no central confirmation")}
  ];
  const available=axes.filter(x=>x.value!==null);
  return {axes,availableCount:available.length,overall:available.length?Math.round(available.reduce((s,x)=>s+x.value,0)/available.length):null,
    status:available.length>=3?"READY":"PARTIAL",
    note:"Scores describe directional/condition evidence only; they are not probabilities, accuracy estimates, or trade recommendations."};
}
