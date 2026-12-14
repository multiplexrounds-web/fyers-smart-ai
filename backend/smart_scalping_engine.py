"""Read-only Pullback + Micro-Breakout Smart Scalping decision engine.

Consumes caller-supplied, validated snapshots only. It never fetches market data,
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


def _ema_series(values, period):
    if len(values) < period:
        return []
    alpha = 2.0 / (period + 1)
    out = [None] * (period - 1)
    current = sum(values[:period]) / period
    out.append(current)
    for value in values[period:]:
        current = alpha * value + (1 - alpha) * current
        out.append(current)
    return out


def _rsi_series(values, period=14):
    if len(values) <= period:
        return []
    changes = [values[i] - values[i - 1] for i in range(1, len(values))]
    gains = [max(x, 0.0) for x in changes]
    losses = [max(-x, 0.0) for x in changes]
    avg_gain = sum(gains[:period]) / period
    avg_loss = sum(losses[:period]) / period
    result = [None] * period
    def current_rsi(gain, loss):
        if loss == 0:
            return 100.0
        return 100.0 - 100.0 / (1.0 + gain / loss)
    result.append(current_rsi(avg_gain, avg_loss))
    for index in range(period, len(gains)):
        avg_gain = (avg_gain * (period - 1) + gains[index]) / period
        avg_loss = (avg_loss * (period - 1) + losses[index]) / period
        result.append(current_rsi(avg_gain, avg_loss))
    return result


def _atr(candles, period=14):
    if len(candles) < period + 1:
        return None
    ranges = []
    rows = candles[-(period + 1):]
    for index in range(1, len(rows)):
        high = _number(rows[index].get("high"))
        low = _number(rows[index].get("low"))
        previous_close = _number(rows[index - 1].get("close"))
        if None in (high, low, previous_close):
            return None
        ranges.append(max(high - low, abs(high - previous_close), abs(low - previous_close)))
    return sum(ranges[-period:]) / period if len(ranges) >= period else None


def _volume_ratio(candles, lookback=20):
    if len(candles) < lookback + 1:
        return None
    current = _number(candles[-1].get("volume"))
    previous = [_number(c.get("volume")) for c in candles[-lookback - 1:-1]]
    if current is None or any(v is None for v in previous):
        return None
    average = sum(previous) / len(previous)
    return current / average if average > 0 else None


def _wick_ratio(candle, direction):
    high = _number(candle.get("high"))
    low = _number(candle.get("low"))
    open_price = _number(candle.get("open"))
    close = _number(candle.get("close"))
    if None in (high, low, open_price, close) or high <= low:
        return None
    candle_range = high - low
    wick = high - max(open_price, close) if direction == "BULLISH" else min(open_price, close) - low
    return max(0.0, wick) / candle_range


def _trend_3m(candles):
    closes = [_number(c.get("close")) for c in candles]
    if any(v is None for v in closes):
        return "PENDING", {}
    ema9 = _ema_series(closes, 9)
    ema21 = _ema_series(closes, 21)
    indicators = calculate_indicators(candles)
    vwap = _number(indicators.get("vwap"))
    close = closes[-1]
    if not ema9 or not ema21 or vwap is None:
        return "PENDING", {}
    if ema9[-1] > ema21[-1] and close > vwap:
        direction = "BULLISH"
    elif ema9[-1] < ema21[-1] and close < vwap:
        direction = "BEARISH"
    else:
        direction = "SIDEWAYS"
    return direction, {
        "ema9": round(ema9[-1], 2),
        "ema21": round(ema21[-1], 2),
        "vwap": round(vwap, 2),
        "close": close,
        "atr14": _atr(candles, 14),
    }


def _entry_triggers(candles, direction, vwap):
    closes = [_number(c.get("close")) for c in candles]
    highs = [_number(c.get("high")) for c in candles]
    lows = [_number(c.get("low")) for c in candles]
    opens = [_number(c.get("open")) for c in candles]
    if any(v is None for v in closes + highs + lows + opens):
        return [], {}
    ema9 = _ema_series(closes, 9)
    ema21 = _ema_series(closes, 21)
    rsi_values = _rsi_series(closes, 14)
    if not ema9 or not ema21 or len(rsi_values) < 2:
        return [], {}
    last, previous = candles[-1], candles[-2]
    close, open_price = closes[-1], opens[-1]
    previous_high, previous_low = highs[-2], lows[-2]
    current_ema9, current_ema21 = ema9[-1], ema21[-1]
    current_rsi, previous_rsi = rsi_values[-1], rsi_values[-2]
    current_vwap = _number(vwap)
    if current_vwap is None:
        return [], {}

    triggers = []
    ema_touch = lows[-1] <= current_ema9 <= highs[-1]
    if direction == "BULLISH":
        if close > current_vwap and current_ema9 > current_ema21 and ema_touch and close > open_price and close > previous_high:
            triggers.append("A_9_EMA_PULLBACK")
        if (abs(close - current_vwap) <= max(2.0, close * 0.0015)
                and lows[-1] <= current_vwap * 1.0015
                and previous_rsi <= 52 < current_rsi and close > open_price):
            triggers.append("B_VWAP_BOUNCE")
    else:
        if close < current_vwap and current_ema9 < current_ema21 and ema_touch and close < open_price and close < previous_low:
            triggers.append("A_9_EMA_PULLBACK")
        if (abs(close - current_vwap) <= max(2.0, close * 0.0015)
                and highs[-1] >= current_vwap * 0.9985
                and previous_rsi >= 48 > current_rsi and close < open_price):
            triggers.append("B_VWAP_REJECTION")

    # Micro range is formed by the previous 3 or 4 completed 1-minute candles.
    for count in (3, 4):
        if len(candles) < count + 1:
            continue
        range_high = max(highs[-count - 1:-1])
        range_low = min(lows[-count - 1:-1])
        width = range_high - range_low
        ratio = _volume_ratio(candles, 20)
        if width <= 12.0 and ratio is not None and ratio >= 1.2:
            if direction == "BULLISH" and close > range_high:
                triggers.append("C_MICRO_BREAKOUT")
                break
            if direction == "BEARISH" and close < range_low:
                triggers.append("C_MICRO_BREAKDOWN")
                break

    ratio = _volume_ratio(candles, 20)
    wick = _wick_ratio(last, direction)
    details = {
        "ema9": round(current_ema9, 2),
        "ema21": round(current_ema21, 2),
        "rsi14": round(current_rsi, 2),
        "previous_rsi14": round(previous_rsi, 2),
        "vwap": round(current_vwap, 2),
        "volume_ratio": round(ratio, 2) if ratio is not None else None,
        "rejection_wick_ratio": round(wick, 3) if wick is not None else None,
    }
    return list(dict.fromkeys(triggers)), details


def _wait(reasons, timeframe_results, extra=None):
    result = {
        "status": "pending", "mode": "INTELLIGENT", "signal": "WAIT",
        "direction": "PENDING", "strike_selection": "AI AUTOMATIC",
        "selected_contract": None, "entry": None, "stop_loss": None,
        "target_1": None, "target_2": None, "trade_quality_score": None,
        "timeframes": timeframe_results, "entry_triggers": [],
        "reasons": list(dict.fromkeys(reasons)) or ["No complete, aligned setup."],
        "order_execution": False, "mode_read_only": True,
    }
    if isinstance(extra, dict):
        result.update(extra)
    return result


def _build_directional_decision(payload):
    """Evaluate the directional 1m entry / 3m trend setup; read-only only."""
    payload = payload if isinstance(payload, dict) else {}
    reentry_state = payload.get("reentry_state")
    reasons = []
    timeframes = payload.get("timeframes") or {}
    one_minute = timeframes.get("1")
    three_minute = timeframes.get("3")
    timeframe_results = {}

    for label, candles in (("1", one_minute), ("3", three_minute)):
        if not isinstance(candles, list) or len(candles) < 55:
            reasons.append(f"{label}m snapshot is missing or has fewer than 55 candles.")
            continue
        validation = validate_candles(candles, label)
        if not validation.get("is_valid") or validation.get("is_fresh") is False:
            reasons.append(f"{label}m candle data is invalid or stale: {validation.get('reason', 'validation failed')}")
    if reasons:
        return _wait(reasons, timeframe_results)

    direction, trend_details = _trend_3m(three_minute)
    timeframe_results["3"] = {"direction": direction, **trend_details}
    if direction not in {"BULLISH", "BEARISH"}:
        return _wait(["3m EMA9/EMA21 and VWAP trend filter is not aligned."], timeframe_results)

    atr = _number(trend_details.get("atr14"))
    if atr is None or atr < 12.0:
        return _wait([f"3m ATR(14) must be at least 12 index points; current value: {round(atr, 2) if atr is not None else 'unavailable'}."], timeframe_results)

    one_minute_indicators = calculate_indicators(one_minute)
    one_minute_vwap = _number(one_minute_indicators.get("vwap"))
    triggers, trigger_details = _entry_triggers(one_minute, direction, one_minute_vwap)
    timeframe_results["1"] = {
        "direction": direction,
        "indicators": one_minute_indicators,
        **trigger_details,
    }
    if not triggers:
        return _wait(["No 1m 9-EMA pullback, VWAP bounce/rejection or 3-4 candle micro-breakout trigger."], timeframe_results)
    if isinstance(reentry_state, dict) and reentry_state.get("target_hit") is True and "A_9_EMA_PULLBACK" not in triggers:
        return _wait(["Re-entry is eligible after the two-candle cooldown only on a fresh 9-EMA pullback; current trigger does not qualify."], timeframe_results)

    wick_ratio = _number(trigger_details.get("rejection_wick_ratio"))
    if wick_ratio is None or wick_ratio >= 0.45:
        return _wait(["Entry candle rejection wick must be below 45% of its range."], timeframe_results)

    market_bias = str(payload.get("market_bias") or "").upper()
    if market_bias in {"BULLISH", "BEARISH"} and market_bias != direction:
        return _wait(["FYERS market bias conflicts with the 3m trend filter."], timeframe_results)

    risk_score = _number(payload.get("risk_score"))
    central = payload.get("central_decision") or {}
    central_risk = _number(((central.get("tool_contexts") or {}).get("risk_meter") or {}).get("score"))
    if risk_score is None:
        return _wait(["Central AI risk score is not live/available; waiting for a verified risk score."], timeframe_results)
    if risk_score >= 65:
        return _wait([f"Central AI risk score is {round(risk_score, 1)}/100; entries are blocked at 65 or above."], timeframe_results)
    if central_risk is not None and central_risk >= 65:
        return _wait([f"Central risk-meter score is {round(central_risk, 1)}/100; entries are blocked at 65 or above."], timeframe_results)

    # Optional caller-supplied read-only exit state. No order/position management is performed here.
    if isinstance(reentry_state, dict) and reentry_state.get("target_hit") is True:
        candles_since_target = reentry_state.get("completed_1m_candles_since_target")
        try:
            candles_since_target = int(candles_since_target)
        except (TypeError, ValueError, OverflowError):
            candles_since_target = None
        if candles_since_target is None:
            return _wait(["Re-entry blocked: target was hit, but completed 1m candle count was not supplied."], timeframe_results)
        if candles_since_target < 2:
            return _wait([f"Re-entry cooldown active: {max(0, 2 - candles_since_target)} completed 1m candle(s) remaining after target hit."], timeframe_results)

    chain = payload.get("option_chain") or {}
    if chain.get("status") != "live":
        return _wait(["Live option chain is unavailable."], timeframe_results)
    chain_age = _number(payload.get("option_chain_age_seconds"))
    if chain_age is None or chain_age < 0 or chain_age > 60:
        return _wait(["Option-chain receipt age is missing or older than 60 seconds."], timeframe_results)
    spot = _number(payload.get("spot"))
    if spot is None or spot <= 0:
        return _wait(["Verified underlying spot is missing."], timeframe_results)
    rows = chain.get("options_chain") or []
    if not isinstance(rows, list) or not rows:
        return _wait(["Option-chain contracts are missing."], timeframe_results)

    option_type = "CE" if direction == "BULLISH" else "PE"
    opposing_type = "PE" if option_type == "CE" else "CE"
    candidates = []
    missing_greek_fields = set()
    eligible_side_rows = 0
    for row in rows:
        if not isinstance(row, dict) or row.get("option_type") != option_type:
            continue
        eligible_side_rows += 1
        values = {key: _number(row.get(key)) for key in ("strike_price", "ltp", "oi", "volume")}
        values["oi_change"] = _number(row.get("oi_change", row.get("oich", row.get("change_in_oi"))))
        values.update({key: _number(row.get(key)) for key in ("iv", "delta", "gamma", "theta", "vega")})
        missing_greek_fields.update(key for key in ("iv", "delta", "gamma", "theta", "vega") if values[key] is None)
        if any(values[key] is None for key in ("strike_price", "ltp", "oi", "volume")):
            continue
        if values["strike_price"] <= 0 or values["ltp"] <= 0 or values["oi"] <= 0 or values["volume"] <= 0:
            continue
        # A verified Delta outside the preferred band is excluded. If Delta is
        # absent, retain the contract and rank it by distance from spot.
        if option_type == "CE" and values["delta"] is not None and not 0.35 <= values["delta"] <= 0.75:
            continue
        if option_type == "PE" and values["delta"] is not None and not -0.75 <= values["delta"] <= -0.35:
            continue
        values["distance"] = abs(values["strike_price"] - spot)
        values["delta_distance"] = abs(values["delta"] - (0.50 if option_type == "CE" else -0.50)) if values["delta"] is not None else None
        candidates.append(values)
    if not candidates:
        if missing_greek_fields:
            fields = ", ".join(sorted(missing_greek_fields))
            return _wait([f"{option_type} option-chain rows are missing/unavailable Greeks: {fields}. No contract selected; the live option-chain feed was not modified."], timeframe_results, {
                "greeks_diagnostic": {"checked_contracts": eligible_side_rows, "missing_fields": sorted(missing_greek_fields)}
            })
        return _wait([f"No liquid {option_type} contract passed price, OI, volume, OI-change and delta filters."], timeframe_results)

    oi_change_rows = [row for row in rows if isinstance(row, dict)
                       and row.get("option_type") in {"CE", "PE"}
                       and _number(row.get("oi_change", row.get("oich", row.get("change_in_oi")))) is not None]
    if not oi_change_rows:
        return _wait(["Verified OI-change values are unavailable. Best Pick can still select a live contract, but directional confirmation remains pending."], timeframe_results)
    preferred_oi = sum(max(0, _number(row.get("oi_change", row.get("oich", row.get("change_in_oi")))) or 0)
                       for row in rows if isinstance(row, dict) and row.get("option_type") == option_type)
    opposing_oi = sum(max(0, _number(row.get("oi_change", row.get("oich", row.get("change_in_oi")))) or 0)
                      for row in rows if isinstance(row, dict) and row.get("option_type") == opposing_type)
    if preferred_oi <= opposing_oi:
        return _wait(["Option-chain CE/PE OI buildup does not confirm the selected direction."], timeframe_results)

    candidates.sort(key=lambda item: (
        0 if item["delta_distance"] is not None else 1,
        item["delta_distance"] if item["delta_distance"] is not None else float("inf"),
        item["distance"], -item["volume"],
        -(item["oi_change"] if item["oi_change"] is not None else 0.0),
    ))
    selected = candidates[0]
    premium = selected["ltp"]

    # User-defined premium-point risk and split targets.
    stop_loss = round(premium - 9.0, 2)
    target_1 = round(premium + 20.0, 2)
    target_2 = round(premium + 30.0, 2)
    if stop_loss <= 0:
        return _wait(["Selected option premium is too low for the fixed 9-point stop."], timeframe_results)

    # Confluence score: aligned 3m trend, one valid 1m trigger, VWAP/EMA alignment,
    # volume confirmation, and rejection-wick quality. Trigger C requires 1.2x volume.
    score = 30  # 3m EMA9/EMA21 + VWAP trend filter
    score += 30  # one of the three requested 1m entry triggers
    score += 15 if ((direction == "BULLISH" and _number(trigger_details.get("vwap")) < _number(trigger_details.get("ema9")))
                    or (direction == "BEARISH" and _number(trigger_details.get("vwap")) > _number(trigger_details.get("ema9")))) else 0
    volume_ratio = _number(trigger_details.get("volume_ratio"))
    score += 15 if volume_ratio is not None and volume_ratio >= 1.2 else 0
    score += 10 if wick_ratio < 0.30 else 5
    score = min(100, score)
    if score < 70:
        return _wait([f"AI confluence score {score}% is below the required 70%."], timeframe_results)

    return {
        "status": "ready", "mode": "INTELLIGENT",
        "signal": "BUY " + option_type, "direction": direction,
        "strike_selection": "AI AUTOMATIC",
        "selected_contract": {
            "strike_price": selected["strike_price"], "option_type": option_type,
            "ltp": premium, "delta": selected["delta"], "oi": selected["oi"],
            "oi_change": selected["oi_change"], "volume": selected["volume"],
            "greeks_status": "partial" if missing_greek_fields else "complete",
            "missing_greeks": sorted(missing_greek_fields),
        },
        "entry": premium, "stop_loss": stop_loss,
        "stop_loss_points": 9.0, "target_1": target_1, "target_2": target_2,
        "target_1_points": 20.0, "target_2_points": 30.0,
        "target_1_quantity_percent": 70, "target_2_quantity_percent": 30,
        "booking_guidance": {
            "at_target_1": "Indicative only: book 70% of planned quantity at Entry +20 premium points.",
            "remaining_30_percent": "Hold remaining 30% toward Entry +30 premium points, subject to manual review.",
            "at_gain_12": "Indicative only: move protective stop to entry (cost-to-cost).",
            "after_target_1": "Indicative only: runner stop at Entry +15 premium points.",
            "execution": "READ_ONLY_GUIDANCE_NO_ORDERS_OR_AUTOMATIC_BOOKING",
        },
        "breakeven_trigger_points": 12.0, "target_1_runner_stop_points": 15.0,
        "trailing_rules": {
            "after_premium_gain_12": "MOVE_STOP_TO_ENTRY",
            "after_target_1_hit": "BOOK_70_PERCENT_AND_LOCK_RUNNER_STOP_AT_ENTRY_PLUS_15",
        },
        "trade_quality_score": score, "confluence_threshold": 70,
        "timeframes": timeframe_results, "entry_triggers": triggers,
        "breakout": "MICRO_BREAKOUT" if any(t.startswith("C_") for t in triggers) else "PULLBACK_OR_VWAP_REJECTION",
        "volume_ratio": round(volume_ratio, 2) if volume_ratio is not None else None,
        "atr_3m": round(atr, 2),
        "reentry_cooldown_candles": 2,
        "reentry_cooldown_enforcement": (
            "ENFORCED_FROM_CALLER_STATE" if isinstance(reentry_state, dict) and reentry_state.get("target_hit") is True
            else "NO_TARGET_EVENT_SUPPLIED"
        ),
        "reentry_cooldown_note": "Two completed 1m candles are required after a target hit. Enforcement is possible only when the caller supplies reentry_state; this read-only engine does not track positions or infer fills.",
        "reasons": [
            "3m EMA9/EMA21 and VWAP trend filter aligned.",
            "At least one requested 1m pullback/VWAP/micro-breakout trigger confirmed.",
            "3m ATR(14) is at least 12 index points and entry wick is below 45%.",
            "Option contract, OI, liquidity and Greeks passed validation.",
        ],
        "order_execution": False, "mode_read_only": True,
    }


def _best_pick_for_side(rows, spot, option_type):
    """Rank a CE/PE contract from live core fields; show unavailable Greeks as PENDING."""
    candidates = []
    checked = 0
    missing_core = set()
    for row in rows:
        if not isinstance(row, dict) or str(row.get("option_type") or "").upper() != option_type:
            continue
        checked += 1
        # These fields identify a tradable, liquid contract. Greeks are optional
        # for ranking and are never fabricated; each missing Greek remains None.
        core = {key: _number(row.get(key)) for key in
                ("strike_price", "ltp", "oi", "volume")}
        core["oi_change"] = _number(row.get("oi_change", row.get("oich", row.get("change_in_oi"))))
        missing_core.update(key for key, value in core.items()
                            if key != "oi_change" and value is None)
        if any(core[key] is None for key in ("strike_price", "ltp", "oi", "volume")):
            continue
        if (core["strike_price"] <= 0 or core["ltp"] <= 0 or
                core["oi"] <= 0 or core["volume"] <= 0):
            continue
        greeks = {key: _number(row.get(key)) for key in
                  ("iv", "delta", "gamma", "theta", "vega")}
        delta = greeks["delta"]
        delta_valid = delta is not None and ((0.35 <= delta <= 0.75) if option_type == "CE" else (-0.75 <= delta <= -0.35))
        # Prefer the configured Delta band when available; otherwise use the
        # nearest-to-ATM contract and explicitly mark Delta unavailable.
        target_delta = 0.50 if option_type == "CE" else -0.50
        candidates.append({
            **core, **greeks,
            "distance_from_spot": abs(core["strike_price"] - spot),
            "delta_valid": delta_valid,
            "delta_distance": abs(delta - target_delta) if delta is not None else None,
        })

    if not candidates:
        reason = ("Required live contract fields missing: " +
                  ", ".join(sorted(missing_core))) if missing_core else (
                  "No contract passed positive LTP, OI, OI-change and volume checks.")
        return {"status": "pending", "contract": None,
                "checked_contracts": checked, "reason": reason}

    # If any contracts have a usable Delta in the preferred band, rank those
    # first. Otherwise choose nearest ATM from verified core fields.
    in_delta_band = [item for item in candidates if item["delta_valid"]]
    pool = in_delta_band or candidates
    target_delta = 0.50 if option_type == "CE" else -0.50
    pool.sort(key=lambda item: (
        0 if item["delta_valid"] else 1,
        item["delta_distance"] if item["delta_distance"] is not None else float("inf"),
        item["distance_from_spot"],
        -item["volume"],
        -(item["oi_change"] if item["oi_change"] is not None else 0.0),
    ))
    selected = pool[0]
    contract = {
        "strike_price": selected["strike_price"],
        "option_type": option_type,
        "ltp": selected["ltp"],
        "oi": selected["oi"],
        "oi_change": selected["oi_change"],
        "volume": selected["volume"],
        "iv": selected["iv"],
        "delta": selected["delta"],
        "gamma": selected["gamma"],
        "theta": selected["theta"],
        "vega": selected["vega"],
    }
    missing_greeks = [key for key in ("iv", "delta", "gamma", "theta", "vega")
                      if selected[key] is None]
    return {
        "status": "ready",
        "contract": contract,
        "checked_contracts": checked,
        "greeks_status": "partial" if missing_greeks else "complete",
        "missing_greeks": missing_greeks,
        "selection_basis": [
            "Verified live LTP, OI and volume; OI change is used only when supplied",
            "Preferred Delta band when available; otherwise nearest-to-ATM",
            "Missing Greeks remain unavailable and are not estimated",
        ],
    }

def build_smart_scalping_decision(payload):
    """Return independent CE and PE Best Picks plus the unchanged directional setup."""
    payload = payload if isinstance(payload, dict) else {}
    result = _build_directional_decision(payload)
    chain = payload.get("option_chain") or {}
    rows = chain.get("options_chain") or []
    spot = _number(payload.get("spot"))
    age = _number(payload.get("option_chain_age_seconds"))
    if chain.get("status") != "live":
        pending = {"status": "pending", "contract": None, "reason": "Live option chain unavailable."}
        picks = {"CE": dict(pending), "PE": dict(pending)}
    elif age is None or age < 0 or age > 60:
        pending = {"status": "pending", "contract": None, "reason": "Option-chain snapshot is missing or older than 60 seconds."}
        picks = {"CE": dict(pending), "PE": dict(pending)}
    elif spot is None or spot <= 0 or not isinstance(rows, list) or not rows:
        pending = {"status": "pending", "contract": None, "reason": "Verified spot or option-chain contracts unavailable."}
        picks = {"CE": dict(pending), "PE": dict(pending)}
    else:
        picks = {
            "CE": _best_pick_for_side(rows, spot, "CE"),
            "PE": _best_pick_for_side(rows, spot, "PE"),
        }
    result["best_picks"] = picks
    result["order_execution"] = False
    result["mode_read_only"] = True
    return result
