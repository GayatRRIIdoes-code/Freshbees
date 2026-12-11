import "dotenv/config";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { createServer as createViteServer } from "vite";
import { products } from "../shared/products.js";

const app = express();
const port = Number(process.env.PORT) || 3000;
const clientId = process.env.PAYPAL_CLIENT_ID?.trim() || "";
const clientSecret = process.env.PAYPAL_CLIENT_SECRET?.trim() || "";
const paypalBaseUrl = process.env.PAYPAL_ENV === "live"
  ? "https://api-m.paypal.com"
  : "https://api-m.sandbox.paypal.com";
const pendingOrders = new Map();
const completedOrders = new Map();
const dirname = path.dirname(fileURLToPath(import.meta.url));
const ordersPath = path.resolve(dirname, "../data/orders.json");
let writeQueue = Promise.resolve();

app.use(express.json({ limit: "16kb" }));

app.get("/api/config", (_request, response) => {
  response.json({ paypalClientId: clientId, currency: "USD" });
});

function getCartLines(items) {
  if (!Array.isArray(items) || items.length === 0 || items.length > products.length) {
    throw new Error("Your cart is empty or invalid.");
  }

  const productById = new Map(products.map((product) => [product.id, product]));
  return items.map(({ id, quantity }) => {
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

app.post("/api/paypal/create-order", async (request, response) => {
  if (!clientId || !clientSecret) {
    return response.status(503).json({ error: "PayPal is not configured. Add your PayPal API credentials to the server environment." });
  }

  try {
    const lines = getCartLines(request.body.items);
    const totalCents = getTotalCents(lines);
    const value = (totalCents / 100).toFixed(2);
    const order = await paypalRequest("/v2/checkout/orders", {
      method: "POST",
      headers: { "PayPal-Request-Id": crypto.randomUUID() },
      body: JSON.stringify({
        intent: "CAPTURE",
        purchase_units: [{
          amount: { currency_code: "USD", value },
          description: "Freshbees fresh food order"
        }]
      })
    });

    pendingOrders.set(order.id, {
      lines,
      totalCents,
      createdAt: new Date().toISOString()
    });
    response.json({ id: order.id });
  } catch (error) {
    response.status(error.status === 422 ? 400 : 502).json({ error: error.message });
  }
});

async function saveCompletedOrder(order) {
  writeQueue = writeQueue.then(async () => {
    await fs.mkdir(path.dirname(ordersPath), { recursive: true });
    let orders = [];
    try {
      orders = JSON.parse(await fs.readFile(ordersPath, "utf8"));
      if (!Array.isArray(orders)) throw new Error("Order data must be an array.");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    const temporaryPath = `${ordersPath}.${crypto.randomUUID()}.tmp`;
    await fs.writeFile(temporaryPath, `${JSON.stringify([...orders, order], null, 2)}\n`, { flag: "wx" });
    await fs.rename(temporaryPath, ordersPath);
  });
  return writeQueue;
}

app.post("/api/paypal/capture-order", async (request, response) => {
  if (!clientId || !clientSecret) {
    return response.status(503).json({ error: "PayPal is not configured. Add your PayPal API credentials to the server environment." });
  }

  const paypalOrderId = request.body.orderId;
  if (typeof paypalOrderId !== "string" || !pendingOrders.has(paypalOrderId)) {
    return response.status(400).json({ error: "This checkout session is invalid or has expired. Please start checkout again." });
  }
  if (completedOrders.has(paypalOrderId)) {
    return response.json(completedOrders.get(paypalOrderId));
  }

  try {
    const orderData = pendingOrders.get(paypalOrderId);
    const capture = await paypalRequest(`/v2/checkout/orders/${encodeURIComponent(paypalOrderId)}/capture`, {
      method: "POST",
      headers: { "PayPal-Request-Id": crypto.randomUUID() },
      body: "{}"
    });
    const capturedPayment = capture.purchase_units?.[0]?.payments?.captures?.[0];
    if (capture.status !== "COMPLETED" || capturedPayment?.status !== "COMPLETED") {
      return response.status(402).json({ error: "PayPal has not confirmed the payment. Your order has not been placed." });
    }
    if (
      capturedPayment.amount?.currency_code !== "USD" ||
      capturedPayment.amount?.value !== (orderData.totalCents / 100).toFixed(2)
    ) {
      return response.status(402).json({ error: "The captured payment does not match your order total. Please contact support." });
    }

    const result = {
      orderId: `FB-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`,
      totalCents: orderData.totalCents
    };
    const record = {
      ...result,
      paypalCaptureId: capturedPayment.id,
      createdAt: new Date().toISOString(),
      items: orderData.lines.map(({ product, quantity }) => ({
        id: product.id,
        name: product.name,
        quantity,
        unitPriceCents: product.priceCents
      }))
    };
    await saveCompletedOrder(record);
    completedOrders.set(paypalOrderId, result);
    pendingOrders.delete(paypalOrderId);
    response.json(result);
  } catch (error) {
    response.status(error.status === 422 ? 400 : 502).json({ error: error.message });
  }
});

if (process.env.NODE_ENV === "production") {
  const distPath = path.resolve(dirname, "../dist");
  app.use(express.static(distPath));
  app.get("*", (_request, response) => response.sendFile(path.join(distPath, "index.html")));
} else {
  const vite = await createViteServer({ server: { middlewareMode: true }, appType: "spa" });
  app.use(vite.middlewares);
}

app.listen(port, () => {
  console.log(`Freshbees is running at http://localhost:${port}`);
});
