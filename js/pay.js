// Public pay page: pay.html?amount=100&currency=aed[&ref=Order-55]
// The rates below are only for the preview. The server calculates the amount that is charged.
(function () {
  const RATES = { EGP: 1, AED: 16, SAR: 16, USD: 55 };
  const POLL_MS = 3000;
  const MAX_POLLS = 60;
  const $ = (s) => document.querySelector(s);
  const params = new URLSearchParams(window.location.search);

  const money = (value, currency) => `${Number(value).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`;
  const show = (el, visible = true) => el.classList.toggle("hidden", !visible);

  function setStatus(kind, title, text) {
    const box = $("#payStatus");
    box.className = `payment-notice ${kind}`;
    box.replaceChildren();
    const strong = document.createElement("strong");
    strong.textContent = title;
    box.append(strong);
    if (text) { const span = document.createElement("span"); span.textContent = text; box.append(span); }
  }

  // Same rules as the server: positive, at most 2 decimals, max 1,000,000
  function readLink() {
    const rawAmount = (params.get("amount") || "").trim();
    const currency = (params.get("currency") || "").trim().toUpperCase();
    const reference = (params.get("ref") || params.get("reference") || "").trim().slice(0, 64);
    if (!/^\d+(\.\d{1,2})?$/.test(rawAmount)) return null;
    const amount = Number(rawAmount);
    if (!(amount > 0) || amount > 1000000 || !(currency in RATES)) return null;
    return { amount: rawAmount, currency, reference };
  }

  async function call(path, options = {}) {
    const response = await fetch(`${API_BASE_URL}${path}`, { ...options, headers: { "Content-Type": "application/json" } });
    let data = {};
    try { data = await response.json(); } catch (_) {}
    if (!response.ok) {
      const error = new Error(data.message || "Something went wrong. Please try again.");
      error.status = response.status;
      throw error;
    }
    return data;
  }

  // Only ever load a real PayTabs page in the iframe
  function isPaytabsUrl(value) {
    try {
      const url = new URL(value);
      return url.protocol === "https:" && /(^|\.)paytabs\.(com|sa)$/i.test(url.hostname);
    } catch (_) { return false; }
  }

  function showQuote(link) {
    const rate = RATES[link.currency];
    const total = Math.round(Number(link.amount) * 100 * rate) / 100;
    $("#originalAmount").textContent = money(link.amount, link.currency);
    $("#rateText").textContent = link.currency === "EGP" ? "" : ` (1 ${link.currency} = ${rate} EGP)`;
    show($("#egpNote"), link.currency !== "EGP");
    $("#totalAmount").textContent = money(total, "EGP");
    if (link.reference) { $("#referenceText").textContent = link.reference; show($("#referenceRow")); }
    show($("#quoteView"));

    const button = $("#payNow");
    button.addEventListener("click", async () => {
      if (button.disabled) return;
      button.disabled = true;
      button.textContent = "Starting secure payment…";
      $("#payMessage").textContent = "";
      $("#payMessage").classList.remove("error");
      try {
        const data = await call("/payment/link", {
          method: "POST",
          body: JSON.stringify({ amount: link.amount, currency: link.currency, reference: link.reference || undefined })
        });
        if (!isPaytabsUrl(data.redirectUrl)) throw new Error("Could not start the payment. Please try again.");
        // The server's amounts are the ones charged
        $("#originalAmount").textContent = money(data.payment.originalAmount, data.payment.originalCurrency);
        $("#totalAmount").textContent = money(data.payment.amount, data.payment.currency);
        show(button, false);
        $(".pay-note").textContent = "Enter your card details below. Do not close this page until the payment is finished.";
        $("#payFrame").src = data.redirectUrl;
        show($("#frameView"));
        $("#frameView").scrollIntoView({ behavior: "smooth", block: "start" });
      } catch (error) {
        $("#payMessage").textContent = error.status === 429
          ? "Too many payment attempts. Please wait a few minutes and try again."
          : error.message || "Could not start the payment. Please try again.";
        $("#payMessage").classList.add("error");
        button.disabled = false;
        button.textContent = "Pay now";
      }
    });
  }

  function showResult(payment) {
    $("#resultOriginal").textContent = money(payment.originalAmount, payment.originalCurrency);
    $("#resultTotal").textContent = money(payment.amount, payment.currency);
    if (payment.reference) { $("#resultReference").textContent = payment.reference; show($("#resultReferenceRow")); }
    show($("#resultView"));
  }

  function offerRetry(payment) {
    const retry = new URL("pay.html", window.location.href);
    retry.searchParams.set("amount", payment.originalAmount);
    retry.searchParams.set("currency", payment.originalCurrency.toLowerCase());
    if (payment.reference) retry.searchParams.set("ref", payment.reference);
    $("#retryLink").href = retry.pathname + retry.search;
    show($("#retryLink"));
  }

  async function trackOrder(token) {
    $("#payHeading").innerHTML = "Payment <em>status</em>";
    setStatus("pending", "Checking your payment…", "Please wait while we confirm the result with PayTabs.");
    for (let i = 0; i < MAX_POLLS; i++) {
      let payment;
      try {
        payment = (await call(`/payment/link/${encodeURIComponent(token)}`)).payment;
      } catch (error) {
        if (error.status === 404) return setStatus("error", "Payment not found", "This payment link is not valid.");
        payment = null;
      }
      if (payment) {
        showResult(payment);
        if (payment.status === "paid") return setStatus("success", "Payment successful", "Thank you! Your payment has been received.");
        if (["failed", "cancelled", "expired"].includes(payment.status)) {
          offerRetry(payment);
          const text = { failed: "The payment was declined. No money was taken.", cancelled: "The payment was cancelled.", expired: "This payment expired." };
          return setStatus("error", "Payment not completed", text[payment.status]);
        }
      }
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
    setStatus("pending", "Payment still processing", "We have not received the final result yet. Please refresh this page in a few minutes or contact support.");
  }

  document.addEventListener("DOMContentLoaded", () => {
    const order = params.get("order");
    if (order) return trackOrder(order);
    const link = readLink();
    if (!link) {
      return setStatus("error", "Invalid payment link", "The link is missing a valid amount or currency (EGP, AED, SAR or USD). Please contact the person who sent it.");
    }
    showQuote(link);
  });
})();
