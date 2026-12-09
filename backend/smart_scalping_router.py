"""Read-only API router for the independent Smart AI Scalping Engine."""
from fastapi import APIRouter, Body
from backend.smart_scalping_engine import build_smart_scalping_decision

router = APIRouter()


@router.post("/smart-scalping/decision")
def smart_scalping_decision(payload: dict = Body(...)):
    """Evaluate caller-supplied snapshots only; performs no broker/data requests."""
    result = build_smart_scalping_decision(payload)
    result["mode"] = "INTELLIGENT"
    result["order_execution"] = False
    return result


@router.post("/scandle-engine/decision")
def scandle_engine_decision(payload: dict = Body(...)):
    """Pure calculations over supplied snapshots; no feed, broker, socket or order access."""
    from backend.scandle_engine import (
        evaluate_entry_triggers, risk_levels, market_verdict, next_candle_probability,
    )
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
        "entry": triggers,
        "risk": risk,
        "market_verdict": verdict,
        "next_5m_probability": probability,
        "order_execution": False,
    }
