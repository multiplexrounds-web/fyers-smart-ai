"""Central, read-only decision context shared by all AI consumers."""


def _number(value):
    try:
        result = float(value)
        return result if result == result and abs(result) != float("inf") else None
    except (TypeError, ValueError, OverflowError):
        return None


def _option_signal(row):
    oi = _number(row.get("oi_change"))
    change = _number(row.get("change", row.get("ltp_change", row.get("price_change"))))
    if oi is None or oi == 0:
        return "PENDING"
    if change is None:
        return "AGGREGATE OI BUILD-UP" if oi > 0 else "AGGREGATE OI REDUCTION"
    if oi > 0 and change > 0:
        return "LONG BUILD-UP"
    if oi > 0 and change < 0:
        return "SHORT BUILD-UP"
    if oi < 0 and change > 0:
        return "SHORT COVERING"
    if oi < 0 and change < 0:
        return "LONG UNWINDING"
    return "NEUTRAL"


def build_decision_context(indicators, market_bias, risk_score, option_pcr=None, tool_inputs=None):
    """Build every AI tool context from already-fetched, validated feature inputs."""
    indicators = indicators or {}
    tools = tool_inputs or {}
    bias = market_bias if market_bias in {"BULLISH", "BEARISH", "SIDEWAYS"} else "SIDEWAYS"
    risk = _number(risk_score)
    pcr = _number(option_pcr)
    valid_pcr = pcr is not None and pcr >= 0
    ready = risk is not None and 0 <= risk <= 100

    confirmation = tools.get("option_chain_confirmation") or {}
    call_oi = _number(confirmation.get("call_oi"))
    put_oi = _number(confirmation.get("put_oi"))
    call_iv = _number(confirmation.get("atm_call_iv"))
    put_iv = _number(confirmation.get("atm_put_iv"))
    # OI confirmation must not depend on optional IV fields.
    oi_ready = (
        confirmation.get("ready") is True
        and call_oi is not None and call_oi > 0
        and put_oi is not None and put_oi > 0
    )
    oi_direction = (
        "BEARISH" if call_oi > put_oi
        else "BULLISH" if put_oi > call_oi
        else "NEUTRAL"
    ) if oi_ready else "PENDING"
    oi_confirmed = oi_ready and oi_direction == bias

    # Directional trade confirmation is deliberately conservative:
    # market bias, price direction, trend and breakout must agree with
    # PCR and option-chain OI. No market data is fetched here.
    supplied_direction = str(tools.get("market_direction") or "").upper()
    direction_signal = (
        "BULLISH" if supplied_direction in {"UP", "UPWARD", "BULLISH"}
        else "BEARISH" if supplied_direction in {"DOWN", "DOWNWARD", "BEARISH"}
        else "SIDEWAYS"
    )

    # Central trend confirmation uses the existing shared indicator values.
    trend_checks = {
        "ema": _number(indicators.get("ema20")) is not None and _number(indicators.get("ema50")) is not None,
        "rsi": _number(indicators.get("rsi14")) is not None,
        "macd": _number(indicators.get("macd")) is not None and _number(indicators.get("macd_signal")) is not None,
        "vwap": _number(indicators.get("vwap")) is not None,
        "supertrend": _number(indicators.get("supertrend")) is not None,
    }
    trend_votes = []
    ema20, ema50 = _number(indicators.get("ema20")), _number(indicators.get("ema50"))
    rsi = _number(indicators.get("rsi14"))
    macd, macd_signal = _number(indicators.get("macd")), _number(indicators.get("macd_signal"))
    vwap, last_close = _number(indicators.get("vwap")), _number(tools.get("last_close"))
    if ema20 is not None and ema50 is not None and ema20 != ema50:
        trend_votes.append(1 if ema20 > ema50 else -1)
    if rsi is not None and (rsi >= 55 or rsi <= 45):
        trend_votes.append(1 if rsi >= 55 else -1)
    if macd is not None and macd_signal is not None and macd != macd_signal:
        trend_votes.append(1 if macd > macd_signal else -1)
    if vwap is not None and last_close is not None and last_close != vwap:
        trend_votes.append(1 if last_close > vwap else -1)
    supertrend_direction = str(indicators.get("supertrend_direction") or "").upper()
    if supertrend_direction in {"BULLISH", "BEARISH"}:
        trend_votes.append(1 if supertrend_direction == "BULLISH" else -1)
    bull_votes, bear_votes = trend_votes.count(1), trend_votes.count(-1)
    trend_signal = "BULLISH" if bull_votes > bear_votes else "BEARISH" if bear_votes > bull_votes else bias
    trend_confirmations = len(trend_votes)
    trend_context_status = "ready" if trend_confirmations >= 2 else "pending"

    # Breakout is derived centrally from the existing candle snapshot; no market fetch occurs here.
    breakout_candles = tools.get("breakout_candles") or []
    breakout = "PENDING"
    if len(breakout_candles) >= 21:
        previous = breakout_candles[-21:-1]
        close = _number(breakout_candles[-1].get("close"))
        highs = [_number(c.get("high")) for c in previous if isinstance(c, dict)]
        lows = [_number(c.get("low")) for c in previous if isinstance(c, dict)]
        highs = [v for v in highs if v is not None]
        lows = [v for v in lows if v is not None]
        if close is not None and highs and lows:
            breakout = "BREAKOUT" if close > max(highs) else "BREAKDOWN" if close < min(lows) else "NO CONFIRMED BREAKOUT"
    else:
        supplied_breakout = tools.get("breakout_status")
        if supplied_breakout in {"BREAKOUT", "BREAKDOWN", "NO CONFIRMED BREAKOUT"}:
            breakout = supplied_breakout

    # Count independent directional confirmations after trend and breakout
    # have been derived from the already-supplied snapshot.
    bullish_confirmations = 0
    bearish_confirmations = 0
    if bias == "BULLISH":
        bullish_confirmations += 1
    elif bias == "BEARISH":
        bearish_confirmations += 1
    if direction_signal == "BULLISH":
        bullish_confirmations += 1
    elif direction_signal == "BEARISH":
        bearish_confirmations += 1
    if trend_confirmations >= 2 and bull_votes != bear_votes:
        if trend_signal == "BULLISH":
            bullish_confirmations += 1
        elif trend_signal == "BEARISH":
            bearish_confirmations += 1
    if breakout == "BREAKOUT":
        bullish_confirmations += 1
    elif breakout == "BREAKDOWN":
        bearish_confirmations += 1

    bullish_pcr = valid_pcr and pcr >= 1.1
    bearish_pcr = valid_pcr and pcr <= 0.9
    trade = "WAIT"
    trade_reason = "Waiting for at least two aligned directional confirmations."
    if not ready or risk >= 65:
        trade_reason = "Risk is unavailable or too high; no trade signal."
    elif not valid_pcr:
        trade_reason = "Valid option-chain PCR is unavailable."
    elif not oi_ready:
        trade_reason = "Call/Put open-interest totals are unavailable."
    elif 0.9 < pcr < 1.1:
        trade_reason = "PCR is neutral; directional option-chain confirmation is insufficient."
    elif bullish_confirmations >= 2 and bearish_confirmations == 0 and bullish_pcr:
        trade = "BUY CE"
        trade_reason = "Bullish direction and technical confirmations align with bullish PCR."
    elif bearish_confirmations >= 2 and bullish_confirmations == 0 and bearish_pcr:
        trade = "BUY PE"
        trade_reason = "Bearish direction and technical confirmations align with bearish PCR."
    elif bullish_confirmations and bearish_confirmations:
        trade_reason = "Directional signals conflict; WAIT until they align."
    elif bullish_confirmations >= 2 and not bullish_pcr:
        trade_reason = "Bullish price signals are not confirmed by bullish PCR."
    elif bearish_confirmations >= 2 and not bearish_pcr:
        trade_reason = "Bearish price signals are not confirmed by bearish PCR."

    support = _number(tools.get("support", indicators.get("support")))
    resistance = _number(tools.get("resistance", indicators.get("resistance")))
    trend_stability = _number(tools.get("trend_stability"))
    momentum = _number(tools.get("momentum_score"))
    risk_level = "PENDING" if not ready else "HIGH" if risk >= 65 else "MODERATE" if risk >= 35 else "LOW"

    sentiment_ready = tools.get("sentiment_ready") is True
    advances = _number(tools.get("sentiment_up"))
    declines = _number(tools.get("sentiment_down"))
    breadth_total = (advances or 0) + (declines or 0)
    if sentiment_ready and breadth_total > 0:
        sentiment = "BULLISH" if advances / breadth_total >= 0.6 else "BEARISH" if declines / breadth_total >= 0.6 else "NEUTRAL"
    else:
        sentiment = tools.get("sentiment_label") if sentiment_ready else "WAITING"
    if sentiment not in {"BULLISH", "BEARISH", "NEUTRAL"}:
        sentiment = "WAITING"

    # Central Option Chain AI classifies each supplied contract and ranks the strongest OI change.
    option_rows = tools.get("option_chain_rows") or []
    contract_signals = []
    for row in option_rows:
        if not isinstance(row, dict):
            continue
        strike = _number(row.get("strike_price"))
        option_type = row.get("option_type")
        if strike is None or option_type not in {"CE", "PE"}:
            continue
        signal = _option_signal(row)
        contract_signals.append({
            "strike_price": strike,
            "option_type": option_type,
            "signal": signal,
            "classification_status": "CONFIRMED" if _number(row.get("change", row.get("ltp_change", row.get("price_change")))) is not None else "AGGREGATE_ONLY",
            "price_change": _number(row.get("change", row.get("ltp_change", row.get("price_change")))),
            "oi_change": _number(row.get("oi_change")),
            "ltp": _number(row.get("ltp")),
        })
    ranked_signals = [x for x in contract_signals if x["signal"] not in {"PENDING", "NEUTRAL"} and x["oi_change"] is not None and x["ltp"] is not None]
    strongest_oi_signal = max(ranked_signals, key=lambda x: abs(x["oi_change"])) if ranked_signals else None

    scalp_ready = tools.get("scalp_data_ready") is True and ready and risk < 65 and trade in {"BUY CE", "BUY PE"}
    scalp_type = tools.get("scalp_type")
    bull_score = _number(tools.get("scalp_bull_score"))
    bear_score = _number(tools.get("scalp_bear_score"))
    scalp_signal = "WAIT"
    if scalp_ready and scalp_type == "CE" and trade == "BUY CE" and bull_score is not None and bull_score >= 75:
        scalp_signal = "BUY CE"
    elif scalp_ready and scalp_type == "PE" and trade == "BUY PE" and bear_score is not None and bear_score >= 75:
        scalp_signal = "BUY PE"

    option_verdict = "PENDING" if not (valid_pcr and oi_ready) else "BULLISH" if oi_direction == "BULLISH" else "BEARISH" if oi_direction == "BEARISH" else "SIDEWAYS"

    return {
        "status": "ready" if ready else "pending",
        "mode": "READ ONLY",
        "order_execution": False,
        "market_bias": bias,
        "risk_score": round(risk, 2) if ready else None,
        "option_pcr": pcr if valid_pcr else None,
        "smart_trade_signal": trade,
        "smart_trade_reason": trade_reason,
        "direction_signal": direction_signal,
        "bullish_confirmations": bullish_confirmations,
        "bearish_confirmations": bearish_confirmations,
        "indicator_availability": trend_checks,
        "indicator_confirmation_count": sum(bool(v) for v in trend_checks.values()),
        "live_market_tick": tools.get("live_market_tick"),
        "tool_contexts": {
            "trend_detection": {
                "status": trend_context_status,
                "market_bias": bias,
                "signal": trend_signal,
                "bullish_confirmations": bull_votes,
                "bearish_confirmations": bear_votes,
                "confirmation_count": trend_confirmations,
                "indicator_availability": trend_checks,
            },
            "breakout_detection": {"status": breakout, "confirmed": breakout in {"BREAKOUT", "BREAKDOWN"}},
            "support_resistance": {"status": "ready" if support is not None and resistance is not None else "pending", "support": support, "resistance": resistance},
            "risk_meter": {"status": "ready" if ready else "pending", "score": round(risk, 2) if ready else None, "level": risk_level, "trend_stability": trend_stability, "momentum_score": momentum},
            "market_sentiment": {"status": "ready" if sentiment_ready else "pending", "label": sentiment, "advances": tools.get("sentiment_up"), "declines": tools.get("sentiment_down")},
            "option_chain": {
                "status": "ready" if valid_pcr and oi_ready else "pending",
                "verdict": option_verdict,
                "pcr": pcr if valid_pcr else None,
                "oi_confirmation": "AGGREGATE OI TILT ONLY" if oi_ready else "PENDING",
                "oi_direction": oi_direction,
                "call_oi": call_oi,
                "put_oi": put_oi,
                "atm_call_iv": call_iv,
                "atm_put_iv": put_iv,
                "contract_signals": contract_signals,
                "strongest_oi_signal": strongest_oi_signal,
            },
            "smart_scalping": {"status": "ready" if scalp_ready else "pending", "signal": scalp_signal, "score": bull_score if scalp_type == "CE" else bear_score, "contract_type": scalp_type if scalp_type in {"CE", "PE"} else None},
        },
        "note": "PCR is derived from aggregate call/put OI and is not counted as a second independent OI confirmation. Directional trade signals require aligned technical evidence, valid PCR and acceptable risk. This is not a calibrated prediction or guarantee of profit.",
    }



def build_scandle_decision(payload):
    """Central Engine entry point for SCandle calculations over supplied snapshots only."""
    from backend.scandle_engine import (
        evaluate_entry_triggers, risk_levels, market_verdict, next_candle_probability,
    )
    payload = payload or {}
    timeframes = payload.get("timeframes") or {}
    entry_tf = str(payload.get("entry_timeframe") or "1")
    entry = timeframes.get(entry_tf)
    trend = timeframes.get("5")
    triggers = evaluate_entry_triggers(entry, trend, payload.get("vwap"))
    risk = risk_levels(payload.get("index_entry"), triggers.get("atr14_5m"))
    verdict = market_verdict(payload.get("verdict_inputs") or {})
    probability = next_candle_probability(
        payload.get("probability_candle"),
        payload.get("probability_history") or [],
        payload.get("probability_indicators") or {},
    )
    return {
        "status": "READ_ONLY",
        "engine": "VGROW_CENTRAL_AI_ENGINE",
        "entry": triggers,
        "risk": risk,
        "market_verdict": verdict,
        "next_5m_probability": probability,
        "order_execution": False,
    }
