import "dotenv/config";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import pg from "pg";
import { products } from "../shared/products.js";

const app = express();
const port = Number(process.env.PORT) || 3000;
const clientId = process.env.PAYPAL_CLIENT_ID?.trim() || "";
const clientSecret = process.env.PAYPAL_CLIENT_SECRET?.trim() || "";
const paypalBaseUrl = process.env.PAYPAL_ENV === "live"
  ? "https://api-m.paypal.com"
  : "https://api-m.sandbox.paypal.com";
const production = process.env.NODE_ENV === "production";
const dirname = path.dirname(fileURLToPath(import.meta.url));

// Orders live in a real database, so restarts and redeploys do not erase them.
const db = process.env.DATABASE_URL ? new pg.Pool({ connectionString: process.env.DATABASE_URL }) : null;
if (db) {
  db.on("error", (error) => console.error("Database connection error:", error.message));
  await db.query(`CREATE TABLE IF NOT EXISTS orders (
    paypal_order_id text PRIMARY KEY,
    order_number text UNIQUE,
    status text NOT NULL DEFAULT 'pending',
    total_cents integer NOT NULL,
    items jsonb NOT NULL,
    customer jsonb,
    paypal_capture_id text,
    created_at timestamptz NOT NULL DEFAULT now()
  )`);
}

// The host sits in front of the app; this lets rate limiting see each visitor's address.
app.set("trust proxy", 1);

// Security headers. Off in development because Vite needs inline scripts.
const paypalHosts = ["https://*.paypal.com", "https://*.paypalobjects.com"];
app.use(helmet({
  contentSecurityPolicy: production ? {
    directives: {
      scriptSrc: ["'self'", ...paypalHosts],
      frameSrc: paypalHosts,
      connectSrc: ["'self'", ...paypalHosts],
      imgSrc: ["'self'", "data:", "https://images.unsplash.com", ...paypalHosts],
      styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
      fontSrc: ["'self'", "data:", "https://fonts.gstatic.com"]
    }
  } : false,
  crossOriginOpenerPolicy: { policy: "same-origin-allow-popups" },
  referrerPolicy: { policy: "strict-origin-when-cross-origin" }
}));

// Stops one visitor from flooding the payment routes.
app.use("/api/paypal", rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many attempts. Please wait a few minutes and try again." }
}));

app.use(express.json({ limit: "16kb" }));

app.get("/api/config", (_request, response) => {
  response.json({ paypalClientId: clientId, currency: "USD" });
});

function getCartLines(items) {
  if (!Array.isArray(items) || items.length === 0 || items.length > products.length) {
    throw new Error("Your cart is empty or invalid.");
  }

  if (new Set(items.map((item) => item?.id)).size !== items.length) {
    throw new Error("Your cart is empty or invalid.");
  }

  const productById = new Map(products.map((product) => [product.id, product]));
  return items.map((item) => {
    const { id, quantity } = item || {};
    const product = productById.get(id);
    if (!product || !Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
      throw new Error("One or more items in your cart are invalid.");
    }
    return { product, quantity };
  });
}

function getTotalCents(lines) {
  return lines.reduce((total, { product, quantity }) => total + product.priceCents * quantity, 0);
}

async function paypalRequest(endpoint, options = {}) {
  const credentials = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
  const response = await fetch(`${paypalBaseUrl}${endpoint}`, {
    ...options,
    headers: {
      Authorization: `Basic ${credentials}`,
      "Content-Type": "application/json",
      ...(options.headers || {})
    }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = data.message || data.details?.[0]?.description || "PayPal could not process the payment.";
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return data;
}

function checkoutReady(response) {
  if (clientId && clientSecret && db) return true;
  response.status(503).json({ error: "Checkout is not set up yet." });
  return false;
}

app.post("/api/paypal/create-order", async (request, response) => {
  if (!checkoutReady(response)) return;

  let lines;
  try {
    lines = getCartLines(request.body?.items);
  } catch (error) {
    return response.status(400).json({ error: error.message });
  }

  try {
    const totalCents = getTotalCents(lines);
    const order = await paypalRequest("/v2/checkout/orders", {
      method: "POST",
      headers: { "PayPal-Request-Id": crypto.randomUUID() },
      body: JSON.stringify({
        intent: "CAPTURE",
        purchase_units: [{
          amount: { currency_code: "USD", value: (totalCents / 100).toFixed(2) },
          description: "Freshbees fresh food order"
        }]
      })
    });
    const items = lines.map(({ product, quantity }) => ({
      id: product.id, name: product.name, quantity, unitPriceCents: product.priceCents
    }));
    await db.query(
      "INSERT INTO orders (paypal_order_id, total_cents, items) VALUES ($1, $2, $3)",
      [order.id, totalCents, JSON.stringify(items)]
    );
    response.json({ id: order.id });
  } catch (error) {
    console.error("Create order failed:", error.message);
    response.status(502).json({ error: "Could not start checkout. Please try again." });
  }
});

app.post("/api/paypal/capture-order", async (request, response) => {
  if (!checkoutReady(response)) return;

  const paypalOrderId = request.body?.orderId;
  if (typeof paypalOrderId !== "string" || !/^[A-Z0-9-]{5,64}$/i.test(paypalOrderId)) {
    return response.status(400).json({ error: "This checkout session is invalid." });
  }

  try {
    const { rows: [order] } = await db.query("SELECT * FROM orders WHERE paypal_order_id = $1", [paypalOrderId]);
    if (!order) return response.status(400).json({ error: "This checkout session is invalid." });
    if (order.status === "paid") {
      return response.json({ orderId: order.order_number, totalCents: order.total_cents });
    }

    const capture = await paypalRequest(`/v2/checkout/orders/${encodeURIComponent(paypalOrderId)}/capture`, {
      method: "POST",
      // Same ID on every retry, so PayPal never charges the same order twice.
      headers: { "PayPal-Request-Id": `capture-${paypalOrderId}` },
      body: "{}"
    });
    const unit = capture.purchase_units?.[0];
    const payment = unit?.payments?.captures?.[0];
    if (capture.status !== "COMPLETED" || payment?.status !== "COMPLETED") {
      return response.status(402).json({ error: "PayPal has not confirmed the payment." });
    }
    if (payment.amount?.currency_code !== "USD" || payment.amount?.value !== (order.total_cents / 100).toFixed(2)) {
      console.error("Amount mismatch for PayPal order", paypalOrderId);
      return response.status(402).json({ error: "Payment does not match your order. Please contact support." });
    }

    const orderNumber = `FB-${crypto.randomBytes(6).toString("hex").toUpperCase()}`;
    const customer = {
      name: capture.payer?.name,
      email: capture.payer?.email_address,
      shipping: unit.shipping
    };
    const { rows: [saved] } = await db.query(
      `UPDATE orders SET status = 'paid', order_number = COALESCE(order_number, $2),
         customer = $3, paypal_capture_id = $4
       WHERE paypal_order_id = $1 RETURNING order_number, total_cents`,
      [paypalOrderId, orderNumber, JSON.stringify(customer), payment.id]
    );
    response.json({ orderId: saved.order_number, totalCents: saved.total_cents });
  } catch (error) {
    console.error("Capture failed:", paypalOrderId, error.message);
    response.status(502).json({ error: "We could not confirm your order. Please contact support before paying again." });
  }
});

if (process.env.NODE_ENV === "production") {
  const distPath = path.resolve(dirname, "../dist");
  app.use(express.static(distPath));
  app.get("*", (_request, response) => response.sendFile(path.join(distPath, "index.html")));
} else {
  const { createServer: createViteServer } = await import("vite");
  const vite = await createViteServer({ server: { middlewareMode: true }, appType: "spa" });
  app.use(vite.middlewares);
}

// Never show internal error details to visitors.
app.use((error, _request, response, _next) => {
  console.error(error.message);
  response.status(error.status || 500).json({ error: "Something went wrong." });
});

app.listen(port, () => {
  console.log(`Freshbees is running at http://localhost:${port}`);
});
