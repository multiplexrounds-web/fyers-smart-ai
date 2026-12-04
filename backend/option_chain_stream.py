import asyncio
import json
import logging
import threading
from typing import Callable, Optional, Tuple

from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from fyers_apiv3 import fyersModel

logger = logging.getLogger(__name__)

ALLOWED_UNDERLYINGS = {
    "NSE:NIFTY50-INDEX",
    "NSE:NIFTYBANK-INDEX",
    "NSE:FINNIFTY-INDEX",
    "BSE:SENSEX-INDEX",
}


def _option_contract_symbols(app_id: str, access_token: str, underlying: str):
    """Fetch the current read-only contract list for the requested underlying."""
    client = fyersModel.FyersModel(
        client_id=app_id,
        token=access_token,
        log_path="",
    )
    response = client.optionchain(data={
        "symbol": underlying,
        "strikecount": 20,
        "timestamp": "",
    })
    if not isinstance(response, dict) or response.get("s") != "ok":
        raise RuntimeError("FYERS option-chain contract lookup failed")
    payload = response.get("data") or {}
    rows = payload.get("optionsChain") or payload.get("options_chain") or []
    symbols = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        option_type = str(row.get("option_type") or row.get("optionType") or "").upper()
        contract_symbol = row.get("symbol")
        if option_type in {"CE", "PE"} and isinstance(contract_symbol, str) and contract_symbol:
            symbols.append(contract_symbol)
    return sorted(set(symbols))


def create_option_stream_router(
    token_provider: Callable[[], Tuple[Optional[str], Optional[str]]],
):
    """Independent read-only option-contract stream; does not use the index stream."""
    router = APIRouter()

    @router.websocket("/ws/options")
    async def options_stream(websocket: WebSocket):
        await websocket.accept()
        socket = None
        worker = None
        try:
            request = await asyncio.wait_for(websocket.receive_json(), timeout=15)
            underlying = str((request or {}).get("symbol") or "")
            if underlying not in ALLOWED_UNDERLYINGS:
                await websocket.send_json({"type": "status", "status": "invalid_symbol"})
                await websocket.close(code=4400, reason="Unsupported option-chain underlying")
                return

            app_id, access_token = token_provider()
            if not app_id or not access_token:
                await websocket.send_json({"type": "status", "status": "unauthorized"})
                await websocket.close(code=4401, reason="FYERS authorization required")
                return

            await websocket.send_json({"type": "status", "status": "subscribing"})
            contracts = await asyncio.to_thread(
                _option_contract_symbols, app_id, access_token, underlying
            )
            if not contracts:
                await websocket.send_json({"type": "status", "status": "no_contracts"})
                await websocket.close(code=1011, reason="No option contracts returned by FYERS")
                return

            loop = asyncio.get_running_loop()
            queue = asyncio.Queue()
            contract_set = set(contracts)

            def publish(payload):
                try:
                    loop.call_soon_threadsafe(queue.put_nowait, payload)
                except RuntimeError:
                    pass

            def on_message(message):
                try:
                    payload = json.loads(message) if isinstance(message, str) else message
                    items = payload if isinstance(payload, list) else [payload]
                    for item in items:
                        if not isinstance(item, dict):
                            continue
                        contract = item.get("symbol")
                        if contract in contract_set:
                            publish({"type": "tick", "data": item})
                except Exception:
                    logger.exception("Independent option stream message parsing failed")
                    publish({"type": "status", "status": "message_error"})

            def on_connect():
                try:
                    socket.subscribe(symbols=contracts, data_type="SymbolUpdate")
                    publish({"type": "status", "status": "connected"})
                    socket.keep_running()
                except Exception:
                    logger.exception("Independent option stream subscription failed")
                    publish({"type": "status", "status": "stream_error"})

            def on_close(message):
                publish({"type": "status", "status": "disconnected"})

            def on_error(message):
                logger.error("FYERS option WebSocket error: %r", message)
                publish({"type": "status", "status": "stream_error"})

            from fyers_apiv3.FyersWebsocket import data_ws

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
            worker = threading.Thread(
                target=socket.connect,
                name="fyers-option-contract-stream",
                daemon=True,
            )
            worker.start()
            await websocket.send_json({
                "type": "status",
                "status": "subscribed",
                "underlying": underlying,
                "contracts": len(contracts),
            })

            while True:
                payload = await queue.get()
                await websocket.send_json(payload)

        except WebSocketDisconnect:
            pass
        except asyncio.TimeoutError:
            try:
                await websocket.close(code=4408, reason="Option stream subscription timed out")
            except Exception:
                pass
        except Exception:
            logger.exception("Independent option stream failed")
            try:
                await websocket.send_json({"type": "status", "status": "unavailable"})
                await websocket.close(code=1011, reason="Option stream unavailable")
            except Exception:
                pass
        finally:
            if socket is not None:
                try:
                    socket.close_connection()
                except Exception:
                    pass

    return router
