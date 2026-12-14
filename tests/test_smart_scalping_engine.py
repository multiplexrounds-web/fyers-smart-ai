"""Offline synthetic-data tests for the read-only Smart Scalping engine."""
import time
import unittest

from backend.smart_scalping_engine import _number, _wait, build_smart_scalping_decision


def make_candles(count, interval_seconds, start_price, step, wide_range=False, breakout=False):
    now = int(time.time())
    rows = []
    closes = [start_price + step * i for i in range(count)]
    for i, close in enumerate(closes):
        open_price = close - max(0.1, abs(step) * 0.35)
        high = close + (7.0 if wide_range else 0.5)
        low = close - (7.0 if wide_range else 0.5)
        if breakout and i == count - 1:
            previous_close = closes[i - 1]
            open_price = previous_close + 0.1
            close = previous_close + 1.0
            high = close + 0.5
            # The rising 9 EMA lies within this candle's range.
            low = close - 2.5
        rows.append({
            "time": now - (count - 1 - i) * interval_seconds,
            "open": round(open_price, 2),
            "high": round(high, 2),
            "low": round(low, 2),
            "close": round(close, 2),
            "volume": 1500 if breakout and i == count - 1 else 1000,
        })
    return rows


def valid_payload():
    one = make_candles(55, 60, 20000, 0.5, breakout=True)
    three = make_candles(55, 180, 20000, 2.5, wide_range=True)
    return {
        "timeframes": {"1": one, "3": three},
        "market_bias": "BULLISH",
        "risk_score": 20,
        "spot": 20000,
        "option_chain_age_seconds": 5,
        "option_chain": {
            "status": "live",
            "options_chain": [
                {"option_type": "CE", "strike_price": 20000, "ltp": 100,
                 "oi": 50000, "oi_change": 1000, "volume": 10000,
                 "iv": 15, "delta": 0.55, "gamma": 0.02, "theta": -4, "vega": 8},
                {"option_type": "PE", "strike_price": 20000, "ltp": 95,
                 "oi": 40000, "oi_change": 200, "volume": 8000,
                 "iv": 15, "delta": -0.45, "gamma": 0.02, "theta": -4, "vega": 8},
            ],
        },
    }


class SmartScalpingSafetyTests(unittest.TestCase):
    def test_number_rejects_nan_and_infinity(self):
        self.assertIsNone(_number("nan"))
        self.assertIsNone(_number("inf"))
        self.assertEqual(_number("12.5"), 12.5)

    def test_wait_response_is_read_only(self):
        result = _wait(["test reason"], {})
        self.assertEqual(result["signal"], "WAIT")
        self.assertFalse(result["order_execution"])
        self.assertTrue(result["mode_read_only"])
        self.assertIn("test reason", result["reasons"])

    def test_missing_timeframes_returns_wait_without_market_access(self):
        result = build_smart_scalping_decision({})
        self.assertEqual(result["signal"], "WAIT")
        self.assertFalse(result["order_execution"])
        self.assertTrue(any("fewer than 55 candles" in reason for reason in result["reasons"]))

    def test_malformed_payload_is_safe(self):
        result = build_smart_scalping_decision(None)
        self.assertEqual(result["signal"], "WAIT")
        self.assertFalse(result["order_execution"])

    def test_synthetic_bullish_setup_produces_read_only_guidance(self):
        result = build_smart_scalping_decision(valid_payload())
        self.assertEqual(result["signal"], "BUY CE", result["reasons"])
        self.assertEqual(result["entry"], 100)
        self.assertEqual(result["stop_loss"], 91)
        self.assertEqual(result["target_1"], 120)
        self.assertEqual(result["target_2"], 130)
        self.assertEqual(result["target_1_quantity_percent"], 70)
        self.assertEqual(result["target_2_quantity_percent"], 30)
        self.assertFalse(result["order_execution"])
        self.assertEqual(result["booking_guidance"]["execution"],
                         "READ_ONLY_GUIDANCE_NO_ORDERS_OR_AUTOMATIC_BOOKING")

    def test_missing_optional_greeks_do_not_block_best_pick_or_directional_candidate(self):
        payload = valid_payload()
        payload["option_chain"]["options_chain"][0].pop("delta")
        payload["option_chain"]["options_chain"][0].pop("gamma")
        result = build_smart_scalping_decision(payload)
        self.assertEqual(result["best_picks"]["CE"]["status"], "ready")
        self.assertEqual(result["best_picks"]["CE"]["greeks_status"], "partial")
        self.assertIsNone(result["best_picks"]["CE"]["contract"]["delta"])
        self.assertIsNone(result["best_picks"]["CE"]["contract"]["gamma"])
        self.assertEqual(result["signal"], "BUY CE", result["reasons"])
        self.assertFalse(result["order_execution"])

    def test_missing_oi_change_keeps_best_pick_but_blocks_directional_confirmation(self):
        payload = valid_payload()
        payload["option_chain"]["options_chain"][0].pop("oi_change")
        payload["option_chain"]["options_chain"][1].pop("oi_change")
        result = build_smart_scalping_decision(payload)
        self.assertEqual(result["best_picks"]["CE"]["status"], "ready")
        self.assertEqual(result["best_picks"]["PE"]["status"], "ready")
        self.assertEqual(result["signal"], "WAIT")
        self.assertTrue(any("OI-change values are unavailable" in reason for reason in result["reasons"]))
        self.assertFalse(result["order_execution"])

    def test_zero_oi_change_does_not_block_best_pick(self):
        payload = valid_payload()
        payload["option_chain"]["options_chain"][0]["oi_change"] = 0
        result = build_smart_scalping_decision(payload)
        self.assertEqual(result["best_picks"]["CE"]["status"], "ready")
        self.assertEqual(result["best_picks"]["CE"]["contract"]["oi_change"], 0)
        self.assertFalse(result["order_execution"])

    def test_both_ce_and_pe_best_picks_are_returned_independently(self):
        result = build_smart_scalping_decision(valid_payload())
        self.assertEqual(result["best_picks"]["CE"]["status"], "ready")
        self.assertEqual(result["best_picks"]["PE"]["status"], "ready")
        self.assertEqual(result["best_picks"]["CE"]["contract"]["option_type"], "CE")
        self.assertEqual(result["best_picks"]["PE"]["contract"]["option_type"], "PE")
        self.assertFalse(result["order_execution"])

    def test_missing_greeks_blocks_only_that_side_best_pick(self):
        payload = valid_payload()
        payload["option_chain"]["options_chain"][1].pop("vega")
        result = build_smart_scalping_decision(payload)
        self.assertEqual(result["best_picks"]["CE"]["status"], "ready")
        self.assertEqual(result["best_picks"]["PE"]["status"], "ready")
        self.assertEqual(result["best_picks"]["PE"]["greeks_status"], "partial")
        self.assertIn("vega", result["best_picks"]["PE"]["missing_greeks"])
        self.assertIsNone(result["best_picks"]["PE"]["contract"]["vega"])

    def test_high_risk_blocks_synthetic_setup(self):
        payload = valid_payload()
        payload["risk_score"] = 70
        result = build_smart_scalping_decision(payload)
        self.assertEqual(result["signal"], "WAIT")
        self.assertTrue(any("65 or above" in reason for reason in result["reasons"]))

    def test_reentry_cooldown_blocks_before_two_completed_candles(self):
        payload = valid_payload()
        payload["reentry_state"] = {
            "target_hit": True, "completed_1m_candles_since_target": 1
        }
        result = build_smart_scalping_decision(payload)
        self.assertEqual(result["signal"], "WAIT")
        self.assertTrue(any("cooldown active" in reason for reason in result["reasons"]))

    def test_reentry_requires_fresh_ema_pullback_after_cooldown(self):
        payload = valid_payload()
        payload["reentry_state"] = {
            "target_hit": True, "completed_1m_candles_since_target": 2
        }
        result = build_smart_scalping_decision(payload)
        self.assertEqual(result["signal"], "BUY CE", result["reasons"])
        self.assertEqual(result["reentry_cooldown_enforcement"], "ENFORCED_FROM_CALLER_STATE")
        self.assertFalse(result["order_execution"])


if __name__ == "__main__":
    unittest.main()
