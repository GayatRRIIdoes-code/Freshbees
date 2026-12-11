import { useEffect, useMemo, useRef, useState } from "react";
import { categories, products } from "../shared/products.js";

const imageUrl = (image) => `https://images.unsplash.com/${image}?auto=format&fit=crop&w=720&q=85`;
const formatPrice = (cents) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);

function App() {
  const [category, setCategory] = useState("All");
  const [search, setSearch] = useState("");
  const [cart, setCart] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem("freshbees-cart") || "{}");
    } catch {
      return {};
    }
  });
  const [cartOpen, setCartOpen] = useState(false);
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [paypalConfig, setPaypalConfig] = useState(null);
  const [paymentError, setPaymentError] = useState("");
  const [orderConfirmation, setOrderConfirmation] = useState(null);
  const [sdkReady, setSdkReady] = useState(false);
  const paypalContainer = useRef(null);

  useEffect(() => {
    localStorage.setItem("freshbees-cart", JSON.stringify(cart));
  }, [cart]);

  useEffect(() => {
    fetch("/api/config")
      .then((response) => response.json())
      .then(setPaypalConfig)
      .catch(() => setPaypalConfig({ paypalClientId: "", currency: "USD" }));
  }, []);

  const visibleProducts = useMemo(() => {
    const query = search.trim().toLowerCase();
    return products.filter((product) => (
      (category === "All" || product.category === category) &&
      (!query || `${product.name} ${product.category} ${product.badge}`.toLowerCase().includes(query))
    ));
  }, [category, search]);

  const cartItems = useMemo(() => products
    .filter((product) => cart[product.id] > 0)
    .map((product) => ({ ...product, quantity: cart[product.id] })), [cart]);
  const cartCount = cartItems.reduce((sum, item) => sum + item.quantity, 0);
  const totalCents = cartItems.reduce((sum, item) => sum + item.priceCents * item.quantity, 0);

  function updateQuantity(id, amount) {
    setCart((current) => {
      const quantity = (current[id] || 0) + amount;
      const next = { ...current };
      if (quantity <= 0) delete next[id];
      else next[id] = Math.min(quantity, 99);
      return next;
    });
  }

  function beginCheckout() {
    setPaymentError("");
    setCartOpen(false);
    setCheckoutOpen(true);
  }

  useEffect(() => {
    if (!checkoutOpen || !paypalConfig?.paypalClientId || !paypalContainer.current) return undefined;

    let cancelled = false;
    let buttons;
    const renderButtons = () => {
      if (cancelled || !window.paypal || !paypalContainer.current) return;
      paypalContainer.current.replaceChildren();
      buttons = window.paypal.Buttons({
        style: { layout: "vertical", shape: "rect", label: "paypal", color: "gold" },
        createOrder: async () => {
          setPaymentError("");
          const response = await fetch("/api/paypal/create-order", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ items: cartItems.map(({ id, quantity }) => ({ id, quantity })) })
          });
          const data = await response.json();
          if (!response.ok) throw new Error(data.error || "Could not start PayPal checkout.");
          return data.id;
        },
        onApprove: async (data) => {
          const response = await fetch("/api/paypal/capture-order", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ orderId: data.orderID })
          });
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || "Payment could not be confirmed.");
          setOrderConfirmation(result);
          setCart({});
          setCheckoutOpen(false);
          setCartOpen(false);
        },
        onError: (error) => {
          setPaymentError(error.message || "Payment could not be completed. Please try again.");
        },
        onCancel: () => setPaymentError("Checkout was cancelled. No order has been placed.")
      });
      buttons.render(paypalContainer.current).catch((error) => {
        if (!cancelled) setPaymentError(error.message || "PayPal checkout could not be loaded.");
      });
      setSdkReady(true);
    };

    setSdkReady(false);
    const existingScript = document.querySelector('script[data-paypal-sdk="true"]');
    if (window.paypal) {
      renderButtons();
    } else if (existingScript) {
      existingScript.addEventListener("load", renderButtons, { once: true });
    } else {
      const script = document.createElement("script");
      script.dataset.paypalSdk = "true";
      script.src = `https://www.paypal.com/sdk/js?client-id=${encodeURIComponent(paypalConfig.paypalClientId)}&currency=${paypalConfig.currency}&intent=capture`;
      script.onload = renderButtons;
      script.onerror = () => setPaymentError("PayPal checkout could not be loaded. Please try again.");
      document.body.appendChild(script);
    }

    return () => {
      cancelled = true;
      buttons?.close().catch(() => {});
    };
  }, [checkoutOpen, paypalConfig, cartItems]);

  return (
    <div className="app-shell">
      <header className="site-header">
        <a className="brand" href="#" aria-label="Freshbees home" onClick={() => { setCategory("All"); setSearch(""); }}>
          <span className="brand-mark">f<span>.</span></span>
          <span>fresh<span>bees</span></span>
        </a>
        <nav className="desktop-nav" aria-label="Shop categories">
          {categories.slice(1, 4).map((item) => (
            <button className={category === item ? "nav-link active" : "nav-link"} key={item} onClick={() => setCategory(item)}>{item}</button>
          ))}
          <button className="nav-link" onClick={() => setCategory("All")}>More <span className="chevron">⌄</span></button>
        </nav>
        <label className="search-box">
          <span className="sr-only">Search fresh food</span>
          <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search fresh food..." />
          <span className="search-icon" aria-hidden="true">⌕</span>
        </label>
        <button className="icon-button account-button" aria-label="Account">♙</button>
        <button className="icon-button bag-button" aria-label={`Open basket, ${cartCount} items`} onClick={() => setCartOpen(true)}>
          ♧{cartCount > 0 && <span className="cart-count">{cartCount}</span>}
        </button>
      </header>

      <main>
        <section className="hero">
          <div className="hero-copy">
            <p className="eyebrow"><span className="sparkle">✳</span> GOOD FOOD, GROWN CLOSE</p>
            <h1>Fresh from the farm.<br /><span>Right to your table.</span></h1>
            <p className="hero-subtitle">A little goodness in every basket. Shop today's fresh picks and make something wonderful.</p>
            <button className="primary-button hero-button" onClick={() => document.getElementById("shop")?.scrollIntoView({ behavior: "smooth" })}>
              Shop today's picks <span aria-hidden="true">→</span>
            </button>
          </div>
          <div className="hero-image" role="img" aria-label="Fresh vegetables and produce" />
          <div className="hero-note"><span>✦</span><span>Picked fresh<br />for your family</span></div>
        </section>

        <section className="shop-section" id="shop">
          <div className="section-heading">
            <div>
              <p className="eyebrow green-eyebrow">THE GOOD STUFF</p>
              <h2>Today's fresh picks</h2>
              <p className="section-description">Thoughtfully sourced, full of flavor, and ready for your table.</p>
            </div>
            <span className="delivery-note"><span>◷</span> Freshness delivered daily</span>
          </div>

          <div className="category-row" aria-label="Filter products by category">
            {categories.map((item) => (
              <button key={item} className={category === item ? "category-chip selected" : "category-chip"} onClick={() => setCategory(item)}>{item}</button>
            ))}
          </div>

          {visibleProducts.length ? (
            <div className="product-grid">
              {visibleProducts.map((product) => (
                <article className="product-card" key={product.id}>
                  <div className="product-photo-wrap">
                    <img className="product-photo" src={imageUrl(product.image)} alt={product.name} loading="lazy" />
                    <span className="product-badge">{product.badge}</span>
                    <button className="quick-add" aria-label={`Add ${product.name} to basket`} onClick={() => updateQuantity(product.id, 1)}>+</button>
                  </div>
                  <div className="product-details">
                    <span className="product-category">{product.category}</span>
                    <h3>{product.name}</h3>
                    <div className="product-bottom">
                      <p className="product-price">{formatPrice(product.priceCents)} <span>/ {product.unit}</span></p>
                      {cart[product.id] ? (
                        <div className="quantity-control" aria-label={`Quantity of ${product.name}`}>
                          <button aria-label="Decrease quantity" onClick={() => updateQuantity(product.id, -1)}>−</button>
                          <span>{cart[product.id]}</span>
                          <button aria-label="Increase quantity" onClick={() => updateQuantity(product.id, 1)}>+</button>
                        </div>
                      ) : (
                        <button className="add-button" onClick={() => updateQuantity(product.id, 1)}>Add <span>+</span></button>
                      )}
                    </div>
                  </div>
                </article>
              ))}
            </div>
          ) : (
            <div className="empty-search"><span>⌕</span><h3>No fresh picks found</h3><p>Try a different search or browse all categories.</p><button className="text-button" onClick={() => { setSearch(""); setCategory("All"); }}>Show all products</button></div>
          )}
        </section>

        <section className="promise-strip">
          <div><span className="promise-icon">✿</span><p><strong>Goodness, guaranteed</strong><br />Love it or we'll make it right.</p></div>
          <div><span className="promise-icon">⌂</span><p><strong>From farms we know</strong><br />Sourced with care, close to home.</p></div>
          <div><span className="promise-icon">♡</span><p><strong>Fresh to your door</strong><br />Packed with care, delivered daily.</p></div>
        </section>
      </main>

      <footer className="site-footer"><a className="brand footer-brand" href="#"><span className="brand-mark">f<span>.</span></span><span>fresh<span>bees</span></span></a><p>Good food, grown close. © 2026 Freshbees</p></footer>

      {cartOpen && <div className="overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) setCartOpen(false); }}>
        <aside className="side-panel" aria-label="Your basket">
          <div className="panel-heading"><div><p className="eyebrow green-eyebrow">YOUR GOODNESS</p><h2>Your basket <span>({cartCount})</span></h2></div><button className="close-button" aria-label="Close basket" onClick={() => setCartOpen(false)}>×</button></div>
          {cartItems.length ? <>
            <div className="basket-items">{cartItems.map((item) => (
              <div className="basket-item" key={item.id}>
                <img src={imageUrl(item.image)} alt="" />
                <div className="basket-item-info"><h3>{item.name}</h3><p>{formatPrice(item.priceCents)} / {item.unit}</p><div className="quantity-control"><button aria-label={`Decrease ${item.name}`} onClick={() => updateQuantity(item.id, -1)}>−</button><span>{item.quantity}</span><button aria-label={`Increase ${item.name}`} onClick={() => updateQuantity(item.id, 1)}>+</button></div></div>
                <strong>{formatPrice(item.priceCents * item.quantity)}</strong>
              </div>
            ))}</div>
            <div className="basket-summary"><p><span>Subtotal</span><strong>{formatPrice(totalCents)}</strong></p><p className="basket-delivery">Delivery calculated at checkout</p><button className="primary-button checkout-button" onClick={beginCheckout}>Continue to payment <span>→</span></button><p className="secure-note">Secure checkout with PayPal</p></div>
          </> : <div className="empty-basket"><span>♧</span><h3>Your basket is taking a breather</h3><p>Add something fresh and lovely to get started.</p><button className="primary-button" onClick={() => setCartOpen(false)}>Explore the good stuff</button></div>}
        </aside>
      </div>}

      {checkoutOpen && <div className="overlay modal-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) setCheckoutOpen(false); }}>
        <section className="checkout-modal" aria-labelledby="checkout-title">
          <button className="close-button modal-close" aria-label="Close checkout" onClick={() => setCheckoutOpen(false)}>×</button>
          <p className="eyebrow green-eyebrow">ONE LAST THING</p>
          <h2 id="checkout-title">Make it yours.</h2>
          <p className="checkout-intro">Review your fresh picks before secure payment.</p>
          <div className="checkout-total"><span>{cartCount} {cartCount === 1 ? "item" : "items"}</span><strong>{formatPrice(totalCents)}</strong></div>
          {paymentError && <p className="payment-error" role="alert">{paymentError}</p>}
          {paypalConfig?.paypalClientId ? <>
            {!sdkReady && <p className="loading-note">Preparing secure PayPal checkout…</p>}
            <div className="paypal-container" ref={paypalContainer} />
          </> : paypalConfig ? (
            <div className="payment-setup"><strong>PayPal checkout needs setup</strong><p>Add your PayPal sandbox client ID and secret to the server's <code>.env</code> file, then restart Freshbees. No order will be confirmed until PayPal verifies payment.</p></div>
          ) : <p className="loading-note">Connecting to secure checkout…</p>}
          <p className="secure-note"><span>♢</span> Your payment is processed securely by PayPal.</p>
        </section>
      </div>}

      {orderConfirmation && <div className="overlay modal-overlay">
        <section className="confirmation-modal" role="dialog" aria-modal="true" aria-labelledby="confirmed-title">
          <button className="close-button modal-close" aria-label="Close confirmation" onClick={() => setOrderConfirmation(null)}>×</button>
          <div className="success-mark">✓</div>
          <p className="eyebrow green-eyebrow">PAYMENT CONFIRMED</p>
          <h2 id="confirmed-title">Good things are growing.</h2>
          <p className="confirmation-copy">Your payment went through and your fresh order is on its way.</p>
          <div className="order-number"><span>Order number</span><strong>{orderConfirmation.orderId}</strong></div>
          <p className="confirmation-total">Paid {formatPrice(orderConfirmation.totalCents)}</p>
          <button className="primary-button confirmation-button" onClick={() => setOrderConfirmation(null)}>Back to the market</button>
        </section>
      </div>}
    </div>
  );
}

export default App;
