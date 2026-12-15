import asyncio
import json
import logging
import threading
import time
from typing import Callable, Optional, Tuple

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

logger = logging.getLogger(__name__)

SYMBOLS = [
    "NSE:NIFTY50-INDEX",
    "NSE:NIFTYBANK-INDEX",
    "NSE:FINNIFTY-INDEX",
    "BSE:SENSEX-INDEX",
]


class FyersStreamHub:
    """One read-only FYERS market-data stream shared with connected app clients."""

    def __init__(self):
        self.clients = set()
        self.loop = None
        self.socket = None
        self.starting = False
        self.lock = threading.Lock()

    async def broadcast(self, payload):
        stale = []
        for client in list(self.clients):
            try:
                await client.send_json(payload)
            except Exception:
                stale.append(client)
        for client in stale:
            self.clients.discard(client)

    def publish_from_thread(self, payload):
        loop = self.loop
        if loop and loop.is_running():
            asyncio.run_coroutine_threadsafe(self.broadcast(payload), loop)

    def start(self, app_id: str, access_token: str):
        # Keep exactly one manager thread active for this process. The manager
        # owns every FYERS socket attempt and is the only place that retries.
        with self.lock:
            if self.starting:
                return
            self.starting = True

        def run():
            retry_delay = 2
            try:
                from fyers_apiv3.FyersWebsocket import data_ws

                while True:
                    socket_ref = {}
                    connected_at = []
                    connection_ended = threading.Event()

                    def on_message(message):
                        try:
                            payload = message
                            if isinstance(message, str):
                                payload = json.loads(message)
                            items = payload if isinstance(payload, list) else [payload]
                            for item in items:
                                if isinstance(item, dict) and item.get("symbol"):
                                    self.publish_from_thread({"type": "tick", "data": item})
                        except Exception:
                            logger.exception("FYERS WebSocket message handling failed")
                            self.publish_from_thread({"type": "status", "status": "message_error"})

                    def on_connect():
                        current_socket = socket_ref.get("socket")
                        if current_socket is None:
                            logger.error("FYERS WebSocket connected without a socket reference")
                            connection_ended.set()
                            return

                        # The SDK invokes its public connect callback after a
                        # short delay; verify the underlying socket is actually
                        # open before reporting connected or subscribing.
                        deadline = time.monotonic() + 15
                        try:
                            while (
                                not current_socket.is_connected()
                                and time.monotonic() < deadline
                                and not connection_ended.is_set()
                            ):
                                time.sleep(0.2)

                            if connection_ended.is_set():
                                return
                            if not current_socket.is_connected():
                                logger.warning("FYERS SDK callback fired before the data socket became connected")
                                self.publish_from_thread({"type": "status", "status": "stream_error"})
                                connection_ended.set()
                                return

                            connected_at.append(time.monotonic())
                            self.publish_from_thread({"type": "status", "status": "connected"})
                            current_socket.subscribe(symbols=SYMBOLS, data_type="SymbolUpdate")
                        except Exception:
                            logger.exception("FYERS WebSocket subscribe failed")
                            self.publish_from_thread({"type": "status", "status": "stream_error"})
                            connection_ended.set()

                    def on_close(message):
                        logger.warning("FYERS WebSocket closed: %r", message)
                        self.publish_from_thread({"type": "status", "status": "disconnected"})
                        connection_ended.set()

                    def on_error(message):
                        logger.error("FYERS WebSocket error: %r", message)
                        self.publish_from_thread({"type": "status", "status": "stream_error"})
                        connection_ended.set()

                    current_socket = None
                    try:
                        current_socket = data_ws.FyersDataSocket(
                            access_token=f"{app_id}:{access_token}",
                            log_path="",
                            litemode=False,
                            write_to_file=False,
                            reconnect=False,
                            on_connect=on_connect,
                            on_close=on_close,
                            on_error=on_error,
                            on_message=on_message,
                        )
                        socket_ref["socket"] = current_socket
                        with self.lock:
                            self.socket = current_socket
                        logger.info("Starting single managed FYERS market WebSocket connection")
                        current_socket.connect()

                        # connect() returns after scheduling the SDK socket
                        # thread. Keep this manager alive until that socket
                        # reports an error/close, so it cannot clear the live
                        # socket reference or start a duplicate connection.
                        while not connection_ended.wait(timeout=5):
                            try:
                                if not current_socket.is_connected():
                                    logger.warning("FYERS data socket is no longer connected; restarting stream")
                                    connection_ended.set()
                            except Exception:
                                logger.exception("FYERS data socket health check failed")
                                connection_ended.set()
                    except Exception:
                        logger.exception("FYERS market WebSocket connection attempt failed")
                        self.publish_from_thread({"type": "status", "status": "stream_error"})
                    finally:
                        with self.lock:
                            if self.socket is current_socket:
                                self.socket = None

                    # A connection that stayed up for a while gets a fresh,
                    # short retry delay. Otherwise use bounded exponential backoff.
                    if connected_at and time.monotonic() - connected_at[0] >= 30:
                        retry_delay = 2
                    logger.warning("FYERS WebSocket reconnect scheduled in %s seconds", retry_delay)
                    time.sleep(retry_delay)
                    retry_delay = min(retry_delay * 2, 30)
            except Exception:
                logger.exception("FYERS market stream manager stopped unexpectedly")
                self.publish_from_thread({"type": "status", "status": "unavailable"})
            finally:
                with self.lock:
                    self.socket = None
                    self.starting = False

        threading.Thread(target=run, name="fyers-market-stream-manager", daemon=True).start()


def create_stream_router(token_provider: Callable[[], Tuple[Optional[str], Optional[str]]]):
    router = APIRouter()
    hub = FyersStreamHub()

    @router.websocket("/ws/market")
    async def market_stream(websocket: WebSocket):
        app_id, access_token = token_provider()
        if not app_id or not access_token:
            await websocket.close(code=4401, reason="FYERS authorization required")
            return

        await websocket.accept()
        hub.loop = asyncio.get_running_loop()
        hub.clients.add(websocket)
        await websocket.send_json({"type": "status", "status": "connecting"})
        hub.start(app_id, access_token)

        try:
            while True:
                await websocket.receive_text()
        except WebSocketDisconnect:
            hub.clients.discard(websocket)
        except Exception:
            hub.clients.discard(websocket)

    return router
