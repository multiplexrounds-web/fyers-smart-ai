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
  const trend=centralTrendReady?(centralTrend.signal==="BULLISH"?100:centralTrend.signal==="BEARISH"?0:50):(ema20!==null&&ema50!==null?(ema20>ema50?100:ema20<ema50?0:50):null);
  const momentum=macd!==null&&signal!==null?(macd>signal?100:macd<signal?0:50):(rsi!==null?Math.max(0,Math.min(100,(rsi-30)/40*100)):null);
  const vwapScore=price!==null&&vwap!==null?(price>vwap?100:price<vwap?0:50):null;
  const oiReady=optionChainStatus==="live"&&calls!==null&&puts!==null&&calls>0&&puts>0;
  const oiScore=oiReady&&pcr!==null?Math.max(0,Math.min(100,50+(pcr-1)*100)):null;
  const volumeScore=volumeRatio===null?null:Math.max(0,Math.min(100,volumeRatio/1.5*100));
  const centralBreakout=centralDecision?.tool_contexts?.breakout_detection;
  const centralBreakoutReady=centralDecision?.status==="ready"&&centralBreakout?.status&&centralBreakout.status!=="PENDING";
  const breakScore=centralBreakoutReady?(centralBreakout.status==="BREAKOUT"?100:centralBreakout.status==="BREAKDOWN"?0:50):(breakout?.score===null||breakout?.score===undefined?null:Math.max(0,Math.min(100,Number(breakout.score))));
  const axes=[
    {label:"Trend",value:trend===null?null:Math.round(trend)},
    {label:"Momentum",value:momentum===null?null:Math.round(momentum)},
    {label:"VWAP",value:vwapScore===null?null:Math.round(vwapScore)},
    {label:"Volume",value:volumeScore===null?null:Math.round(volumeScore)},
    {label:"Option OI / PCR",value:oiScore===null?null:Math.round(oiScore)},
    {label:"Break strength",value:breakScore===null?null:Math.round(breakScore)}
  ];
  const available=axes.filter(x=>x.value!==null);
  return {axes,availableCount:available.length,overall:available.length?Math.round(available.reduce((s,x)=>s+x.value,0)/available.length):null,
    status:available.length>=4?"READY":available.length>=1?"PARTIAL":"DATA UNAVAILABLE",
    note:available.length>=4?"Radar values are heuristic evidence scores, not breakout probabilities, trade recommendations, or measured accuracy.": "Incomplete verified inputs: unavailable metrics are intentionally not scored. Radar values are evidence scores, not probabilities or trade recommendations."};
}
