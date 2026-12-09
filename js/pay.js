// Public pay page: pay.html?amount=100&currency=aed[&ref=Order-55]
// Card payments use the PayTabs Managed Form: paylib.js sends the card details straight to
// PayTabs and puts a one-time token in the form, which is then posted to our backend.
// The rates below are only for display. The server calculates the amount that is charged.
(function () {
  const PAYTABS_CLIENT_KEY = "CGK2GH-2HQM6P-72QPDV-R9Q7TV"; // public client key (not the server key)
  const RATES = { EGP: 1, AED: 16, SAR: 16, USD: 55 };
  const COUNTRIES = [["AE", "United Arab Emirates"], ["SA", "Saudi Arabia"], ["EG", "Egypt"], ["KW", "Kuwait"], ["QA", "Qatar"],
    ["BH", "Bahrain"], ["OM", "Oman"], ["JO", "Jordan"], ["LB", "Lebanon"], ["IQ", "Iraq"], ["MA", "Morocco"], ["DZ", "Algeria"],
    ["TN", "Tunisia"], ["LY", "Libya"], ["SD", "Sudan"], ["YE", "Yemen"], ["PS", "Palestine"], ["SY", "Syria"], ["TR", "Turkey"],
    ["US", "United States"], ["GB", "United Kingdom"], ["CA", "Canada"], ["DE", "Germany"], ["FR", "France"], ["NL", "Netherlands"],
    ["IT", "Italy"], ["ES", "Spain"], ["SE", "Sweden"], ["AU", "Australia"], ["IN", "India"], ["PK", "Pakistan"]];
  const ERRORS = {
    invalid_details: "Please check your details and try again.",
    card_error: "Your card details could not be read. Please enter them again.",
    card_failed: "The card payment could not be processed. Please check your card details or try another card.",
    unavailable: "Online payment is not available right now. Please try again later.",
    too_many: "Too many payment attempts. Please wait a few minutes and try again."
  };
  const POLL_MS = 3000;
  const MAX_POLLS = 60;
  const $ = (s) => document.querySelector(s);
  const params = new URLSearchParams(window.location.search);

  const money = (value, currency) => `${Number(value).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`;
  const pounds = (value) => `${Number(value).toLocaleString("en-US", { maximumFractionDigits: 2 })} Egyptian Pounds`;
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

  async function call(path) {
    const response = await fetch(`${API_BASE_URL}${path}`);
    let data = {};
    try { data = await response.json(); } catch (_) {}
    if (!response.ok) {
      const error = new Error(data.message || "Something went wrong. Please try again.");
      error.status = response.status;
      throw error;
    }
    return data;
  }

  function showQuote(link) {
    const total = Math.round(Number(link.amount) * 100 * RATES[link.currency]) / 100;
    $("#originalAmount").textContent = money(link.amount, link.currency);
    $("#chargedText").textContent = `${pounds(total)}, and no more`;
    show($("#bankNote"), link.currency !== "EGP");
    if (link.reference) { $("#referenceText").textContent = link.reference; show($("#referenceRow")); }
    show($("#quoteView"));
    setupForm(link);
  }

  function setupForm(link) {
    const form = $("#payform");
    const select = $("#country");
    select.append(new Option("Select country", ""));
    COUNTRIES.forEach(([code, name]) => select.append(new Option(name, code)));
    const guess = { AED: "AE", SAR: "SA", EGP: "EG" }[link.currency];
    if (guess) select.value = guess;

    form.action = `${API_BASE_URL}/payment/link/pay`;
    $("#fAmount").value = link.amount;
    $("#fCurrency").value = link.currency.toLowerCase();
    $("#fRef").value = link.reference || "";

    const errors = $("#paymentErrors");
    const button = $("#payNow");
    if (!window.paylib) {
      errors.textContent = "The secure card form could not be loaded. Please refresh the page or try again later.";
      button.disabled = true;
      return;
    }

    // Our own fields are checked before paylib sends the card to PayTabs
    form.addEventListener("submit", (event) => {
      errors.textContent = "";
      if (!form.checkValidity()) {
        event.preventDefault();
        event.stopImmediatePropagation();
        form.reportValidity();
        errors.textContent = "Please complete your details above.";
        return;
      }
      button.textContent = "Processing…";
    }, true);

    window.paylib.inlineForm({
      key: PAYTABS_CLIENT_KEY,
      form,
      autoSubmit: true,
      callback: (response) => {
        errors.textContent = "";
        button.textContent = "Pay now";
        if (response.error) window.paylib.handleError(errors, response);
      }
    });
  }

  function showResult(payment) {
    $("#resultOriginal").textContent = money(payment.originalAmount, payment.originalCurrency);
    $("#resultTotal").textContent = pounds(payment.amount);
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
    const error = params.get("error");
    if (error) setStatus("error", "Payment not completed", ERRORS[error] || ERRORS.card_failed);
    showQuote(link);
  });
})();
