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
    """Delegate SCandle calculations to Central AI Engine over supplied snapshots only."""
    from backend.decision_engine import build_scandle_decision
    return build_scandle_decision(payload)
