"""SCandle decision API over existing caller-supplied snapshots only.

This router performs no market-data I/O, polling, WebSocket access or order execution.
"""
from fastapi import APIRouter, Body

from backend.scandle_engine import (
    evaluate_entry_triggers,
    market_verdict,
    next_candle_probability,
    risk_levels,
)

router = APIRouter()


def _timeframe_probability(candles, timeframe):
    """Calculate only from verified candles supplied for this exact timeframe."""
    if not isinstance(candles, list) or len(candles) < 30:
        count = len(candles) if isinstance(candles, list) else 0
        return {
            "status": "PENDING",
            "message": f"Waiting for verified {timeframe}M candles: {count}/30",
            "required_candles": 30,
            "available_candles": count,
        }
    return next_candle_probability(candles[-1], candles[:-1], {})


@router.post("/scandle-engine/decision")
def scandle_decision(payload: dict = Body(...)):
    timeframes = payload.get("timeframes") or {}
    entry_tf = str(payload.get("entry_timeframe") or "1")
    entry_candles = timeframes.get(entry_tf)
    trend_candles = timeframes.get("5")

    entry = evaluate_entry_triggers(entry_candles, trend_candles)
    risk = risk_levels(payload.get("index_entry"), entry.get("atr14_5m"))
    verdict = market_verdict(payload.get("verdict_inputs") or {})

    # Preserve the existing 5M result contract for the current UI and alerts.
    probability_candle = payload.get("probability_candle")
    probability_history = payload.get("probability_history")
    if probability_history is None:
        probability_history = trend_candles[:-1] if isinstance(trend_candles, list) else []
    probability_5m = next_candle_probability(
        probability_candle,
        probability_history,
        payload.get("probability_indicators") or {},
    )

    # 1M and 3M are separate calculations; never substitute 5M candles.
    probability_1m = _timeframe_probability(timeframes.get("1"), "1")
    probability_3m = _timeframe_probability(timeframes.get("3"), "3")

    return {
        "status": "READY" if probability_5m.get("status") == "READY" else "PENDING",
        "entry": entry,
        "risk": risk,
        "market_verdict": verdict,
        "next_1m_probability": probability_1m,
        "next_3m_probability": probability_3m,
        "next_5m_probability": probability_5m,
    }
