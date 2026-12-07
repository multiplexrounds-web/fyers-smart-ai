/**
 * Vgrow AI Breakout Intelligence.
 * Pure read-only analysis of snapshots already held by the app.
 * It performs no broker requests and never places orders.
 */
const num = value => value !== null && value !== undefined && Number.isFinite(Number(value)) ? Number(value) : null;

export function analyzeBreakout({ candles = [], indicators = {}, optionChain = null, marketBias = null } = {}) {
  const valid = Array.isArray(candles) ? candles.filter(c => c && num(c.high) !== null && num(c.low) !== null && num(c.close) !== null) : [];
  if (valid.length < 21) return { status: "PENDING", label: "WAITING FOR 21 VERIFIED CANDLES", score: null, direction: null, reasons: ["At least 21 verified candles are required: 20 prior candles plus the current candle."], level: null, volumeRatio: null };
  const last = valid[valid.length - 1], prev = valid[valid.length - 2], history = valid.slice(-21, -1);
  const rangeHigh = Math.max(...history.map(c => Number(c.high)));
  const rangeLow = Math.min(...history.map(c => Number(c.low)));
  const close = Number(last.close), high = Number(last.high), low = Number(last.low);
  const baselineVolume = history.reduce((sum, c) => sum + Math.max(0, num(c.volume) || 0), 0) / history.length;
  const volume = num(last.volume);
  const volumeRatio = baselineVolume > 0 && volume !== null ? volume / baselineVolume : null;
  const vwap = num(indicators.vwap), ema20 = num(indicators.ema20), ema50 = num(indicators.ema50);
  const rsi = num(indicators.rsi14), macd = num(indicators.macd), macdSignal = num(indicators.macd_signal);
  const pcr = num(optionChain?.summary?.pcr);
  const calls = num(optionChain?.summary?.call_oi), puts = num(optionChain?.summary?.put_oi);
  const oiReady = optionChain?.status === "live" && calls !== null && puts !== null && calls > 0 && puts > 0;
  const bullTrend = (ema20 !== null && ema50 !== null && ema20 > ema50) || (rsi !== null && rsi >= 55) || (macd !== null && macdSignal !== null && macd > macdSignal);
  const bearTrend = (ema20 !== null && ema50 !== null && ema20 < ema50) || (rsi !== null && rsi <= 45) || (macd !== null && macdSignal !== null && macd < macdSignal);
  const bias = String(marketBias || "").toUpperCase();
  const bullOI = oiReady && puts > calls && pcr !== null && pcr >= 1.05;
  const bearOI = oiReady && calls > puts && pcr !== null && pcr <= 0.95;
  const bullVWAP = vwap !== null && close > vwap;
  const bearVWAP = vwap !== null && close < vwap;
  const bullRetest = Number(prev.close) > rangeHigh && low <= rangeHigh * 1.003 && close >= rangeHigh;
  const bearRetest = Number(prev.close) < rangeLow && high >= rangeLow * 0.997 && close <= rangeLow;
  const fakeUp = high > rangeHigh && close <= rangeHigh;
  const fakeDown = low < rangeLow && close >= rangeLow;
  const breakout = close > rangeHigh;
  const breakdown = close < rangeLow;
  const volumeConfirmed = volumeRatio !== null && volumeRatio >= 1.2;
  const reasons = [];
  let direction = null, label = "NO CONFIRMED BREAKOUT / BREAKDOWN", level = null, score = 0;
  if (fakeUp) {
    direction = "FAKE_BREAKOUT"; label = "FAKE BREAKOUT • BULL TRAP"; level = rangeHigh;
    score = 25 + (volumeConfirmed ? 10 : 0) + (bearTrend ? 15 : 0) + (bearOI ? 15 : 0) + (bearVWAP ? 5 : 0);
    reasons.push("Price traded above the reference resistance but the candle closed back below it.", volumeConfirmed ? "Above-average volume confirms strong rejection activity." : "Volume did not confirm a strong rejection.");
  } else if (fakeDown) {
    direction = "FAKE_BREAKDOWN"; label = "FAKE BREAKDOWN • BEAR TRAP"; level = rangeLow;
    score = 25 + (volumeConfirmed ? 10 : 0) + (bullTrend ? 15 : 0) + (bullOI ? 15 : 0) + (bullVWAP ? 5 : 0);
    reasons.push("Price traded below the reference support but the candle closed back above it.", volumeConfirmed ? "Above-average volume confirms strong reclaim activity." : "Volume did not confirm a strong reclaim.");
  } else if (breakout || breakdown) {
    const up = breakout; direction = up ? "BREAKOUT" : "BREAKDOWN"; level = up ? rangeHigh : rangeLow;
    const trend = up ? bullTrend : bearTrend, oi = up ? bullOI : bearOI, vwapOK = up ? bullVWAP : bearVWAP, retest = up ? bullRetest : bearRetest;
    score = 25 + (volumeConfirmed ? 20 : 0) + (retest ? 20 : 0) + (trend ? 15 : 0) + (oi ? 15 : 0) + (vwapOK ? 5 : 0);
    if (trend) reasons.push("Trend indicators support the direction.");
    if (oi) reasons.push("Aggregate option-chain OI and PCR support the direction.");
    if (vwapOK) reasons.push("Price is on the confirming side of VWAP.");
    if (retest) reasons.push("Break level retest held.");
    if (volumeConfirmed) reasons.push("Volume is at least 1.2x the prior 20-candle average.");
    else reasons.push("Breakout/breakdown volume confirmation is missing.");
    label = score >= 80 && volumeConfirmed && trend && oi && retest ? (up ? "REAL BREAKOUT • CONFIRMED" : "REAL BREAKDOWN • CONFIRMED") : (up ? "BREAKOUT • WAIT FOR CONFIRMATION" : "BREAKDOWN • WAIT FOR CONFIRMATION");
  } else {
    reasons.push("The latest candle has not closed beyond the 20-candle reference range.");
    if (close >= rangeHigh * 0.997) reasons.push("Price is testing resistance.");
    if (close <= rangeLow * 1.003) reasons.push("Price is testing support.");
  }
  if (bias === "BULLISH" && direction === "BREAKDOWN") reasons.push("Warning: market bias conflicts with the downside break.");
  if (bias === "BEARISH" && direction === "BREAKOUT") reasons.push("Warning: market bias conflicts with the upside break.");
  return { status: "READY", label, direction, score: direction ? Math.min(100, Math.round(score)) : null, level, rangeHigh, rangeLow, volumeRatio: volumeRatio === null ? null : Number(volumeRatio.toFixed(2)), retest: direction === "BREAKOUT" ? bullRetest : direction === "BREAKDOWN" ? bearRetest : false, timeframe: "Selected chart timeframe", reasons, order_execution: false, mode: "READ ONLY", accuracy_claim: "Unverified until historical backtest and paper-trading validation." };
}
