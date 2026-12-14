"""Independent, read-only multi-timeframe scalping decision engine.

This module consumes caller-supplied snapshots only. It never fetches market data,
connects to FYERS, opens a socket, or places orders.
"""
from backend.data_validation import validate_candles
from backend.indicators import calculate_indicators


def _number(value):
    try:
        result = float(value)
        return result if result == result and abs(result) != float("inf") else None
    except (TypeError, ValueError, OverflowError):
        return None


def _trend(candles):
    indicators = calculate_indicators(candles)
    if not indicators:
        return "PENDING", indicators, []
    votes = []
    ema20, ema50 = _number(indicators.get("ema20")), _number(indicators.get("ema50"))
    rsi = _number(indicators.get("rsi14"))
    macd, signal = _number(indicators.get("macd")), _number(indicators.get("macd_signal"))
    vwap = _number(indicators.get("vwap"))
    supertrend_direction = str(indicators.get("supertrend_direction") or "").upper()
    close = _number(candles[-1].get("close"))
    if ema20 is not None and ema50 is not None and ema20 != ema50:
        votes.append(1 if ema20 > ema50 else -1)
    if rsi is not None and (rsi >= 55 or rsi <= 45):
        votes.append(1 if rsi >= 55 else -1)
    if macd is not None and signal is not None and macd != signal:
        votes.append(1 if macd > signal else -1)
    if vwap is not None and close is not None and close != vwap:
        votes.append(1 if close > vwap else -1)
    if supertrend_direction in {"BULLISH", "BEARISH"}:
        votes.append(1 if supertrend_direction == "BULLISH" else -1)
    if len(votes) < 2:
        return "PENDING", indicators, votes
    if votes.count(1) == votes.count(-1):
        return "SIDEWAYS", indicators, votes
    return ("BULLISH" if votes.count(1) > votes.count(-1) else "BEARISH"), indicators, votes


def _breakout(candles):
    if len(candles) < 21:
        return "PENDING", None
    last = candles[-1]
    prior = candles[-21:-1]
    highs = [_number(x.get("high")) for x in prior]
    lows = [_number(x.get("low")) for x in prior]
    volumes = [_number(x.get("volume")) for x in prior]
    close, volume = _number(last.get("close")), _number(last.get("volume"))
    if close is None or volume is None or any(x is None for x in highs + lows + volumes):
        return "PENDING", None
    average_volume = sum(volumes) / len(volumes)
    ratio = volume / average_volume if average_volume > 0 else None
    if ratio is None:
        return "PENDING", None
    if close > max(highs):
        return ("BREAKOUT" if ratio >= 1.2 else "UNCONFIRMED_UP"), ratio
    if close < min(lows):
        return ("BREAKDOWN" if ratio >= 1.2 else "UNCONFIRMED_DOWN"), ratio
    return "NO_BREAKOUT", ratio


def _fake_breakout(candles):
    if len(candles) < 3:
        return False
    recent = candles[-3:]
    prior = candles[-23:-3]
    if len(prior) < 10:
        return False
    ceiling = max(_number(x.get("high")) or 0 for x in prior)
    floor = min(_number(x.get("low")) or float("inf") for x in prior)
    first, last = recent[0], recent[-1]
    first_close = _number(first.get("close"))
    last_close = _number(last.get("close"))
    first_high = _number(first.get("high"))
    first_low = _number(first.get("low"))
    if None in (first_close, last_close, first_high, first_low):
        return False
    failed_up = first_high > ceiling and first_close <= ceiling and last_close < ceiling
    failed_down = first_low < floor and first_close >= floor and last_close > floor
    return failed_up or failed_down


def _atr(candles, period=14):
    rows = candles[-(period + 1):]
    if len(rows) < 2:
        return None
    ranges = []
    for index, candle in enumerate(rows):
        high, low = _number(candle.get("high")), _number(candle.get("low"))
        previous = _number(rows[index - 1].get("close")) if index else _number(candle.get("close"))
        if None in (high, low, previous):
            return None
        ranges.append(max(high - low, abs(high - previous), abs(low - previous)))
    return sum(ranges[-period:]) / len(ranges[-period:])


def build_smart_scalping_decision(payload):
    """Return CE/PE/WAIT using only explicitly supplied, validated snapshots."""
    payload = payload if isinstance(payload, dict) else {}
    reasons = []
    timeframes = payload.get("timeframes") or {}
    timeframe_results = {}
    timeframe_directions = []

    for timeframe in ("1", "3", "5"):
        candles = timeframes.get(timeframe)
        if not isinstance(candles, list) or len(candles) < 55:
            reasons.append(f"{timeframe}m timeframe snapshot is missing or has fewer than 55 candles.")
            continue
        validation = validate_candles(candles, timeframe)
        if not validation.get("is_valid") or validation.get("is_fresh") is False:
            reasons.append(f"{timeframe}m candle data is invalid or stale: {validation.get('reason', 'validation failed')}")
            continue
        direction, indicators, votes = _trend(candles)
        if direction not in {"BULLISH", "BEARISH"}:
            reasons.append(f"{timeframe}m trend is unclear.")
        else:
            timeframe_directions.append(direction)
        breakout, volume_ratio = _breakout(candles)
        timeframe_results[timeframe] = {
            "direction": direction,
            "breakout": breakout,
            "volume_ratio": round(volume_ratio, 2) if volume_ratio is not None else None,
            "indicator_votes": len(votes),
            "indicators": indicators,
        }

    if len(timeframe_results) != 3:
        return _wait(reasons, timeframe_results)
    if len(timeframe_directions) != 3 or len(set(timeframe_directions)) != 1:
        reasons.append("1m, 3m and 5m trend directions are not fully aligned.")
        return _wait(reasons, timeframe_results)

    direction = timeframe_directions[0]
    expected_signal = "BUY CE" if direction == "BULLISH" else "BUY PE"

    # Require the already-computed Central Decision Engine result. This module
    # consumes its context only; it never calls or duplicates the central engine.
    central = payload.get("central_decision")
    if not isinstance(central, dict) or central.get("status") != "ready":
        reasons.append("Central Decision Engine context is missing or not ready.")
        return _wait(reasons, timeframe_results)

    central_contexts = central.get("tool_contexts") or {}
    central_trend = central_contexts.get("trend_detection") or {}
    central_breakout = central_contexts.get("breakout_detection") or {}
    central_option = central_contexts.get("option_chain") or {}
    central_risk = central_contexts.get("risk_meter") or {}

    market_bias = payload.get("market_bias")
    if market_bias not in {"BULLISH", "BEARISH"} or market_bias != direction:
        reasons.append("FYERS AI market bias is missing, sideways or conflicts with multi-timeframe trend.")
    if central.get("market_bias") != direction:
        reasons.append("Central Decision Engine market bias conflicts with the scalping trend.")
    if central_trend.get("status") != "ready" or central_trend.get("signal") != direction:
        reasons.append("Central shared-indicator trend confirmation is missing or conflicts.")
    if central_breakout.get("status") != ("BREAKOUT" if direction == "BULLISH" else "BREAKDOWN"):
        reasons.append("Central breakout context does not confirm the multi-timeframe direction.")
    # The Central Engine intentionally reports aggregate OI as a directional tilt,
    # not an independent contract-level confirmation. Accept that explicit status
    # only when the option-chain context is ready and its direction matches.
    oi_confirmation = central_option.get("oi_confirmation")
    accepted_oi_states = {"CONFIRMED", "AGGREGATE OI TILT ONLY"}
    if (
        central_option.get("status") != "ready"
        or oi_confirmation not in accepted_oi_states
        or central_option.get("oi_direction") != direction
    ):
        reasons.append("Central option-chain aggregate OI tilt is missing or conflicts.")
    central_trade_signal = central.get("smart_trade_signal", "WAIT")
    if central_trade_signal not in {"WAIT", expected_signal}:
        reasons.append("Central Smart Trade Decision conflicts with the scalping CE/PE direction.")

    risk = _number(central_risk.get("score"))
    supplied_risk = _number(payload.get("risk_score"))
    if risk is None or risk >= 65 or risk < 0 or supplied_risk is None or supplied_risk >= 65:
        reasons.append("Central market risk is missing or too high.")
    chain = payload.get("option_chain") or {}
    if chain.get("status") != "live":
        reasons.append("Live option chain is unavailable.")
    chain_age = _number(payload.get("option_chain_age_seconds"))
    if chain_age is None or chain_age < 0 or chain_age > 60:
        reasons.append("Option-chain receipt age is not verified or is older than 60 seconds.")
    spot = _number(payload.get("spot"))
    if spot is None or spot <= 0:
        reasons.append("Verified underlying spot is missing.")
    rows = chain.get("options_chain") or []
    if not isinstance(rows, list) or not rows:
        reasons.append("Option-chain contracts are missing.")

    if reasons:
        return _wait(reasons, timeframe_results)

    final_candles = timeframes["5"]
    breakout, volume_ratio = _breakout(final_candles)
    if breakout not in {"BREAKOUT", "BREAKDOWN"}:
        reasons.append("Breakout has no confirmed 1.2x volume expansion.")
    if (direction == "BULLISH" and breakout != "BREAKOUT") or (direction == "BEARISH" and breakout != "BREAKDOWN"):
        reasons.append("5m breakout direction does not confirm the aligned trend.")
    if _fake_breakout(final_candles):
        reasons.append("Possible fake breakout or failed reversal detected.")

    option_type = "CE" if direction == "BULLISH" else "PE"
    candidates = []
    for row in rows:
        if not isinstance(row, dict) or row.get("option_type") != option_type:
            continue
        values = {key: _number(row.get(key)) for key in ("strike_price", "ltp", "oi", "oi_change", "volume", "iv", "delta", "gamma", "theta", "vega")}
        if any(value is None for value in values.values()):
            continue
        if values["strike_price"] <= 0 or values["ltp"] <= 0 or values["oi"] <= 0 or values["volume"] <= 0:
            continue
        if values["oi_change"] <= 0:
            continue
        if option_type == "CE" and not 0.35 <= values["delta"] <= 0.75:
            continue
        if option_type == "PE" and not -0.75 <= values["delta"] <= -0.35:
            continue
        values["row"] = row
        values["distance"] = abs(values["strike_price"] - spot)
        candidates.append(values)
    if not candidates:
        reasons.append(f"No {option_type} contract has complete Greeks, positive liquidity and confirming OI.")
        return _wait(reasons, timeframe_results)

    preferred_oi = sum(max(0, _number(row.get("oi_change")) or 0) for row in rows
                       if isinstance(row, dict) and row.get("option_type") == option_type)
    opposing_type = "PE" if option_type == "CE" else "CE"
    opposing_oi = sum(max(0, _number(row.get("oi_change")) or 0) for row in rows
                      if isinstance(row, dict) and row.get("option_type") == opposing_type)
    if opposing_oi >= preferred_oi:
        reasons.append("CE/PE open-interest buildup is conflicting or does not confirm the selected direction.")
        return _wait(reasons, timeframe_results)

    recent_ranges = []
    for candle in final_candles[-21:]:
        high, low = _number(candle.get("high")), _number(candle.get("low"))
        if high is None or low is None:
            recent_ranges = []
            break
        recent_ranges.append(high - low)
    if len(recent_ranges) < 21:
        reasons.append("Insufficient verified candle ranges for volatility-spike validation.")
        return _wait(reasons, timeframe_results)
    baseline = sum(recent_ranges[:-1]) / len(recent_ranges[:-1])
    if baseline <= 0 or recent_ranges[-1] > baseline * 2.5:
        reasons.append("Sudden volatility spike detected; entry timing is unsafe.")
        return _wait(reasons, timeframe_results)

    candidates.sort(key=lambda x: (x["distance"], -x["volume"], -x["oi_change"]))
    selected = candidates[0]
    premium = selected["ltp"]
    stop = round(premium * 0.80, 2)
    target1 = round(premium * 1.20, 2)
    target2 = round(premium * 1.40, 2)
    risk_amount = premium - stop
    reward = target1 - premium
    if risk_amount <= 0 or reward / risk_amount < 1:
        reasons.append("Option premium risk/reward is inadequate.")
        return _wait(reasons, timeframe_results)

    score = 60 + (10 if volume_ratio >= 1.5 else 5) + 5 * sum(
        1 for result in timeframe_results.values() if result["indicator_votes"] >= 3
    )
    score = min(95, score)
    if score < 75:
        reasons.append("Trade quality score is below the 75/100 minimum.")
        return _wait(reasons, timeframe_results)

    return {
        "status": "ready", "mode": "INTELLIGENT", "signal": "BUY " + option_type,
        "direction": direction, "strike_selection": "AI AUTOMATIC",
        "selected_contract": {
            "strike_price": selected["strike_price"], "option_type": option_type,
            "ltp": premium, "delta": selected["delta"], "oi": selected["oi"],
            "oi_change": selected["oi_change"], "volume": selected["volume"],
        },
        "entry": premium, "stop_loss": stop, "target_1": target1, "target_2": target2,
        "trade_quality_score": score, "timeframes": timeframe_results,
        "breakout": breakout, "volume_ratio": round(volume_ratio, 2),
        "central_engine_confirmation": {
            "market_bias": central.get("market_bias"),
            "trend": central_trend.get("signal"),
            "breakout": central_breakout.get("status"),
            "option_oi": central_option.get("oi_confirmation"),
            "smart_trade_signal": central_trade_signal,
            "risk_score": risk,
        },
        "reasons": ["1m, 3m and 5m trends aligned.", "Central Decision Engine trend, breakout, OI and Smart Trade Decision agree.", "Volume-confirmed 5m breakout with complete option Greeks and liquidity."],
        "order_execution": False, "mode_read_only": True,
    }


def _wait(reasons, timeframe_results):
    unique = list(dict.fromkeys(reasons)) or ["No complete, aligned setup."]
    return {
        "status": "pending", "mode": "INTELLIGENT", "signal": "WAIT",
        "direction": "PENDING", "strike_selection": "AI AUTOMATIC",
        "selected_contract": None, "entry": None, "stop_loss": None,
        "target_1": None, "target_2": None, "trade_quality_score": None,
        "timeframes": timeframe_results, "reasons": unique,
        "order_execution": False, "mode_read_only": True,
    }
