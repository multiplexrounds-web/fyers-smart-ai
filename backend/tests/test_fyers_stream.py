import sys
import types
import unittest
from unittest.mock import patch

from backend import fyers_stream


class InlineThread:
    """Run the worker synchronously so socket callbacks are deterministic."""

    def __init__(self, target, name=None, daemon=None):
        self.target = target

    def start(self):
        self.target()


class FakeSocket:
    def __init__(self, **kwargs):
        self.kwargs = kwargs
        self.subscriptions = []
        self.keep_running_calls = 0

    def connect(self):
        self.kwargs["on_connect"]()

    def subscribe(self, **kwargs):
        self.subscriptions.append(kwargs)

    def keep_running(self):
        self.keep_running_calls += 1


class FyersStreamHubTests(unittest.TestCase):
    def setUp(self):
        self.hub = fyers_stream.FyersStreamHub()
        self.statuses = []
        self.hub.publish_from_thread = lambda payload: self.statuses.append(payload)

    def install_fake_sdk(self, socket_factory):
        data_ws = types.ModuleType("fyers_apiv3.FyersWebsocket.data_ws")
        data_ws.FyersDataSocket = socket_factory

        websocket_package = types.ModuleType("fyers_apiv3.FyersWebsocket")
        websocket_package.data_ws = data_ws

        sdk_package = types.ModuleType("fyers_apiv3")
        sdk_package.FyersWebsocket = websocket_package

        return patch.dict(
            sys.modules,
            {
                "fyers_apiv3": sdk_package,
                "fyers_apiv3.FyersWebsocket": websocket_package,
                "fyers_apiv3.FyersWebsocket.data_ws": data_ws,
            },
        )

    def run_start(self, socket_factory):
        with self.install_fake_sdk(socket_factory), patch.object(
            fyers_stream.threading, "Thread", InlineThread
        ):
            self.hub.start("app-id", "access-token")

    def test_connect_subscribes_original_symbols_and_starts_socket(self):
        created = []

        def factory(**kwargs):
            socket = FakeSocket(**kwargs)
            created.append(socket)
            return socket

        self.run_start(factory)

        self.assertEqual(len(created), 1)
        socket = created[0]
        self.assertEqual(
            socket.subscriptions,
            [{"symbols": fyers_stream.SYMBOLS, "data_type": "SymbolUpdate"}],
        )
        self.assertEqual(socket.keep_running_calls, 1)
        self.assertIn(
            {"type": "status", "status": "connected"},
            self.statuses,
        )
        self.assertIsNone(self.hub.socket)
        self.assertFalse(self.hub.starting)

    def test_missing_subscribe_method_reports_stream_error_without_crashing(self):
        class SocketWithoutSubscribe:
            def __init__(self, **kwargs):
                self.kwargs = kwargs

            def connect(self):
                self.kwargs["on_connect"]()

        self.run_start(SocketWithoutSubscribe)

        self.assertIn(
            {"type": "status", "status": "stream_error"},
            self.statuses,
        )
        self.assertFalse(self.hub.starting)

    def test_subscribe_exception_is_caught_and_reported(self):
        class SocketWithFailingSubscribe(FakeSocket):
            def subscribe(self, **kwargs):
                raise RuntimeError("simulated subscribe failure")

        self.run_start(SocketWithFailingSubscribe)

        self.assertIn(
            {"type": "status", "status": "stream_error"},
            self.statuses,
        )
        self.assertFalse(self.hub.starting)

    def test_socket_callbacks_use_their_own_socket_reference(self):
        created = []

        def factory(**kwargs):
            socket = FakeSocket(**kwargs)
            created.append(socket)
            return socket

        self.run_start(factory)
        socket = created[0]

        # The hub reference is cleared after connect() returns. A later callback
        # must still use the socket captured for this connection, not self.socket.
        socket.kwargs["on_connect"]()

        self.assertEqual(socket.subscriptions[-1]["symbols"], fyers_stream.SYMBOLS)
        self.assertEqual(socket.keep_running_calls, 2)


if __name__ == "__main__":
    unittest.main()
