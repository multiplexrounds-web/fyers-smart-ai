"""Offline tests for pure SCandle Engine calculations; no network or broker access."""
import unittest
from backend.scandle_engine import market_verdict, risk_levels, next_candle_probability, evaluate_entry_triggers


class SCandleEngineTests(unittest.TestCase):
    def test_missing_breadth_is_not_scored(self):
        result = market_verdict({
            "price_trend": {"above_vwap": True, "ema9_above_ema21": True, "supertrend": "BULLISH"},
            "option_chain": {"pcr": 1.3, "atm_call_unwinding": True, "atm_put_unwinding": False},
            "momentum": {"rsi14": 65, "rvol": 1.4},
        })
        self.assertEqual(result["score"], 85)
        self.assertEqual(result["available_points"], 85)
        self.assertEqual(result["components"]["breadth"], "DATA UNAVAILABLE")

    def test_index_risk_levels_and_targets(self):
        result = risk_levels(22000, 14)
        self.assertEqual(result["stop_loss_points"], 11.9)
        self.assertEqual(result["long"]["target_1"], 22020)
        self.assertEqual(result["long"]["target_2"], 22030)
        self.assertEqual(result["target_1_quantity_percent"], 70)
        self.assertEqual(result["target_2_quantity_percent"], 30)

    def test_invalid_candle_does_not_make_probability(self):
        result = next_candle_probability({"open": 10, "high": 10, "low": 10, "close": 10}, [], {})
        self.assertEqual(result["status"], "DATA UNAVAILABLE")

    def test_missing_inputs_are_pending_for_entry(self):
        result = evaluate_entry_triggers([], [], None)
        self.assertEqual(result["status"], "DATA_UNAVAILABLE")
        self.assertEqual(result["triggers"], [])


if __name__ == "__main__":
    unittest.main()
