import asyncio
import json
import logging
import threading
from typing import Callable, Optional, Tuple

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

logger = logging.getLogger(__name__)

SYMBOLS = [
    "NSE:NIFTY50-INDEX",
    "NSE:NIFTYBANK-INDEX",
    "NSE:FINNIFTY-INDEX",
    "BSE:SENSEX-INDEX",
]
ALLOWED_SYMBOLS = set(SYMBOLS)


class FyersStreamHub:
    """One read-only FYERS market-data stream shared with connected app clients."""

    def __init__(self):
        self.clients = set()
        self.loop = None
        self.socket = None
        self.starting = False
        self.lock = threading.Lock()
        self.symbols = set(SYMBOLS)

    def update_symbols(self, requested):
        # NIFTY 50 is mandatory; only the known index symbols are accepted.
        if not isinstance(requested, list):
            return
        next_symbols = {item for item in requested if isinstance(item, str) and item in ALLOWED_SYMBOLS}
        next_symbols.add("NSE:NIFTY50-INDEX")
        with self.lock:
            previous = set(self.symbols)
            self.symbols = next_symbols
            current_socket = self.socket
        if current_socket is None:
            return
        removed = sorted(previous - next_symbols)
        added = sorted(next_symbols - previous)
        try:
            if removed:
                unsubscribe = getattr(current_socket, "unsubscribe", None)
                if callable(unsubscribe):
                    unsubscribe(symbols=removed, data_type="SymbolUpdate")
            if added:
                subscribe = getattr(current_socket, "subscribe", None)
                if callable(subscribe):
                    subscribe(symbols=added, data_type="SymbolUpdate")
            self.publish_from_thread({"type": "status", "status": "subscriptions_updated", "symbols": sorted(next_symbols)})
        except Exception:
            logger.exception("FYERS WebSocket subscription update failed")
            self.publish_from_thread({"type": "status", "status": "stream_error"})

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
        with self.lock:
            if self.starting or self.socket is not None:
                return
            self.starting = True

        def run():
            socket_ref = {}
            try:
                from fyers_apiv3.FyersWebsocket import data_ws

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
                    # Use the socket captured by this connection, not the mutable
                    # hub reference: the hub reference may be cleared during shutdown.
                    current_socket = socket_ref.get("socket")
                    subscribe = getattr(current_socket, "subscribe", None)
                    if not callable(subscribe):
                        logger.warning("FYERS WebSocket connected callback has no active subscribe method")
                        self.publish_from_thread({"type": "status", "status": "stream_error"})
                        return

                    try:
                        self.publish_from_thread({"type": "status", "status": "connected"})
                        with self.lock:
                            active_symbols = sorted(self.symbols)
                        subscribe(symbols=active_symbols, data_type="SymbolUpdate")
                        current_socket.keep_running()
                    except Exception:
                        logger.exception("FYERS WebSocket subscribe/keep_running failed")
                        self.publish_from_thread({"type": "status", "status": "stream_error"})

                def on_close(message):
                    logger.warning("FYERS WebSocket closed: %r", message)
                    self.publish_from_thread({"type": "status", "status": "disconnected"})

                def on_error(message):
                    logger.error("FYERS WebSocket error: %r", message)
                    self.publish_from_thread({"type": "status", "status": "stream_error"})

                socket = data_ws.FyersDataSocket(
                    access_token=f"{app_id}:{access_token}",
                    log_path="",
                    litemode=False,
                    write_to_file=False,
                    reconnect=True,
                    on_connect=on_connect,
                    on_close=on_close,
                    on_error=on_error,
                    on_message=on_message,
                )
                socket_ref["socket"] = socket
                with self.lock:
                    self.socket = socket
                socket.connect()
            except Exception:
                logger.exception("FYERS market stream startup failed")
                self.publish_from_thread({"type": "status", "status": "unavailable"})
            finally:
                with self.lock:
                    self.socket = None
                    self.starting = False

        threading.Thread(target=run, name="fyers-market-stream", daemon=True).start()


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
                raw_message = await websocket.receive_text()
                try:
                    command = json.loads(raw_message)
                except (TypeError, ValueError):
                    continue
                if isinstance(command, dict) and command.get("type") == "subscription_update":
                    hub.update_symbols(command.get("symbols"))
        except WebSocketDisconnect:
            hub.clients.discard(websocket)
        except Exception:
            hub.clients.discard(websocket)

    return router
