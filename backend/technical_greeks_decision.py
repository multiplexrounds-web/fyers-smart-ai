"""Pure, read-only technical + option Greeks decision logic.

Consumes snapshots already supplied by the app. It does not fetch market data,
open sockets, poll endpoints, authorize brokers, or place orders.
"""
from datetime import datetime, timezone
from zoneinfo import ZoneInfo
import math


def _num(value):
    try:
        result = float(value)
        return result if math.isfinite(result) else None
    except (TypeError, ValueError, OverflowError):
        return None


def _stamp(value):
    if value is None:
        return None
    if isinstance(value, (int, float)):
        number = float(value)
        if number > 1e12:
            number /= 1000.0
        try:
            return datetime.fromtimestamp(number, tz=timezone.utc)
        except (ValueError, OSError, OverflowError):
            return None
    raw = str(value).strip()
    if not raw:
        return None
    try:
        number = float(raw)
        if number > 1e12:
            number /= 1000.0
        return datetime.fromtimestamp(number, tz=timezone.utc)
    except (ValueError, OSError, OverflowError):
        pass
    try:
        parsed = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        return parsed.replace(tzinfo=timezone.utc) if parsed.tzinfo is None else parsed.astimezone(timezone.utc)
    except ValueError:
        return None


def _ema(values, period):
    if len(values) < period:
        return None
    alpha = 2.0 / (period + 1.0)
    value = sum(values[:period]) / period
    for item in values[period:]:
        value = alpha * item + (1.0 - alpha) * value
    return value


def _rsi(values, period=14):
    if len(values) < period + 1:
        return None
    changes = [values[i] - values[i - 1] for i in range(1, len(values))]
    gains = [max(x, 0.0) for x in changes]
    losses = [max(-x, 0.0) for x in changes]
    avg_gain = sum(gains[:period]) / period
    avg_loss = sum(losses[:period]) / period
    for gain, loss in zip(gains[period:], losses[period:]):
        avg_gain = (avg_gain * (period - 1) + gain) / period
        avg_loss = (avg_loss * (period - 1) + loss) / period
    if avg_loss == 0:
        return 100.0 if avg_gain > 0 else 50.0
    rs = avg_gain / avg_loss
    return 100.0 - (100.0 / (1.0 + rs))


def _macd(values):
    if len(values) < 36:
        return None
    alpha12, alpha26 = 2 / 13, 2 / 27
    fast = sum(values[:12]) / 12
    slow = sum(values[:26]) / 26
    line = []
    for index, price in enumerate(values):
        if index >= 12:
            fast = alpha12 * price + (1 - alpha12) * fast
        if index >= 26:
            slow = alpha26 * price + (1 - alpha26) * slow
            line.append(fast - slow)
    if len(line) < 10:
        return None
    signal = _ema(line, 9)
    # The previous signal is calculated from the MACD history without its last point.
    previous_signal = _ema(line[:-1], 9)
    if signal is None or previous_signal is None:
        return None
    return {"line": line[-1], "signal": signal, "previous_line": line[-2],
            "previous_signal": previous_signal}


def _candle_value(candle, key):
    return _num(candle.get(key)) if isinstance(candle, dict) else None


def _tick_round(value):
    return round(math.floor(value * 20.0 + 0.5) / 20.0, 2)


def evaluate_technical_greeks(indicators=None, tool_inputs=None, now=None):
    """Return strict CE/PE decision, selected contract, quality, levels and reasons."""
    indicators = indicators or {}
    tools = tool_inputs or {}
    now = now or datetime.now(timezone.utc)
    if now.tzinfo is None:
        now = now.replace(tzinfo=timezone.utc)
    ist_now = now.astimezone(ZoneInfo("Asia/Kolkata"))
    market_minute = ist_now.hour * 60 + ist_now.minute
    if not (9 * 60 + 16 <= market_minute <= 15 * 60 + 15):
        return _pending("Outside the configured live decision window (09:16–15:15 IST).")

    frames = tools.get("timeframes") or {}
    candles_1m = frames.get("1") or frames.get("1m") or []
    candles_3m = frames.get("3") or frames.get("3m") or []
    if not isinstance(candles_1m, list) or not isinstance(candles_3m, list):
        return _pending("Waiting for verified 1m entry and 3m trend inputs.")
    if len(candles_1m) < 35 or len(candles_3m) < 50:
        return _pending("Waiting for verified 1m entry and 3m trend inputs.")

    last_1m, last_3m = candles_1m[-1], candles_3m[-1]
    ts_1m = _stamp(last_1m.get("time") or last_1m.get("timestamp"))
    ts_3m = _stamp(last_3m.get("time") or last_3m.get("timestamp"))
    if ts_1m is None or ts_3m is None:
        return _pending("Candle timestamps unavailable; waiting for verified real-time sync.")
    age_1m = (now - ts_1m).total_seconds()
    age_3m = (now - ts_3m).total_seconds()
    if age_1m < -2 or age_3m < -2 or age_1m > 65 or age_3m > 185:
        return _pending("Live feed delayed (>5s); waiting for real-time sync.")

    chain_stamp = _stamp(tools.get("option_chain_timestamp"))
    if chain_stamp is None or (now - chain_stamp).total_seconds() > 5 or (now - chain_stamp).total_seconds() < -2:
        return _pending("Live feed delayed (>5s); waiting for real-time sync.")

    closes_1m = [_candle_value(c, "close") for c in candles_1m]
    closes_3m = [_candle_value(c, "close") for c in candles_3m]
    if any(x is None or x <= 0 for x in closes_1m[-35:]) or any(x is None or x <= 0 for x in closes_3m[-50:]):
        return _pending("Waiting for verified 1m entry and 3m trend inputs.")
    price = closes_1m[-1]
    ema20_3m, ema50_3m = _ema(closes_3m, 20), _ema(closes_3m, 50)
    price_3m = closes_3m[-1]
    rsi = _rsi(closes_1m, 14)
    macd = _macd(closes_1m)

    vwap_num = 0.0
    vwap_den = 0.0
    for candle in candles_1m:
        high, low, close = (_candle_value(candle, k) for k in ("high", "low", "close"))
        volume = _candle_value(candle, "volume")
        if high is None or low is None or close is None or volume is None or volume < 0:
            continue
        vwap_num += ((high + low + close) / 3.0) * volume
        vwap_den += volume
    vwap = vwap_num / vwap_den if vwap_den > 0 else None

    current_volume = _candle_value(last_1m, "volume")
    previous_volumes = [_candle_value(c, "volume") for c in candles_1m[-11:-1]]
    if current_volume is None or any(v is None or v < 0 for v in previous_volumes):
        return _pending("1m volume data is incomplete.")
    avg_volume = sum(previous_volumes) / 10.0
    volume_spike = avg_volume > 0 and current_volume >= avg_volume * 1.5

    if vwap is None or rsi is None or macd is None or ema20_3m is None or ema50_3m is None:
        return _pending("Waiting for verified 1m entry and 3m trend inputs.")
    bullish_cross = macd["previous_line"] <= macd["previous_signal"] and macd["line"] > macd["signal"]
    bearish_cross = macd["previous_line"] >= macd["previous_signal"] and macd["line"] < macd["signal"]
    previous_15 = candles_1m[-16:-1]
    prior_highs = [_candle_value(c, "high") for c in previous_15]
    prior_lows = [_candle_value(c, "low") for c in previous_15]
    if len(previous_15) != 15 or any(x is None for x in prior_highs + prior_lows):
        return _pending("Waiting for 15 completed 1m candles for breakout validation.")
    breakout_up = price > max(prior_highs)
    breakout_down = price < min(prior_lows)

    rows = tools.get("option_chain_rows") or []
    spot = _num(tools.get("spot_price")) or price
    if not rows or spot <= 0:
        return _pending("Waiting for verified option-chain Delta and IV inputs.")
    atm = math.floor(spot / 50.0 + 0.5) * 50.0
    vix = _num(tools.get("india_vix"))
    if vix is None:
        return _pending("India VIX unavailable; waiting for verified risk input.")

    results = {}
    for side in ("CE", "PE"):
        bullish = side == "CE"
        trend_ok = price_3m > ema20_3m and ema20_3m > ema50_3m if bullish else price_3m < ema20_3m and ema20_3m < ema50_3m
        vwap_ok = price > vwap if bullish else price < vwap
        rsi_ok = 58 <= rsi <= 78 if bullish else 22 <= rsi <= 42
        macd_ok = bullish_cross if bullish else bearish_cross
        breakout_ok = breakout_up if bullish else breakout_down
        score = (25 if trend_ok else 0) + (15 if vwap_ok else 0) + (10 if breakout_ok else 0)
        score += (10 if (rsi >= 60 if bullish else rsi <= 40) else 0)
        score += (10 if macd_ok else 0)
        score += (15 if volume_spike else 0)

        strike = atm
        candidates = [r for r in rows if isinstance(r, dict) and r.get("option_type") == side and _num(r.get("strike_price")) == strike]
        contract = candidates[0] if candidates else None
        delta = _num(contract.get("delta")) if contract else None
        if delta is not None and abs(delta) < 0.48:
            strike = atm - 50 if bullish else atm + 50
            candidates = [r for r in rows if isinstance(r, dict) and r.get("option_type") == side and _num(r.get("strike_price")) == strike]
            contract = candidates[0] if candidates else None
            delta = _num(contract.get("delta")) if contract else None
        iv = _num(contract.get("iv")) if contract else None
        ltp = _num(contract.get("ltp", contract.get("last_price"))) if contract else None
        greek_ok = delta is not None and 0.48 <= abs(delta) <= 0.62 and iv is not None and iv > 0
        if not greek_ok:
            contract = None
        if greek_ok:
            score += 15
        score = min(100, score)

        all_conditions = trend_ok and vwap_ok and rsi_ok and macd_ok and volume_spike
        if not all_conditions or not greek_ok or score < 70 or ltp is None or ltp <= 0:
            signal = "WAIT"
            entry = sl = target1 = target2 = None
        else:
            signal = "BUY CE" if bullish else "BUY PE"
            entry = ltp
            raw_sl = entry * 0.87
            sl = _tick_round(raw_sl)
            risk_per_unit = entry - sl
            target1 = _tick_round(entry + risk_per_unit * 1.35)
            target2 = _tick_round(entry + risk_per_unit * 2.45)
        sl_pct = ((entry - sl) / entry * 100.0) if entry and sl is not None else None
        if vix is not None and vix >= 17 or sl_pct is not None and sl_pct > 15:
            risk_level = "HIGH RISK"
        elif score >= 85 and vix is not None and vix < 15 and sl_pct is not None and sl_pct <= 13:
            risk_level = "LOW RISK"
        elif signal != "WAIT" and vix is not None:
            risk_level = "LOW TO MODERATE"
        else:
            risk_level = "PENDING"

        delta_text = f"{abs(delta):.2f}" if delta is not None else "unavailable"
        explanation = (
            f"3m trend {'confirmed' if trend_ok else 'not confirmed'}; "
            f"1m VWAP {'aligned' if vwap_ok else 'not aligned'}; RSI {rsi:.2f}; "
            f"MACD crossover {'confirmed' if macd_ok else 'not confirmed'}; "
            f"volume spike {'confirmed' if volume_spike else 'not confirmed'}; "
            f"Delta {delta_text} and IV {'verified' if greek_ok else 'unavailable'}."
        )
        results[side] = {
            "signal": signal, "score": score, "quality": "HIGH QUALITY" if score >= 80 else "MODERATE QUALITY" if score >= 70 else "WAIT",
            "strike": strike if contract else None, "delta": delta if contract else None, "iv": iv if contract else None,
            "entry": entry, "stop_loss": sl, "target_1": target1, "target_2": target2,
            "risk_level": risk_level, "explanation": explanation,
            "checks": {"trend_3m": trend_ok, "vwap_1m": vwap_ok, "rsi_1m": rsi_ok, "macd_crossover_1m": macd_ok,
                       "breakout_15x1m": breakout_ok, "volume_spike_1m": volume_spike, "greeks_delta_iv": greek_ok},
        }

    ce_ready = results["CE"]["signal"] == "BUY CE"
    pe_ready = results["PE"]["signal"] == "BUY PE"
    preferred = "CE" if ce_ready and not pe_ready else "PE" if pe_ready and not ce_ready else None
    return {
        "status": "ready" if preferred else "pending", "signal": results[preferred]["signal"] if preferred else "WAIT",
        "market_bias": "BULLISH" if preferred == "CE" else "BEARISH" if preferred == "PE" else "PENDING",
        "selected_side": preferred, "ce": results["CE"], "pe": results["PE"],
        "metrics": {"spot": spot, "atm_strike": atm, "ema20_3m": ema20_3m, "ema50_3m": ema50_3m,
                    "rsi14_1m": rsi, "macd_1m": macd, "vwap_1m": vwap, "volume_avg_10": avg_volume,
                    "current_volume": current_volume, "india_vix": vix},
        "mode": "READ ONLY", "order_execution": False,
    }


def _pending(reason):
    return {"status": "pending", "signal": "WAIT", "market_bias": "PENDING", "reason": reason,
            "mode": "READ ONLY", "order_execution": False,
            "ce": {"signal": "WAIT", "score": None, "risk_level": "PENDING"},
            "pe": {"signal": "WAIT", "score": None, "risk_level": "PENDING"}}
