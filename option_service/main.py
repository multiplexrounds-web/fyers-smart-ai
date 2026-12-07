"""Standalone FYERS option-chain streaming service.

Run as a separate OS process/service. This intentionally does not import the
main Vgrow backend or its FyersDataSocket instance.
"""
import asyncio
import json
import logging
import os
import secrets
import threading
import time
from typing import Optional

from fastapi import FastAPI, HTTPException, Query, WebSocket, WebSocketDisconnect
from fastapi.responses import HTMLResponse, RedirectResponse
from fyers_apiv3 import fyersModel
from fyers_apiv3.FyersWebsocket import data_ws

logging.basicConfig(level=os.getenv("LOG_LEVEL", "INFO"))
logger = logging.getLogger("option-service")

app = FastAPI(title="Vgrow Independent Option Chain Service", docs_url=None, redoc_url=None)

ALLOWED_UNDERLYINGS = {
    "NSE:NIFTY50-INDEX",
    "NSE:NIFTYBANK-INDEX",
    "NSE:FINNIFTY-INDEX",
    "BSE:SENSEX-INDEX",
}

_oauth_state: Optional[str] = None
_oauth_state_created_at: Optional[float] = None
_access_token: Optional[str] = None
_token_created_at: Optional[float] = None

# Render persistent disks should be mounted at /var/data. The path can be
# overridden for other deployment environments. The token remains read-only.
_TOKEN_FILE = os.getenv("OPTIONS_FYERS_TOKEN_FILE", "/var/data/fyers_option_token.json")


def _save_access_token(token: str, created_at: float) -> None:
    """Persist the independent Option Chain OAuth token across service restarts."""
    directory = os.path.dirname(_TOKEN_FILE) or "."
    os.makedirs(directory, exist_ok=True)
    temporary_file = _TOKEN_FILE + ".tmp"
    with open(temporary_file, "w", encoding="utf-8") as handle:
        json.dump({"access_token": token, "created_at": created_at}, handle)
    try:
        os.chmod(temporary_file, 0o600)
    except OSError:
        logger.warning("Could not restrict Option Chain token-file permissions")
    os.replace(temporary_file, _TOKEN_FILE)


def _load_access_token() -> None:
    """Restore a previously authorized token from the persistent service disk."""
    global _access_token, _token_created_at
    try:
        with open(_TOKEN_FILE, "r", encoding="utf-8") as handle:
            saved = json.load(handle)
        token = saved.get("access_token")
        created_at = saved.get("created_at")
        if isinstance(token, str) and token and isinstance(created_at, (int, float)):
            _access_token = token
            _token_created_at = float(created_at)
            logger.info("Restored independent Option Chain token from persistent storage")
    except FileNotFoundError:
        logger.info("No saved Option Chain token found; authorize through /fyers/login")
    except Exception:
        logger.exception("Could not restore saved Option Chain token")


@app.on_event("startup")
def restore_option_chain_authorization():
    _load_access_token()


def _settings():
    app_id = os.getenv("OPTIONS_FYERS_APP_ID", "").strip()
    secret = os.getenv("OPTIONS_FYERS_SECRET_KEY", "").strip()
    redirect_uri = os.getenv("OPTIONS_FYERS_REDIRECT_URI", "").strip()
    if not app_id or not secret or not redirect_uri:
        raise HTTPException(
            status_code=503,
            detail="Set OPTIONS_FYERS_APP_ID, OPTIONS_FYERS_SECRET_KEY and OPTIONS_FYERS_REDIRECT_URI.",
        )
    return app_id, secret, redirect_uri


@app.get("/")
def home():
    return {
        "service": "VGROW_INDEPENDENT_OPTION_CHAIN",
        "status": "running",
        "mode": "READ ONLY",
        "order_execution": False,
    }


@app.get("/health")
def health():
    return {"status": "ok", "service": "independent-option-chain"}


@app.get("/fyers/status")
def fyers_status():
    return {
        "configured": bool(
            os.getenv("OPTIONS_FYERS_APP_ID")
            and os.getenv("OPTIONS_FYERS_SECRET_KEY")
            and os.getenv("OPTIONS_FYERS_REDIRECT_URI")
        ),
        "authorized": bool(_access_token),
        "mode": "READ ONLY",
        "order_execution": False,
    }


@app.get("/fyers/login")
def fyers_login():
    global _oauth_state, _oauth_state_created_at
    app_id, _secret, redirect_uri = _settings()
    _oauth_state = secrets.token_urlsafe(32)
    _oauth_state_created_at = time.time()
    session = fyersModel.SessionModel(
        client_id=app_id,
        redirect_uri=redirect_uri,
        response_type="code",
        state=_oauth_state,
        scope="",
        nonce="",
    )
    return RedirectResponse(session.generate_authcode(), status_code=302)


@app.get("/fyers/callback", response_class=HTMLResponse)
def fyers_callback(
    auth_code: Optional[str] = Query(default=None),
    state: Optional[str] = Query(default=None),
    error: Optional[str] = Query(default=None),
):
    global _oauth_state, _oauth_state_created_at, _access_token, _token_created_at
    if error:
        _oauth_state = None
        _oauth_state_created_at = None
        return HTMLResponse("<h2>Option Chain authorization was not completed.</h2>", status_code=400)
    if not auth_code:
        return HTMLResponse("<h2>Vgrow Option Chain callback is ready.</h2>")
    if (
        not state or not _oauth_state or not _oauth_state_created_at
        or not secrets.compare_digest(state, _oauth_state)
        or time.time() - _oauth_state_created_at > 600
    ):
        _oauth_state = None
        _oauth_state_created_at = None
        raise HTTPException(status_code=400, detail="Invalid or expired OAuth state.")
    app_id, secret, _redirect_uri = _settings()
    try:
        session = fyersModel.SessionModel(
            client_id=app_id,
            secret_key=secret,
            grant_type="authorization_code",
        )
        session.set_token(auth_code)
        response = session.generate_token()
        token = response.get("access_token") if isinstance(response, dict) else None
        if not token:
            raise RuntimeError("No access token returned")
        _access_token = token
        _token_created_at = time.time()
        try:
            _save_access_token(_access_token, _token_created_at)
        except Exception:
            # Keep this session authorized, but make persistence failure visible.
            logger.exception("Could not persist independent Option Chain token; configure a Render persistent disk at /var/data")
    except Exception:
        logger.exception("Option Chain OAuth token exchange failed")
        _oauth_state = None
        _oauth_state_created_at = None
        raise HTTPException(status_code=502, detail="FYERS authorization failed. Check this service's app settings.")
    _oauth_state = None
    _oauth_state_created_at = None
    return HTMLResponse(
        "<h2>Vgrow Option Chain authorization successful.</h2>"
        "<p>This separate service is connected in READ-ONLY mode. No orders can be placed.</p>"
        "<p>You may close this page and return to Vgrow.</p>"
    )


def _fetch_contracts(app_id: str, token: str, underlying: str):
    client = fyersModel.FyersModel(client_id=app_id, token=token, log_path="")
    response = client.optionchain(data={"symbol": underlying, "strikecount": 20, "timestamp": ""})
    if not isinstance(response, dict) or response.get("s") != "ok":
        raise RuntimeError("FYERS did not return a valid option chain")
    payload = response.get("data") or {}
    rows = payload.get("optionsChain") or payload.get("options_chain") or []
    symbols = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        kind = str(row.get("option_type") or row.get("optionType") or "").upper()
        symbol = row.get("symbol")
        if kind in {"CE", "PE"} and isinstance(symbol, str) and symbol:
            symbols.append(symbol)
    return sorted(set(symbols))


@app.get("/option-chain")
def option_chain_snapshot(
    symbol: str = Query(default="NSE:NIFTY50-INDEX"),
    strikecount: int = Query(default=20, ge=1, le=20),
):
    """Read-only option-chain snapshot using this service's independent FYERS authorization."""
    if symbol not in ALLOWED_UNDERLYINGS:
        raise HTTPException(status_code=400, detail="Unsupported option-chain underlying.")
    app_id = os.getenv("OPTIONS_FYERS_APP_ID", "").strip()
    token = _access_token
    if not app_id or not token:
        raise HTTPException(status_code=503, detail="Option Chain service is not authorized. Authorize at /fyers/login.")
    try:
        client = fyersModel.FyersModel(client_id=app_id, token=token, log_path="")
        response = client.optionchain(data={
            "symbol": symbol,
            "strikecount": strikecount,
            "timestamp": "",
        })
        if not isinstance(response, dict) or response.get("s") != "ok":
            raise RuntimeError("FYERS option-chain request failed")
        payload = response.get("data") or {}
        raw_chain = payload.get("optionsChain") or payload.get("options_chain") or []
        chain = []
        for item in raw_chain:
            if not isinstance(item, dict):
                continue
            opt_type = str(item.get("option_type") or item.get("optionType") or "").upper()
            if opt_type not in {"CE", "PE"}:
                continue
            try:
                strike = float(item.get("strike_price", item.get("strikePrice")))
            except (TypeError, ValueError):
                continue

            def number(*keys):
                for key in keys:
                    value = item.get(key)
                    if value is not None:
                        try:
                            return float(value)
                        except (TypeError, ValueError):
                            pass
                return None

            chain.append({
                "symbol": item.get("symbol"),
                "option_type": opt_type,
                "strike_price": strike,
                "ltp": number("ltp", "last_price"),
                "oi": number("oi", "open_interest"),
                "oi_change": number("oich", "oi_change", "change_in_oi"),
                "oi_change_percent": number("oipercent", "oi_change_percent"),
                "volume": number("volume", "vol_traded_today"),
                "iv": number("iv", "implied_volatility"),
                "delta": number("delta", "delta_value"),
                "gamma": number("gamma", "gamma_value"),
                "theta": number("theta", "theta_value"),
                "vega": number("vega", "vega_value"),
                "bid": number("bid", "bid_price"),
                "ask": number("ask", "ask_price"),
            })
        expiry_data = payload.get("expiryData") or []
        underlying = payload.get("underlyingValue")
        try:
            underlying = float(underlying) if underlying is not None else None
        except (TypeError, ValueError):
            underlying = None
        if not chain:
            return {
                "status": "empty", "mode": "READ ONLY", "symbol": symbol,
                "underlying_value": underlying, "expiry_data": expiry_data,
                "options_chain": [],
                "message": "FYERS returned no option contracts for this underlying/expiry.",
            }
        calls = [row for row in chain if row["option_type"] == "CE"]
        puts = [row for row in chain if row["option_type"] == "PE"]
        call_oi = sum(row["oi"] or 0 for row in calls)
        put_oi = sum(row["oi"] or 0 for row in puts)
        strikes = sorted({row["strike_price"] for row in chain})

        def pain_at(settlement):
            return sum(max(0.0, settlement-row["strike_price"])*(row["oi"] or 0) for row in calls) + sum(max(0.0, row["strike_price"]-settlement)*(row["oi"] or 0) for row in puts)

        max_pain = min(strikes, key=pain_at) if strikes else None
        return {
            "status": "live", "mode": "READ ONLY", "symbol": symbol,
            "underlying_value": underlying, "expiry_data": expiry_data,
            "options_chain": sorted(chain, key=lambda row: (row["strike_price"], row["option_type"])),
            "summary": {
                "call_oi": call_oi, "put_oi": put_oi,
                "pcr": round(put_oi / call_oi, 3) if call_oi else None,
                "max_pain": max_pain,
                "total_call_volume": sum(row["volume"] or 0 for row in calls),
                "total_put_volume": sum(row["volume"] or 0 for row in puts),
            },
        }
    except HTTPException:
        raise
    except Exception:
        logger.exception("Independent option-chain snapshot failed")
        raise HTTPException(
            status_code=502,
            detail="FYERS option-chain request failed. Verify this service's authorization, API access and market session.",
        )


@app.websocket("/ws/options")
async def options_stream(websocket: WebSocket):
    await websocket.accept()
    socket = None
    try:
        request = await asyncio.wait_for(websocket.receive_json(), timeout=15)
        underlying = str((request or {}).get("symbol") or "")
        if underlying not in ALLOWED_UNDERLYINGS:
            await websocket.send_json({"type": "status", "status": "invalid_symbol"})
            await websocket.close(code=4400)
            return
        app_id = os.getenv("OPTIONS_FYERS_APP_ID", "").strip()
        token = _access_token
        if not app_id or not token:
            await websocket.send_json({"type": "status", "status": "unauthorized"})
            await websocket.close(code=4401)
            return

        await websocket.send_json({"type": "status", "status": "loading_contracts"})
        contracts = await asyncio.to_thread(_fetch_contracts, app_id, token, underlying)
        if not contracts:
            await websocket.send_json({"type": "status", "status": "no_contracts"})
            await websocket.close(code=1011)
            return

        loop = asyncio.get_running_loop()
        queue = asyncio.Queue()
        contract_set = set(contracts)

        def publish(message):
            try:
                loop.call_soon_threadsafe(queue.put_nowait, message)
            except RuntimeError:
                pass

        def on_message(message):
            try:
                parsed = json.loads(message) if isinstance(message, str) else message
                rows = parsed if isinstance(parsed, list) else [parsed]
                for row in rows:
                    if not isinstance(row, dict):
                        continue
                    symbol = row.get("symbol") or row.get("symbol_name")
                    if symbol in contract_set:
                        publish({"type": "tick", "data": row})
            except Exception:
                logger.exception("Unable to parse FYERS option tick")

        def on_connect():
            try:
                socket.subscribe(symbols=contracts, data_type="SymbolUpdate")
                publish({"type": "status", "status": "connected", "contracts": len(contracts)})
                socket.keep_running()
            except Exception:
                logger.exception("FYERS option subscription failed")
                publish({"type": "status", "status": "stream_error"})

        def on_close(message):
            publish({"type": "status", "status": "disconnected"})

        def on_error(message):
            logger.error("FYERS option socket error: %r", message)
            publish({"type": "status", "status": "stream_error"})

        socket = data_ws.FyersDataSocket(
            access_token=f"{app_id}:{token}",
            log_path="",
            litemode=False,
            write_to_file=False,
            reconnect=True,
            on_connect=on_connect,
            on_close=on_close,
            on_error=on_error,
            on_message=on_message,
        )
        worker = threading.Thread(target=socket.connect, name="option-chain-fyers-socket", daemon=True)
        worker.start()
        await websocket.send_json({
            "type": "status",
            "status": "contracts_loaded",
            "underlying": underlying,
            "contracts": len(contracts),
        })
        while True:
            await websocket.send_json(await queue.get())
    except WebSocketDisconnect:
        pass
    except asyncio.TimeoutError:
        try:
            await websocket.close(code=4408, reason="Subscription request timed out")
        except Exception:
            pass
    except Exception:
        logger.exception("Independent option stream failed")
        try:
            await websocket.send_json({"type": "status", "status": "unavailable"})
            await websocket.close(code=1011)
        except Exception:
            pass
    finally:
        if socket is not None:
            try:
                socket.close_connection()
            except Exception:
                pass
