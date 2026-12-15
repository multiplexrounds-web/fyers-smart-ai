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



def _candle_day(value):
    """Return an India-market date from an existing candle timestamp."""
    from datetime import datetime, timezone
    try:
        from zoneinfo import ZoneInfo
        india = ZoneInfo("Asia/Kolkata")
    except Exception:
        india = timezone.utc
    try:
        if isinstance(value, (int, float)) or (isinstance(value, str) and value.strip().replace(".", "", 1).isdigit()):
            stamp = float(value)
            if stamp > 100000000000:
                stamp /= 1000.0
            return datetime.fromtimestamp(stamp, tz=timezone.utc).astimezone(india).date()
        if isinstance(value, str) and value.strip():
            parsed = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
            if parsed.tzinfo is None:
                parsed = parsed.replace(tzinfo=india)
            return parsed.astimezone(india).date()
    except (ValueError, TypeError, OverflowError, OSError):
        return None
    return None


def _liquidity_context(candles):
    """Calculate liquidity zones only from the candle snapshot already supplied to Central Engine."""
    rows = [c for c in (candles or []) if isinstance(c, dict)]
    normalized = []
    for index, candle in enumerate(rows):
        high, low = _number(candle.get("high")), _number(candle.get("low"))
        close, volume = _number(candle.get("close")), _number(candle.get("volume"))
        if high is None or low is None or close is None or high < low:
            continue
        normalized.append({
            "source_index": index, "high": high, "low": low, "close": close,
            "volume": volume, "time": candle.get("time"),
        })
    if len(normalized) < 7:
        return {
            "status": "pending", "reason": "At least 7 valid candles are required to identify swing points.",
            "strength": None, "badge": "PENDING", "active_zones": 0, "swept_zones": 0,
            "zones": [], "sentiment": "PENDING", "distance_points": None,
            "strongest_zone": None, "data_availability": {"candles": False, "volume": False, "pdh_pdl": False},
        }

    pivots = {"BSL": [], "SSL": []}
    for i in range(3, len(normalized) - 3):
        item = normalized[i]
        left, right = normalized[i-3:i], normalized[i+1:i+4]
        if all(item["high"] > x["high"] for x in left + right):
            pivots["BSL"].append({"price": item["high"], "index": i, "volume": item["volume"]})
        if all(item["low"] < x["low"] for x in left + right):
            pivots["SSL"].append({"price": item["low"], "index": i, "volume": item["volume"]})

    # PDH / PDL are derived only if the supplied candles contain at least two dates.
    day_ranges = {}
    for item in normalized:
        day = _candle_day(item["time"])
        if day is None:
            continue
        if day not in day_ranges:
            day_ranges[day] = {"high": item["high"], "low": item["low"]}
        else:
            day_ranges[day]["high"] = max(day_ranges[day]["high"], item["high"])
            day_ranges[day]["low"] = min(day_ranges[day]["low"], item["low"])
    ordered_days = sorted(day_ranges)
    pdh = pdl = None
    if len(ordered_days) >= 2:
        previous_day = day_ranges[ordered_days[-2]]
        pdh, pdl = previous_day["high"], previous_day["low"]

    zones = []
    for side in ("BSL", "SSL"):
        clusters = []
        for pivot in sorted(pivots[side], key=lambda p: p["price"]):
            matched = None
            for cluster in clusters:
                center = sum(p["price"] for p in cluster) / len(cluster)
                tolerance = center * 0.0004
                if abs(pivot["price"] - center) <= tolerance:
                    matched = cluster
                    break
            if matched is None:
                clusters.append([pivot])
            else:
                matched.append(pivot)

        for cluster in clusters:
            if len(cluster) < 2:
                continue
            prices = [p["price"] for p in cluster]
            center = sum(prices) / len(prices)
            lower, upper = min(prices), max(prices)
            last_pivot_index = max(p["index"] for p in cluster)
            swept_at = None
            for j in range(last_pivot_index + 1, len(normalized)):
                candle = normalized[j]
                if side == "BSL" and candle["high"] > upper and candle["close"] < lower:
                    swept_at = j
                    break
                if side == "SSL" and candle["low"] < lower and candle["close"] > upper:
                    swept_at = j
                    break

            touch_score = min(len(cluster) * 12, 35)
            volume_scores = []
            volume_available = True
            volume_multiples = []
            for pivot in cluster:
                idx = pivot["index"]
                prior = normalized[max(0, idx - 20):idx]
                prior_volumes = [x["volume"] for x in prior if x["volume"] is not None and x["volume"] >= 0]
                pivot_volume = pivot["volume"]
                if len(prior_volumes) < 20 or pivot_volume is None:
                    volume_available = False
                    continue
                average = sum(prior_volumes) / 20
                if average <= 0:
                    volume_available = False
                    continue
                multiple = pivot_volume / average
                volume_multiples.append(multiple)
                volume_scores.append(30 if multiple >= 1.8 else 18 if multiple >= 1.2 else 8)
            volume_score = max(volume_scores) if volume_scores else 0

            reference = pdh if side == "BSL" else pdl
            pdh_pdl_available = reference is not None
            near_previous_day = bool(reference is not None and abs(center - reference) <= reference * 0.0005)
            previous_day_score = 25 if near_previous_day else 0

            nearest_round = round(center / 100.0) * 100.0
            round_score = 10 if abs(center - nearest_round) <= 10 else 0
            strength = min(100, touch_score + volume_score + previous_day_score + round_score)
            zones.append({
                "side": side, "price": round(center, 2), "lower": round(lower, 2), "upper": round(upper, 2),
                "touches": len(cluster), "touch_score": touch_score,
                "volume_score": volume_score, "volume_multiple": round(max(volume_multiples), 2) if volume_multiples else None,
                "previous_day_score": previous_day_score, "previous_day_reference": reference,
                "previous_day_available": pdh_pdl_available, "round_number_score": round_score,
                "strength": strength, "status": "swept" if swept_at is not None else "active",
                "swept_index": swept_at,
            })

    active_count = sum(1 for z in zones if z["status"] == "active")
    swept_count = sum(1 for z in zones if z["status"] == "swept")
    strongest = max(zones, key=lambda z: z["strength"]) if zones else None
    current_price = normalized[-1]["close"]
    distance = abs(current_price - strongest["price"]) if strongest else None

    swept_bsl = any(z["side"] == "BSL" and z["status"] == "swept" for z in zones)
    swept_ssl = any(z["side"] == "SSL" and z["status"] == "swept" for z in zones)
    if swept_bsl and swept_ssl:
        sentiment = "Trapped Buyers & Trapped Sellers"
    elif swept_bsl:
        sentiment = "Trapped Buyers"
    elif swept_ssl:
        sentiment = "Trapped Sellers"
    elif strongest and distance <= 20:
        sentiment = "Approaching Sell Trap" if strongest["side"] == "BSL" else "Approaching Buy Trap"
    else:
        sentiment = "Liquidity Building"

    if strongest:
        badge = "HIGH TRAP RISK" if strongest["strength"] >= 75 else "MODERATE RISK" if strongest["strength"] >= 50 else "LOW LIQUIDITY"
        reason = "Strongest identified liquidity zone."
    else:
        badge, reason = "PENDING", "No liquidity zone has at least two clustered swing points."

    return {
        "status": "ready" if strongest else "pending", "reason": reason,
        "strength": strongest["strength"] if strongest else None, "badge": badge,
        "active_zones": active_count, "swept_zones": swept_count, "zones": zones,
        "sentiment": sentiment, "distance_points": round(distance, 2) if distance is not None else None,
        "current_price": current_price,
        "strongest_zone": strongest,
        "needle_angle": (strongest["strength"] * 180.0 / 100.0) - 90.0 if strongest else None,
        "data_availability": {
            "candles": True,
            "volume": bool(strongest and strongest["volume_multiple"] is not None),
            "pdh_pdl": pdh is not None and pdl is not None,
            "pdh": pdh, "pdl": pdl,
        },
    }



def _breakout_radar_context(candles):
    """Four-signal radar derived only from the candle snapshot already sent to Central Engine."""
    rows = []
    for candle in (candles or []):
        if not isinstance(candle, dict):
            continue
        values = {key: _number(candle.get(key)) for key in ("open", "high", "low", "close", "volume")}
        if any(values[k] is None for k in ("open", "high", "low", "close")):
            continue
        if values["high"] < values["low"]:
            continue
        rows.append(values)
    pending_signal = lambda name, color: {"name": name, "status": "NOT CONFIRMED", "confidence": None, "color": color, "active": False, "reason": "Waiting for verified 5m candle checks."}
    signals = [
        pending_signal("REAL BREAKOUT", "#20B879"),
        pending_signal("FAKE BREAKOUT", "#E5A51A"),
        pending_signal("BULL TRAP", "#E34D55"),
        pending_signal("BEARISH TRAP", "#22B8CF"),
    ]
    result = {"status": "pending", "interval": "5m", "signals": signals, "active_signal": None,
              "trade_direction": None, "reason": "Waiting for enough verified candle history."}
    if len(rows) < 22:
        result["reason"] = f"Waiting for 22 verified 5m candles; received {len(rows)}."
        result["candles_received"] = len(rows)
        return result

    # Use 20-30 prior candles as the reference range, excluding the
    # breakout candidate and its follow-through candle.
    reference = rows[-32:-2] if len(rows) >= 32 else rows[:-2]
    if len(reference) < 20:
        result["reason"] = f"Waiting for 20 reference candles; received {len(reference)}."
        result["candles_received"] = len(rows)
        return result
    resistance = max(x["high"] for x in reference)
    support = min(x["low"] for x in reference)
    avg_volumes = [x["volume"] for x in rows[-22:-2] if x["volume"] is not None and x["volume"] > 0]
    average_volume = sum(avg_volumes) / len(avg_volumes) if len(avg_volumes) >= 10 else None
    breakout, follow = rows[-2], rows[-1]

    def candle_parts(c):
        height = max(0.0, c["high"] - c["low"])
        if height <= 0:
            return 0.0, 0.0, 0.0
        body = abs(c["close"] - c["open"]) / height * 100.0
        upper = (c["high"] - max(c["open"], c["close"])) / height * 100.0
        lower = (min(c["open"], c["close"]) - c["low"]) / height * 100.0
        return body, upper, lower

    body, upper_wick, lower_wick = candle_parts(breakout)
    follow_body, _, _ = candle_parts(follow)
    volume_multiple = breakout["volume"] / average_volume if breakout["volume"] is not None and average_volume is not None else None
    follow_volume_multiple = follow["volume"] / average_volume if follow["volume"] is not None and average_volume is not None else None
    tolerance_up, tolerance_down = resistance * 0.0004, support * 0.0004
    active = []

    # Real breakout requires a decisive close, strong body/volume and next-candle follow-through.
    real_up = (breakout["close"] >= resistance + tolerance_up and body >= 65 and
               volume_multiple is not None and volume_multiple >= 1.8 and follow["high"] > breakout["high"])
    real_down = (breakout["close"] <= support - tolerance_down and body >= 65 and
                 volume_multiple is not None and volume_multiple >= 1.8 and follow["low"] < breakout["low"])
    real_reasons = []
    if not (breakout["close"] >= resistance + tolerance_up or breakout["close"] <= support - tolerance_down):
        real_reasons.append("No close beyond the 0.04% range boundary.")
    if body < 65:
        real_reasons.append(f"Breakout candle body {body:.1f}%; needs at least 65%.")
    if volume_multiple is None:
        real_reasons.append("Relative volume unavailable; needs 20-candle baseline.")
    elif volume_multiple < 1.8:
        real_reasons.append(f"Relative volume {volume_multiple:.2f}x; needs at least 1.80x.")
    if not (follow["high"] > breakout["high"] or follow["low"] < breakout["low"]):
        real_reasons.append("Next candle has not extended the breakout range.")
    signals[0]["reason"] = " ".join(real_reasons) if real_reasons else "Breakout conditions satisfied."
    if real_up or real_down:
        strength = min(95, 80 + int(min(15, max(0, (body - 65) / 2 + (volume_multiple - 1.8) * 5))))
        signals[0].update(status="ACTIVE", confidence=strength, active=True,
                          direction="UP" if real_up else "DOWN")
        active.append(("REAL BREAKOUT", strength, "UP" if real_up else "DOWN"))

    # Fake breakout: marginal extension, weak body/volume and no follow-through / range re-entry.
    near_up = 0 < breakout["close"] - resistance <= 5
    near_down = 0 < support - breakout["close"] <= 5
    failed_up = follow["close"] <= resistance or follow["high"] <= breakout["high"]
    failed_down = follow["close"] >= support or follow["low"] >= breakout["low"]
    fake = ((near_up and failed_up) or (near_down and failed_down)) and body < 45 and volume_multiple is not None and volume_multiple < 1.2
    fake_reasons = []
    if not (near_up or near_down):
        fake_reasons.append("No marginal 0-5 point range extension.")
    if not (failed_up or failed_down):
        fake_reasons.append("No failed follow-through/range re-entry.")
    if body >= 45:
        fake_reasons.append(f"Candle body {body:.1f}%; fake-breakout rule needs below 45%.")
    if volume_multiple is None:
        fake_reasons.append("Relative volume unavailable.")
    elif volume_multiple >= 1.2:
        fake_reasons.append(f"Relative volume {volume_multiple:.2f}x; fake-breakout rule needs below 1.20x.")
    signals[1]["reason"] = " ".join(fake_reasons) if fake_reasons else "Fake-breakout conditions satisfied."
    if fake:
        risk = min(45, 30 + int(min(15, (45 - body) / 3 + (1.2 - volume_multiple) * 10)))
        signals[1].update(status="ACTIVE", confidence=risk, active=True,
                          direction="DOWN" if near_up else "UP")
        active.append(("FAKE BREAKOUT", risk, "DOWN" if near_up else "UP"))

    # Trap signals are based on rejection wick and volume spike at the prior range boundary.
    trap = rows[-1]
    trap_body, trap_upper, trap_lower = candle_parts(trap)
    trap_volume = trap["volume"] / average_volume if trap["volume"] is not None and average_volume is not None else None
    bull_trap = trap["high"] > resistance and trap["close"] < resistance and trap_upper >= 55 and trap_volume is not None and trap_volume >= 1.5
    bear_trap = trap["low"] < support and trap["close"] > support and trap_lower >= 55 and trap_volume is not None and trap_volume >= 1.5
    bull_reasons = []
    if trap["high"] <= resistance or trap["close"] >= resistance:
        bull_reasons.append("No sweep above resistance followed by close back below.")
    if trap_upper < 55:
        bull_reasons.append(f"Upper wick {trap_upper:.1f}%; needs at least 55%.")
    if trap_volume is None:
        bull_reasons.append("Trap-candle relative volume unavailable.")
    elif trap_volume < 1.5:
        bull_reasons.append(f"Trap-candle volume {trap_volume:.2f}x; needs at least 1.50x.")
    signals[2]["reason"] = " ".join(bull_reasons) if bull_reasons else "Bull-trap conditions satisfied."
    bear_reasons = []
    if trap["low"] >= support or trap["close"] <= support:
        bear_reasons.append("No sweep below support followed by close back above.")
    if trap_lower < 55:
        bear_reasons.append(f"Lower wick {trap_lower:.1f}%; needs at least 55%.")
    if trap_volume is None:
        bear_reasons.append("Trap-candle relative volume unavailable.")
    elif trap_volume < 1.5:
        bear_reasons.append(f"Trap-candle volume {trap_volume:.2f}x; needs at least 1.50x.")
    signals[3]["reason"] = " ".join(bear_reasons) if bear_reasons else "Bearish-trap conditions satisfied."
    if bull_trap:
        strength = min(95, 85 + int(min(10, (trap_upper - 55) / 4 + (trap_volume - 1.5) * 3)))
        signals[2].update(status="ACTIVE", confidence=strength, active=True, direction="DOWN")
        active.append(("BULL TRAP", strength, "DOWN"))
    if bear_trap:
        strength = min(95, 85 + int(min(10, (trap_lower - 55) / 4 + (trap_volume - 1.5) * 3)))
        signals[3].update(status="ACTIVE", confidence=strength, active=True, direction="UP")
        active.append(("BEARISH TRAP", strength, "UP"))

    trade_opportunity = None
    if active:
        # Highest-confidence active event controls the radar scan line.
        winner = max(active, key=lambda x: x[1])
        result.update(status="active", active_signal=winner[0], trade_direction=winner[2],
                      reason="Confirmed from the supplied candle snapshot.")
        # Explicit trap stop-buffer rules supplied by the user.
        if winner[0] == "BULL TRAP":
            entry, stop_loss = trap["close"], trap["high"] + 5.0
            risk_points = stop_loss - entry
            trade_opportunity = {"status": "ready", "signal": winner[0], "direction": "DOWN",
                                 "entry": round(entry, 2), "stop_loss": round(stop_loss, 2),
                                 "risk_points": round(risk_points, 2), "target": round(entry - (2.0 * risk_points), 2),
                                 "target_multiple": "2R", "target_status": "ready", "target_reason": "Target set at 2R."}
        elif winner[0] == "BEARISH TRAP":
            entry, stop_loss = trap["close"], trap["low"] - 5.0
            risk_points = entry - stop_loss
            trade_opportunity = {"status": "ready", "signal": winner[0], "direction": "UP",
                                 "entry": round(entry, 2), "stop_loss": round(stop_loss, 2),
                                 "risk_points": round(risk_points, 2), "target": round(entry + (2.0 * risk_points), 2),
                                 "target_multiple": "2R", "target_status": "ready", "target_reason": "Target set at 2R."}
    else:
        reason = ("Verified volume is unavailable or insufficient for confirmation; price levels are shown but no breakout/trap is confirmed."
                  if average_volume is None or breakout["volume"] is None or follow["volume"] is None
                  else "No signal currently meets all defined confirmation rules.")
        result.update(status="scanning", reason=reason)
    result.update({
        "signals": signals, "trade_opportunity": trade_opportunity, "resistance": round(resistance, 2), "support": round(support, 2),
        "average_volume": round(average_volume, 2) if average_volume is not None else None, "volume_multiple": round(volume_multiple, 2) if volume_multiple is not None else None,
        "body_percent": round(body, 2), "upper_wick_percent": round(upper_wick, 2),
        "lower_wick_percent": round(lower_wick, 2), "current_price": round(follow["close"], 2),
        "diagnostics": {
            "candles_received": len(rows), "reference_candles": len(reference),
            "volume_baseline_samples": len(avg_volumes), "volume_baseline_ready": average_volume is not None,
            "real_breakout_up": {"close_beyond_resistance": breakout["close"] >= resistance + tolerance_up, "body_65_percent": body >= 65, "volume_1_8x": volume_multiple is not None and volume_multiple >= 1.8, "follow_through": follow["high"] > breakout["high"]},
            "real_breakout_down": {"close_beyond_support": breakout["close"] <= support - tolerance_down, "body_65_percent": body >= 65, "volume_1_8x": volume_multiple is not None and volume_multiple >= 1.8, "follow_through": follow["low"] < breakout["low"]},
            "fake_breakout": {"marginal_extension": near_up or near_down, "failed_follow_through": failed_up or failed_down, "body_below_45_percent": body < 45, "volume_below_1_2x": volume_multiple is not None and volume_multiple < 1.2},
            "bull_trap": {"sweep_and_close_back_below_resistance": trap["high"] > resistance and trap["close"] < resistance, "upper_wick_55_percent": trap_upper >= 55, "volume_1_5x": trap_volume is not None and trap_volume >= 1.5},
            "bearish_trap": {"sweep_and_close_back_above_support": trap["low"] < support and trap["close"] > support, "lower_wick_55_percent": trap_lower >= 55, "volume_1_5x": trap_volume is not None and trap_volume >= 1.5},
        },
    })
    return result



def _ema21(values):
    values = [_number(value) for value in values]
    values = [value for value in values if value is not None]
    if len(values) < 21:
        return None
    seed = sum(values[:21]) / 21.0
    multiplier = 2.0 / 22.0
    result = seed
    for value in values[21:]:
        result = (value - result) * multiplier + result
    return result


def _ai_market_verdict_context(indicators, tools, risk, radar):
    """Four-pillar market verdict; consumes only snapshots already supplied to Central Engine."""
    indicators, tools = indicators or {}, tools or {}
    candles_5m = [c for c in (tools.get("candles_5m") or tools.get("breakout_candles") or []) if isinstance(c, dict)]
    timeframe_candles = tools.get("timeframe_candles") or {}
    candles_15m = [c for c in (tools.get("candles_15m") or timeframe_candles.get("15") or timeframe_candles.get("15m") or []) if isinstance(c, dict)]
    spot = _number(tools.get("last_close"))
    if spot is None and candles_5m:
        spot = _number(candles_5m[-1].get("close"))
    vwap = _number(indicators.get("vwap"))
    risk_value = _number(risk)

    def ema(values, period):
        values = [v for v in values if v is not None]
        if len(values) < period:
            return None
        alpha = 2.0 / (period + 1.0)
        result = sum(values[:period]) / period
        for value in values[period:]:
            result = value * alpha + result * (1.0 - alpha)
        return result

    def candle_values(rows):
        out = []
        for c in rows:
            o, h, l, cl = (_number(c.get(k)) for k in ("open", "high", "low", "close"))
            if None not in (o, h, l, cl) and h >= l:
                out.append((o, h, l, cl))
        return out

    # P1: use only supplied intraday OI changes; historical PCR delta/opening PCR
    # are deliberately not fabricated when snapshots are absent.
    rows = tools.get("option_chain_rows") or []
    call_changes, put_changes = [], []
    for row in rows:
        if not isinstance(row, dict):
            continue
        side = str(row.get("option_type") or row.get("optionType") or "").upper()
        raw = row.get("oi_change", row.get("oich", row.get("change_in_oi")))
        val = _number(raw)
        if val is not None and side == "CE":
            call_changes.append(val)
        elif val is not None and side == "PE":
            put_changes.append(val)
    call_change = sum(call_changes) if call_changes else None
    put_change = sum(put_changes) if put_changes else None
    pcr = (put_change / call_change) if call_change is not None and put_change is not None and call_change > 0 else None
    p1_bull = p1_bear = None
    p1_label = "PENDING"
    if pcr is not None and pcr >= 0:
        if put_change >= 1.5 * max(call_change, 0) and pcr > 1.15:
            p1_bull, p1_bear, p1_label = 25.0, 0.0, "STRONG BULLISH OI"
        elif call_change >= 1.5 * max(put_change, 0) and pcr < 0.85:
            p1_bull, p1_bear, p1_label = 0.0, 25.0, "STRONG BEARISH OI"
        elif 1.00 <= pcr <= 1.15:
            p1_bull, p1_bear, p1_label = 18.0, 7.0, "MODERATE BULLISH PCR"
        elif 0.90 <= pcr < 1.00:
            p1_bull, p1_bear, p1_label = 12.5, 12.5, "NEUTRAL PCR"
        elif pcr > 1.15:
            p1_bull, p1_bear, p1_label = 20.0, 5.0, "BULLISH OI TILT"
        elif pcr < 0.90:
            p1_bull, p1_bear, p1_label = 5.0, 20.0, "BEARISH OI TILT"

    # P2: VWAP distance bands from the user's specification.
    vwap_diff = ((spot - vwap) / vwap * 100.0) if spot is not None and vwap is not None and vwap > 0 else None
    p2_bull = p2_bear = None
    vwap_label = "PENDING"
    if vwap_diff is not None:
        if 0.10 <= vwap_diff <= 0.65:
            p2_bull, p2_bear, vwap_label = 22.0, 3.0, "BULLISH VWAP HOLD"
        elif vwap_diff > 0.80:
            p2_bull, p2_bear, vwap_label = 15.0, 10.0, "BULLISH OVEREXTENDED"
        elif -0.65 <= vwap_diff <= -0.10:
            p2_bull, p2_bear, vwap_label = 3.0, 22.0, "BEARISH VWAP HOLD"
        elif vwap_diff < -0.80:
            p2_bull, p2_bear, vwap_label = 10.0, 15.0, "BEARISH OVEREXTENDED"
        elif -0.05 <= vwap_diff <= 0.05:
            p2_bull, p2_bear, vwap_label = 12.5, 12.5, "AT VWAP / FLAT"
        elif vwap_diff > 0.05:
            p2_bull, p2_bear, vwap_label = 17.0, 8.0, "ABOVE VWAP"
        else:
            p2_bull, p2_bear, vwap_label = 8.0, 17.0, "BELOW VWAP"

    # P3: genuine 9/21 EMA alignment on both supplied timeframes.
    closes5 = [_number(c.get("close")) for c in candles_5m]
    closes15 = [_number(c.get("close")) for c in candles_15m]
    e9_5, e21_5 = ema(closes5, 9), ema(closes5, 21)
    e9_15, e21_15 = ema(closes15, 9), ema(closes15, 21)
    p3_bull = p3_bear = None
    mtf_label = "PENDING"
    if spot is not None and None not in (e9_5, e21_5, e9_15, e21_15):
        bull5, bull15 = spot > e9_5 > e21_5, spot > e9_15 > e21_15
        bear5, bear15 = spot < e9_5 < e21_5, spot < e9_15 < e21_15
        if bull5 and bull15:
            p3_bull, p3_bear, mtf_label = 25.0, 0.0, "BULLISH SYNC"
        elif bear5 and bear15:
            p3_bull, p3_bear, mtf_label = 0.0, 25.0, "BEARISH SYNC"
        elif bull5 and not bear15:
            p3_bull, p3_bear, mtf_label = 18.0, 7.0, "PARTIAL BULLISH"
        elif bear5 and not bull15:
            p3_bull, p3_bear, mtf_label = 7.0, 18.0, "PARTIAL BEARISH"
        else:
            p3_bull, p3_bear, mtf_label = 12.5, 12.5, "MIXED / CROSSOVER CLASH"

    # P4: body-size exhaustion/trap check, independent of Breakout Radar output.
    valid5 = candle_values(candles_5m)
    p4_bull = p4_bear = None
    trap_label, trap_triggered, trap_side = "PENDING", False, None
    big_flags = []
    if len(valid5) >= 21:
        bodies = [abs(c[3] - c[0]) for c in valid5]
        ranges = [c[1] - c[2] for c in valid5]
        prior_avg = sum(bodies[-21:-1]) / 20.0
        last4 = valid5[-4:]
        if prior_avg > 0:
            for o, h, l, cl in last4:
                body = abs(cl - o)
                candle_range = h - l
                big_flags.append(body >= 1.3 * prior_avg and candle_range > 0 and body >= 0.60 * candle_range)
        same_green = all(c[3] > c[0] for c in last4)
        same_red = all(c[3] < c[0] for c in last4)
        if len(big_flags) == 4 and all(big_flags) and same_green:
            p4_bull, p4_bear, trap_label, trap_triggered, trap_side = 3.0, 22.0, "BULL EXHAUSTION / TRAP", True, "BULL"
        elif len(big_flags) == 4 and all(big_flags) and same_red:
            p4_bull, p4_bear, trap_label, trap_triggered, trap_side = 22.0, 3.0, "BEAR EXHAUSTION / TRAP", True, "BEAR"
        elif len(big_flags) == 4 and all(big_flags):
            p4_bull, p4_bear, trap_label = 12.5, 12.5, "MOMENTUM EXHAUSTION"
        else:
            direction = 1 if valid5[-1][3] > valid5[-1][0] else -1 if valid5[-1][3] < valid5[-1][0] else 0
            p4_bull, p4_bear = (23.0, 2.0) if direction > 0 else (2.0, 23.0) if direction < 0 else (12.5, 12.5)
            trap_label = "CLEAN MOMENTUM" if direction else "NEUTRAL CANDLE"

    # Regime efficiency multiplier. Staff-accuracy multiplier is omitted because
    # no >=5-signal staff-history input is currently supplied.
    er = None
    if len(valid5) >= 11:
        window = valid5[-10:]
        denominator = sum(h - l for _, h, l, _ in window)
        if denominator > 0:
            er = abs(window[-1][3] - window[0][3]) / denominator
    raw_weights = [25.0, 25.0, 25.0, 25.0]
    if er is not None and er < 0.22:
        raw_weights[3] *= 1.30
        raw_weights[1] *= 1.15
        raw_weights[2] *= 0.65
    elif er is not None and er > 0.55:
        raw_weights[0] *= 1.20
        raw_weights[2] *= 1.20
    weight_total = sum(raw_weights)
    weights = [w * 100.0 / weight_total for w in raw_weights]
    pairs = [(p1_bull, p1_bear), (p2_bull, p2_bear), (p3_bull, p3_bear), (p4_bull, p4_bear)]
    complete = all(b is not None and s is not None for b, s in pairs)
    bull_total = sum(weights[i] * pairs[i][0] / 25.0 for i in range(4)) if complete else None
    bear_total = sum(weights[i] * pairs[i][1] / 25.0 for i in range(4)) if complete else None
    bulls_pct = round(bull_total, 1) if complete else None
    bears_pct = round(bear_total, 1) if complete else None
    dominant = max(bulls_pct, bears_pct) if complete else None
    bull_pillars = sum(1 for b, s in pairs if b is not None and b - s >= 6)
    bear_pillars = sum(1 for b, s in pairs if b is not None and s - b >= 6)
    direction, verdict, conviction = "PENDING", "PENDING", "DATA PENDING"
    if complete:
        if trap_side == "BULL" and bull_total >= 75:
            bulls_pct, bears_pct, dominant = 55.0, 45.0, 55.0
            direction, verdict, conviction = "NEUTRAL", "BULL TRAP WARNING • AVOID CALL", "TRAP FILTER"
        elif dominant >= 75 and bull_pillars >= 3:
            direction, verdict, conviction = ("BULLISH", "STRONG BULLISH", "HIGH CONVICTION") if bulls_pct > bears_pct else ("BEARISH", "STRONG BEARISH", "HIGH CONVICTION")
        elif dominant >= 65 and (bull_pillars >= 3 or bear_pillars >= 3):
            direction = "BULLISH" if bulls_pct > bears_pct else "BEARISH"
            verdict, conviction = direction + " BIAS", "MODERATE CONVICTION"
        elif dominant >= 56 and (bull_pillars == 2 or bear_pillars == 2):
            direction = "BULLISH" if bulls_pct > bears_pct else "BEARISH"
            verdict, conviction = "MILD " + direction, "LOW CONVICTION (LEAN)"
        else:
            direction, verdict, conviction = "NEUTRAL", "NEUTRAL / SIDEWAYS • NO CLEAR EDGE", "WAIT"

    score = round(dominant) if dominant is not None else None
    confidence = score
    action = "⏸️ ACTION BIAS: WAIT • NO CLEAR EDGE"
    if complete and trap_side == "BULL" and bull_total >= 75:
        action = "🚨 BULL TRAP WARNING • AVOID CALL"
    elif complete and direction == "BULLISH":
        action = "BULLISH BIAS • WAIT FOR CONFIRMATION"
    elif complete and direction == "BEARISH":
        action = "BEARISH BIAS • WAIT FOR CONFIRMATION"

    return {
        "status": "ready" if complete else "pending",
        "score": score, "verdict": verdict, "direction": direction, "conviction": conviction,
        "bulls_pct": bulls_pct, "bears_pct": bears_pct, "confidence": confidence,
        "pillars": {
            "oi_flow": {"score": round(p1_bull, 2) if p1_bull is not None else None, "bull_score": p1_bull, "bear_score": p1_bear, "weight": round(weights[0], 2), "label": p1_label, "pcr": round(pcr, 3) if pcr is not None else None, "call_oi_change": call_change, "put_oi_change": put_change, "pcr_delta": None, "opening_pcr": None},
            "vwap": {"score": round(p2_bull, 2) if p2_bull is not None else None, "bull_score": p2_bull, "bear_score": p2_bear, "weight": round(weights[1], 2), "label": vwap_label, "diff_percent": round(vwap_diff, 3) if vwap_diff is not None else None},
            "mtf": {"score": round(p3_bull, 2) if p3_bull is not None else None, "bull_score": p3_bull, "bear_score": p3_bear, "weight": round(weights[2], 2), "label": mtf_label, "ema9_5m": round(e9_5, 2) if e9_5 is not None else None, "ema21_5m": round(e21_5, 2) if e21_5 is not None else None, "ema9_15m": round(e9_15, 2) if e9_15 is not None else None, "ema21_15m": round(e21_15, 2) if e21_15 is not None else None},
            "trap": {"score": round(p4_bull, 2) if p4_bull is not None else None, "bull_score": p4_bull, "bear_score": p4_bear, "weight": round(weights[3], 2), "label": trap_label, "triggered": trap_triggered, "trap_side": trap_side},
        },
        "regime": {"efficiency_ratio": round(er, 3) if er is not None else None, "weights": {"oi_flow": round(weights[0], 2), "vwap": round(weights[1], 2), "mtf": round(weights[2], 2), "trap": round(weights[3], 2)}},
        "risk_score": round(risk_value, 2) if risk_value is not None else None,
        "action_bias": action,
        "note": "Uses existing Central Engine snapshots only. PCR history/opening PCR and staff-accuracy history are not supplied and are not guessed; missing pillar inputs remain pending."
    }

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

    # Radar consumes only the already-supplied verified 5m snapshot; never fetches market data here.
    # Accept the canonical breakout_candles field and the equivalent Central Engine 5m aliases.
    breakout_candles = (
        tools.get("breakout_candles")
        or tools.get("candles_5m")
        or (tools.get("timeframe_candles") or {}).get("5")
        or (tools.get("timeframe_candles") or {}).get("5m")
        or []
    )
    if not isinstance(breakout_candles, list):
        breakout_candles = []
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
    radar_context = _breakout_radar_context(breakout_candles)
    market_verdict_context = _ai_market_verdict_context(indicators, tools, risk, radar_context)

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
            "liquidity": _liquidity_context(breakout_candles),
            "breakout_radar": radar_context,
            "ai_market_verdict": market_verdict_context,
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
