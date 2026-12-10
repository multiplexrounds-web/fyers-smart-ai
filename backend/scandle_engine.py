"""Pure read-only SCandle Engine calculations. No market I/O, sockets or order execution."""
from math import isfinite
from datetime import datetime
from zoneinfo import ZoneInfo


def _n(value):
    try:
        x = float(value)
        return x if isfinite(x) else None
    except (TypeError, ValueError, OverflowError):
        return None


def _ema(values, period):
    if len(values) < period:
        return None
    alpha = 2.0 / (period + 1)
    current = sum(values[:period]) / period
    for value in values[period:]:
        current = alpha * value + (1 - alpha) * current
    return current


def _rsi(values, period=14):
    if len(values) <= period:
        return None
    changes = [values[i] - values[i - 1] for i in range(1, len(values))]
    gains = [max(v, 0) for v in changes]
    losses = [max(-v, 0) for v in changes]
    avg_gain = sum(gains[:period]) / period
    avg_loss = sum(losses[:period]) / period
    for i in range(period, len(gains)):
        avg_gain = (avg_gain * (period - 1) + gains[i]) / period
        avg_loss = (avg_loss * (period - 1) + losses[i]) / period
    return 100.0 if avg_loss == 0 else 100.0 - 100.0 / (1.0 + avg_gain / avg_loss)


def _atr(candles, period=14):
    if len(candles) < period + 1:
        return None
    tr = []
    for i in range(1, len(candles)):
        h, l, pc = (_n(candles[i].get(k)) for k in ("high", "low", "close"))
        pc = _n(candles[i - 1].get("close"))
        if None in (h, l, pc):
            return None
        tr.append(max(h - l, abs(h - pc), abs(l - pc)))
    return sum(tr[-period:]) / period


def _rvol(candles, period=20):
    if len(candles) < period + 1:
        return None
    current = _n(candles[-1].get("volume"))
    previous = [_n(c.get("volume")) for c in candles[-period-1:-1]]
    if current is None or any(v is None for v in previous):
        return None
    average = sum(previous) / period
    return current / average if average > 0 else None


def _session_vwap(candles):
    if not candles:
        return None
    try:
        last_date = datetime.fromtimestamp(int(candles[-1]["time"]), ZoneInfo("Asia/Kolkata")).date()
        session = [row for row in candles if datetime.fromtimestamp(int(row["time"]), ZoneInfo("Asia/Kolkata")).date() == last_date]
        volume = sum(_n(row.get("volume")) or 0 for row in session)
        if volume <= 0:
            return None
        pv = sum((((_n(row.get("high") or 0) + _n(row.get("low") or 0) + _n(row.get("close") or 0)) / 3) * (_n(row.get("volume")) or 0)) for row in session)
        return pv / volume
    except (KeyError, TypeError, ValueError, OverflowError, OSError):
        return None


def _indicators(candles):
    closes = [_n(c.get("close")) for c in candles]
    if any(v is None for v in closes):
        return {}
    return {
        "ema9": _ema(closes, 9), "ema21": _ema(closes, 21),
        "rsi14": _rsi(closes, 14), "atr14": _atr(candles, 14),
        "vwap": _n(candles[-1].get("vwap")) or _session_vwap(candles),
        "rvol": _rvol(candles, 20),
    }


def evaluate_entry_triggers(entry_candles, trend_candles, vwap=None):
    """Evaluate user-specified A/B/C triggers with 5m trend and 1m/5m entry data."""
    if not isinstance(entry_candles, list) or len(entry_candles) < 22:
        return {"status": "DATA_UNAVAILABLE", "triggers": []}
    if not isinstance(trend_candles, list) or len(trend_candles) < 22:
        return {"status": "DATA_UNAVAILABLE", "triggers": []}
    trend = _indicators(trend_candles)
    entry = _indicators(entry_candles)
    last, prev = entry_candles[-1], entry_candles[-2]
    close, op, high, low = (_n(last.get(k)) for k in ("close", "open", "high", "low"))
    ph, pl = _n(prev.get("high")), _n(prev.get("low"))
    vwap = _n(vwap if vwap is not None else entry.get("vwap"))
    trend_vwap = trend.get("vwap")
    if None in (close, op, high, low, ph, pl, vwap, trend_vwap) or None in (trend["ema9"], trend["ema21"]):
        return {"status": "DATA_UNAVAILABLE", "triggers": []}
    trend_close = _n(trend_candles[-1].get("close"))
    bull = close > vwap and trend_close is not None and trend_close > trend_vwap and trend["ema9"] > trend["ema21"]
    bear = close < vwap and trend_close is not None and trend_close < trend_vwap and trend["ema9"] < trend["ema21"]
    ema9, ema21 = entry["ema9"], entry["ema21"]
    if ema9 is None or ema21 is None:
        return {"status": "DATA_UNAVAILABLE", "triggers": []}
    triggers = []
    if bull and low <= ema9 <= high and close > op and close > ph:
        triggers.append("A_9_EMA_PULLBACK_BULLISH")
    if bear and low <= ema9 <= high and close < op and close < pl:
        triggers.append("A_9_EMA_PULLBACK_BEARISH")
    rsi_now = entry["rsi14"]
    prior_rsi = _rsi([_n(c.get("close")) for c in entry_candles[:-1]], 14)
    if rsi_now is not None and prior_rsi is not None:
        near = abs(close-vwap) <= max(2.0, close*0.0015)
        if near and low <= vwap and prior_rsi <= 52 < rsi_now:
            triggers.append("B_VWAP_BOUNCE_BULLISH")
        if near and high >= vwap and prior_rsi >= 48 > rsi_now:
            triggers.append("B_VWAP_REJECTION_BEARISH")
    ratio = entry["rvol"]
    for count in (3, 4):
        group = entry_candles[-count-1:-1]
        if len(group) != count:
            continue
        range_high = max(_n(c.get("high")) for c in group)
        range_low = min(_n(c.get("low")) for c in group)
        if range_high is None or range_low is None:
            continue
        if range_high-range_low <= 12 and ratio is not None and ratio >= 1.2:
            if close > range_high:
                triggers.append("C_MICRO_BREAKOUT_BULLISH")
                break
            if close < range_low:
                triggers.append("C_MICRO_BREAKOUT_BEARISH")
                break
    atr_pass = trend["atr14"] is not None and trend["atr14"] >= 12
    return {"status": "READY" if atr_pass else "ATR_FILTER_BLOCKED",
            "triggers": list(dict.fromkeys(triggers)) if atr_pass else [],
            "trend_5m": "BULLISH" if bull else "BEARISH" if bear else "SIDEWAYS",
            "atr14_5m": trend["atr14"], "atr_filter_passed": atr_pass,
            "entry_indicators": entry}


def risk_levels(entry_index, atr14):
    """Index-point levels exactly as supplied; caller handles long/short direction."""
    entry, atr = _n(entry_index), _n(atr14)
    if entry is None or atr is None:
        return {"status": "DATA_UNAVAILABLE"}
    sl_points = 0.85 * atr
    return {"status": "READY", "stop_loss_points": round(sl_points, 2),
            "user_sl_range_points": [10, 12],
            "target_1_points": 20, "target_2_points": 30,
            "target_1_quantity_percent": 70, "target_2_quantity_percent": 30,
            "breakeven_trigger_points": 12, "runner_stop_after_t1_points": 15,
            "long": {"stop_loss": round(entry-sl_points, 2), "target_1": round(entry+20, 2), "target_2": round(entry+30, 2)},
            "short": {"stop_loss": round(entry+sl_points, 2), "target_1": round(entry-20, 2), "target_2": round(entry-30, 2)}}


def market_verdict(inputs):
    """Return a score over available weighted components; missing breadth stays unscored."""
    score, available, details = 0, 0, {}
    price = inputs.get("price_trend") or {}
    price_candles = price.get("candles")
    if isinstance(price_candles, list) and len(price_candles) >= 21:
        calc = _indicators(price_candles)
        last_close = _n(price_candles[-1].get("close"))
        if calc.get("vwap") is not None and calc.get("ema9") is not None and calc.get("ema21") is not None:
            price = dict(price, above_vwap=last_close > calc["vwap"],
                         ema9_above_ema21=calc["ema9"] > calc["ema21"])
            if price.get("supertrend") is None:
                price["supertrend"] = None
    if all(price.get(k) is not None for k in ("above_vwap", "ema9_above_ema21", "supertrend")):
        points = 35 if price["above_vwap"] and price["ema9_above_ema21"] and price["supertrend"] == "BULLISH" else -35 if (not price["above_vwap"] and not price["ema9_above_ema21"] and price["supertrend"] == "BEARISH") else 0
        score += points; available += 35; details["price_trend"] = points
    else: details["price_trend"] = "DATA UNAVAILABLE"
    chain = inputs.get("option_chain") or {}
    pcr = _n(chain.get("pcr"))
    if pcr is not None and chain.get("atm_call_unwinding") is not None and chain.get("atm_put_unwinding") is not None:
        points = 30 if pcr > 1.25 and chain["atm_call_unwinding"] else -30 if pcr < 0.75 and chain["atm_put_unwinding"] else 0
        score += points; available += 30; details["option_chain"] = points
    else: details["option_chain"] = "DATA UNAVAILABLE"
    momentum = inputs.get("momentum") or {}
    momentum_candles = momentum.get("candles")
    if isinstance(momentum_candles, list) and len(momentum_candles) >= 21:
        calc = _indicators(momentum_candles)
        momentum = dict(momentum, rsi14=momentum.get("rsi14") if momentum.get("rsi14") is not None else calc.get("rsi14"),
                        rvol=momentum.get("rvol") if momentum.get("rvol") is not None else calc.get("rvol"))
    rsi, rvol = _n(momentum.get("rsi14")), _n(momentum.get("rvol"))
    if rsi is not None and rvol is not None:
        points = 20 if rsi > 60 and rvol > 1.3 else -20 if rsi < 40 and rvol > 1.3 else 0
        score += points; available += 20; details["momentum_volume"] = points
    else: details["momentum_volume"] = "DATA UNAVAILABLE"
    breadth = inputs.get("breadth") or {}
    if breadth.get("advancing_count") is not None and breadth.get("banknifty_direction") is not None:
        count = int(breadth["advancing_count"])
        points = 15 if count >= 35 and breadth["banknifty_direction"] == "BULLISH" else -15 if count <= 15 and breadth["banknifty_direction"] == "BEARISH" else 0
        score += points; available += 15; details["breadth"] = points
    else: details["breadth"] = "DATA UNAVAILABLE"
    verdict = "DATA UNAVAILABLE" if available == 0 else "STRONG BUY" if score >= 70 else "MODERATE BUY" if score >= 30 else "STRONG SELL" if score <= -70 else "MODERATE SELL" if score <= -30 else "NEUTRAL / CHOPPY"
    return {"score": score, "available_points": available, "maximum_available_points": 100,
            "score_label": f"{score}/{available}", "verdict": verdict, "components": details}


def _adx(candles, period=14):
    if len(candles) < period * 2 + 1:
        return None
    plus_dm, minus_dm, tr = [], [], []
    for i in range(1, len(candles)):
        high, low = _n(candles[i].get("high")), _n(candles[i].get("low"))
        ph, pl, pc = (_n(candles[i-1].get(k)) for k in ("high", "low", "close"))
        if None in (high, low, ph, pl, pc):
            return None
        up, down = high-ph, pl-low
        plus_dm.append(up if up > down and up > 0 else 0.0)
        minus_dm.append(down if down > up and down > 0 else 0.0)
        tr.append(max(high-low, abs(high-pc), abs(low-pc)))
    smooth_tr = sum(tr[:period])
    smooth_plus, smooth_minus = sum(plus_dm[:period]), sum(minus_dm[:period])
    dx = []
    for i in range(period, len(tr)):
        if i > period:
            smooth_tr = smooth_tr - smooth_tr/period + tr[i]
            smooth_plus = smooth_plus - smooth_plus/period + plus_dm[i]
            smooth_minus = smooth_minus - smooth_minus/period + minus_dm[i]
        if smooth_tr <= 0:
            continue
        pdi, mdi = 100*smooth_plus/smooth_tr, 100*smooth_minus/smooth_tr
        dx.append(100*abs(pdi-mdi)/(pdi+mdi) if pdi+mdi else 0.0)
    if len(dx) < period:
        return None
    adx = sum(dx[:period])/period
    for value in dx[period:]:
        adx = (adx*(period-1)+value)/period
    return adx


def next_candle_probability(candle, previous_candles, indicators):
    """Calculate the specified green score; undefined buckets are reported, not guessed."""
    if not isinstance(candle, dict) or not isinstance(previous_candles, list):
        return {"status": "DATA UNAVAILABLE"}
    o, h, l, c = (_n(candle.get(k)) for k in ("open", "high", "low", "close"))
    if None in (o, h, l, c) or h <= l:
        return {"status": "DATA UNAVAILABLE"}
    span = h-l
    body = abs(c-o)/span*100
    upper = (h-max(o,c))/span*100
    lower = (min(o,c)-l)/span*100
    green = c > o
    candle_points = 35 if green and body >= 65 and upper < 15 else 28 if green and lower >= 45 else 8 if green and upper >= 40 else 0
    # Derive missing technical inputs from the same supplied 5m candle snapshot.
    history = [x for x in previous_candles if isinstance(x, dict)]
    all_candles = history + [candle]
    derived = _indicators(all_candles)
    indicators = dict(indicators)
    for key in ("vwap", "ema9", "ema21", "rsi14", "rvol"):
        if indicators.get(key) is None and derived.get(key) is not None:
            indicators[key] = derived[key]
    if indicators.get("adx14") is None:
        indicators["adx14"] = _adx(all_candles, 14)
    if indicators.get("ema9_pullback_bounce") is None and indicators.get("ema9") is not None:
        e9 = indicators["ema9"]
        indicators["ema9_pullback_bounce"] = l <= e9 <= h and c > e9 and c > o
    close, vwap, ema9, ema21 = c, *(_n(indicators.get(k)) for k in ("vwap", "ema9", "ema21"))
    if None in (vwap, ema9, ema21):
        # Missing inputs remain unavailable; do not manufacture a score.
        trend_points = None
    elif close > vwap and close > ema9 and ema9 > ema21:
        trend_points = 30
    elif indicators.get("ema9_pullback_bounce") is True:
        trend_points = 24
    elif close > vwap and close < ema9:
        trend_points = 12
    elif close < vwap and close < ema9:
        trend_points = 0
    else:
        # All trend inputs exist, but the setup is mixed/sideways: neutral half-score.
        trend_points = 15
    rvol = _n(indicators.get("rvol"))
    if rvol is None:
        rvol = _rvol(all_candles, 20)
    if rvol is None:
        volume_points = None
    elif green and rvol >= 1.3:
        volume_points = 20
    elif green and 0.9 <= rvol <= 1.29:
        volume_points = 12
    elif green and rvol < 0.8:
        volume_points = 5
    elif not green and rvol >= 1.3:
        volume_points = 0
    else:
        # RVOL is known, but it does not meet a directional bucket: neutral score.
        volume_points = 8
    closes = [_n(x.get("close")) for x in history] + [c]
    closes = [x for x in closes if x is not None]
    rsi, adx = _n(indicators.get("rsi14")), _n(indicators.get("adx14"))
    if rsi is None:
        rsi = _rsi(closes, 14)
    if adx is None and len(all_candles) >= 29:
        adx = _adx(all_candles, 14)
    ema9 = _n(indicators.get("ema9"))
    if ema9 is None: ema9 = _ema(closes, 9)
    ema21 = _n(indicators.get("ema21"))
    if ema21 is None: ema21 = _ema(closes, 21)
    if indicators.get("ema9") is None:
        indicators = dict(indicators, ema9=ema9, ema21=ema21)
    rsi_previous = _rsi(closes[:-1], 14) if len(closes) > 15 else None
    rsi_rising = indicators.get("rsi_rising") is True or (rsi is not None and rsi_previous is not None and rsi > rsi_previous)
    if rsi is None or adx is None:
        rsi_points = None
    elif 55 <= rsi <= 72 and rsi_rising and adx > 20:
        rsi_points = 15
    elif rsi < 30 and green:
        rsi_points = 11
    elif rsi > 76:
        rsi_points = 4
    elif rsi < 45 and rsi_rising is False:
        rsi_points = 0
    else:
        # RSI and ADX are available; unclassified momentum is treated as neutral.
        rsi_points = 7
    components = {"candle_wick": candle_points, "trend": trend_points, "rvol": volume_points, "rsi_adx": rsi_points}
    if any(v is None for v in components.values()):
        return {"status": "PARTIAL_DATA", "components": components, "body_percent": round(body, 2),
                "upper_wick_percent": round(upper, 2), "lower_wick_percent": round(lower, 2),
                "rvol": round(rvol, 2) if rvol is not None else None,
                "source_candle_time": candle.get("time")}
    green_score = sum(components.values())
    return {"status": "READY", "green_probability": green_score, "red_probability": 100-green_score,
            "components": components, "body_percent": round(body, 2),
            "upper_wick_percent": round(upper, 2), "lower_wick_percent": round(lower, 2),
            "rvol": round(rvol, 2) if rvol is not None else None,
            "source_candle_time": candle.get("time")}
