# Freshbees

A farm-fresh grocery storefront with search, category filters, a quantity-aware cart, and PayPal checkout. An order number is issued only after PayPal confirms a successful capture.

## Run locally

1. Install Node.js 20 or newer.
2. Copy `.env.example` to `.env` and add PayPal sandbox credentials from the PayPal Developer Dashboard.
3. Run `npm install`, then `npm run dev`.
4. Open the local URL printed by Vite (by default, `http://localhost:5173`).

Use the PayPal sandbox buyer account to test checkout. For live payments, set `PAYPAL_ENV=live` and use live credentials. Without credentials, the catalog remains browseable, but checkout is disabled rather than pretending a payment succeeded.

Completed orders are recorded in `data/orders.json`. Keep `.env` and order data private; neither is served to the browser.

## Configuration

| Variable | Description |
| --- | --- |
| `PAYPAL_CLIENT_ID` | PayPal REST app client ID |
| `PAYPAL_CLIENT_SECRET` | PayPal REST app secret |
| `PAYPAL_ENV` | `sandbox` (default) or `live` |
| `PORT` | Server port (default `3000`) |

Prices are in USD and are recalculated by the server from the product catalog before creating a PayPal order.
