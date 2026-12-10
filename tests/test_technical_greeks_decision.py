import unittest
from datetime import datetime, timezone

from backend.technical_greeks_decision import evaluate_technical_greeks


class TechnicalGreeksDecisionTests(unittest.TestCase):
    def test_outside_market_window_returns_wait(self):
        result = evaluate_technical_greeks(now=datetime(2026, 12, 10, 3, 0, tzinfo=timezone.utc))
        self.assertEqual(result["signal"], "WAIT")
        self.assertEqual(result["market_bias"], "PENDING")
        self.assertFalse(result["order_execution"])

    def test_missing_snapshots_returns_wait(self):
        now = datetime(2026, 12, 10, 5, 0, tzinfo=timezone.utc)
        result = evaluate_technical_greeks({}, {}, now=now)
        self.assertEqual(result["signal"], "WAIT")
        self.assertIn("1m entry and 3m trend", result["reason"])

    def test_missing_provider_timestamps_never_synthesizes_freshness(self):
        now = datetime(2026, 12, 10, 5, 0, tzinfo=timezone.utc)
        result = evaluate_technical_greeks({}, {"timeframes": {"1": [], "3": []}}, now=now)
        self.assertEqual(result["signal"], "WAIT")
        self.assertEqual(result["market_bias"], "PENDING")

    def test_order_execution_is_always_disabled(self):
        result = evaluate_technical_greeks(now=datetime(2026, 12, 10, 3, 0, tzinfo=timezone.utc))
        self.assertIs(result["order_execution"], False)


if __name__ == "__main__":
    unittest.main()
