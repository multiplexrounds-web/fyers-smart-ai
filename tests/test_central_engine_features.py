"""Offline regression tests for Central Engine Breakout Radar and Market Verdict."""
import unittest

from backend.decision_engine import build_decision_context, _breakout_radar_context


def candles(count=35, step=1.0, volume=1000):
    rows = []
    for i in range(count):
        close = 22000 + i * step
        rows.append({
            "time": 1_800_000_000 + i * 300,
            "open": close - 0.5,
            "high": close + 1.0,
            "low": close - 1.0,
            "close": close,
            "volume": volume,
        })
    return rows


class CentralEngineFeatureTests(unittest.TestCase):
    def test_radar_exposes_levels_and_reason_when_volume_unavailable(self):
        rows = candles(volume=0)
        result = _breakout_radar_context(rows)
        self.assertEqual(result["status"], "scanning")
        self.assertIsNotNone(result["support"])
        self.assertIsNotNone(result["resistance"])
        self.assertIsNone(result["average_volume"])
        self.assertIn("volume is unavailable", result["reason"].lower())
        self.assertTrue(all(signal["status"] == "SCANNING" for signal in result["signals"]))

    def test_radar_does_not_confirm_from_only_one_candle(self):
        result = _breakout_radar_context(candles()[:21])
        self.assertEqual(result["status"], "pending")
        self.assertIn("22 verified", result["reason"])

    def test_market_verdict_uses_real_15m_snapshot(self):
        five = candles(35, step=1.0)
        fifteen = candles(35, step=2.0)
        options = [
            {"option_type": "CE", "oi_change": 100},
            {"option_type": "PE", "oi_change": 200},
        ]
        result = build_decision_context(
            indicators={"vwap": five[-1]["close"] - 5},
            market_bias="BULLISH",
            risk_score=20,
            option_pcr=1.1,
            tool_inputs={
                "last_close": five[-1]["close"],
                "breakout_candles": five,
                "candles_5m": five,
                "candles_15m": fifteen,
                "option_chain_rows": options,
            },
        )
        verdict = result["tool_contexts"]["ai_market_verdict"]
        self.assertEqual(verdict["status"], "ready", verdict)
        self.assertNotEqual(verdict["pillars"]["mtf"]["label"], "PENDING")

    def test_market_verdict_stays_pending_without_real_15m_snapshot(self):
        five = candles(35, step=1.0)
        options = [
            {"option_type": "CE", "oi_change": 100},
            {"option_type": "PE", "oi_change": 200},
        ]
        result = build_decision_context(
            indicators={"vwap": five[-1]["close"] - 5},
            market_bias="BULLISH",
            risk_score=20,
            option_pcr=1.1,
            tool_inputs={
                "last_close": five[-1]["close"],
                "breakout_candles": five,
                "candles_5m": five,
                "option_chain_rows": options,
            },
        )
        verdict = result["tool_contexts"]["ai_market_verdict"]
        self.assertEqual(verdict["status"], "pending")
        self.assertEqual(verdict["pillars"]["mtf"]["label"], "PENDING")


if __name__ == "__main__":
    unittest.main()
