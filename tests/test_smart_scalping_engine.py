"""Offline unit tests for the read-only Smart Scalping decision engine."""
import unittest

from backend.smart_scalping_engine import _number, _wait, build_smart_scalping_decision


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

    def test_reentry_state_is_optional_and_does_not_enable_orders(self):
        result = build_smart_scalping_decision({"reentry_state": {"target_hit": True}})
        self.assertEqual(result["signal"], "WAIT")
        self.assertFalse(result["order_execution"])


if __name__ == "__main__":
    unittest.main()
