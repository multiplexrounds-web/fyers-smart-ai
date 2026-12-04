# Vgrow Independent Option Chain Service

This directory is deployed as a **separate Render Web Service** with its own Python process. Do not mount it inside the existing Vgrow backend process: FYERS SDK WebSocket instances are process-global/singleton-like in the SDK version used by the project.

## Render configuration

Create a new **Web Service** from this repository and set:

- Root Directory: `option_service`
- Runtime: Python
- Build Command: `pip install -r requirements.txt`
- Start Command: `uvicorn main:app --host 0.0.0.0 --port $PORT`

Set these environment variables on the new service only:

- `OPTIONS_FYERS_APP_ID`: FYERS app ID (the app configured for this separate callback)
- `OPTIONS_FYERS_SECRET_KEY`: matching FYERS app secret
- `OPTIONS_FYERS_REDIRECT_URI`: exact public callback URL, for example `https://YOUR-NEW-SERVICE.onrender.com/fyers/callback`

Add that exact redirect URI to the FYERS developer app's redirect/callback URL settings. Do not change the existing Vgrow backend callback URL or its environment variables.

After deployment, open `/fyers/login` on the new service and complete FYERS authorization. Check `/fyers/status`; it must report `authorized: true`.

## WebSocket

Connect to `wss://YOUR-NEW-SERVICE.onrender.com/ws/options`, then send JSON:

```json
{"symbol":"NSE:NIFTY50-INDEX"}
```

Supported underlyings: NIFTY 50, BANK NIFTY, FINNIFTY and SENSEX. A `connected` status means the socket connected; the UI must show **LIVE TICKS** only after it receives a valid `type: "tick"` message.

This service is read-only. It has no order-placement endpoints. The existing backend, existing `/ws/market`, and existing FYERS live-data integration are not imported or modified by this service.

## Operational note

The access token is held in this service process memory and is not returned by any endpoint. If the Render instance restarts, authorize this service again. Do not paste app secrets or access tokens into chat or commit them to Git.
