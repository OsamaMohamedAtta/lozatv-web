// Pay page tests with a mocked backend and a stand-in for PayTabs' paylib.js (no real payment).
const { test, expect } = require("@playwright/test");

const API = "https://lozatv-back-app.onrender.com";
const TOKEN = "0123456789abcdef0123456789abcdef";
const PAYLIB = "https://secure-egypt.paytabs.com/payment/js/paylib.js";
const CLIENT_KEY = "CGK2GH-2HQM6P-72QPDV-R9Q7TV";

// Behaves like paylib.inlineForm with autoSubmit: removes the card from the form, adds a token, submits
const FAKE_PAYLIB = `window.paylib = {
  inlineForm: function (o) {
    window.__paylibKey = o.key;
    o.form.addEventListener("submit", function (e) {
      e.preventDefault();
      var f = function (n) { return o.form.querySelector('[data-paylib="' + n + '"]'); };
      if (f("number").value.replace(/\\s/g, "") === "4000000000000002") return o.callback({ error: true, errorText: "Card number is not valid" });
      var t = document.createElement("input"); t.type = "hidden"; t.name = "token"; t.value = "TKN123456"; o.form.appendChild(t);
      o.form.submit();
    });
  },
  handleError: function (el, r) { el.textContent = r.errorText; }
};`;

const linkPayment = (status, extra = {}) => ({ token: TOKEN, originalAmount: "100.00", originalCurrency: "AED", rate: 16, amount: "1600.00", currency: "EGP", status, reference: null, ...extra });

async function mockApi(page, overrides = {}) {
  const state = { statusSequence: [], posts: [], paylib: true, ...overrides };
  await page.route(PAYLIB, (route) => state.paylib ? route.fulfill({ contentType: "text/javascript", body: FAKE_PAYLIB }) : route.abort());
  await page.route(`${API}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname === "/payment/link/pay" && req.method() === "POST") {
      state.posts.push(Object.fromEntries(new URLSearchParams(req.postData())));
      return route.fulfill({ status: 303, headers: { location: `http://127.0.0.1:4173/pay.html?order=${TOKEN}` } });
    }
    if (url.pathname === `/payment/link/${TOKEN}`) {
      const next = state.statusSequence.length > 1 ? state.statusSequence.shift() : state.statusSequence[0];
      return route.fulfill({ status: next ? 200 : 404, contentType: "application/json", body: JSON.stringify(next ? { payment: next } : { message: "Payment not found" }) });
    }
    return route.fulfill({ status: 404, contentType: "application/json", body: "{}" });
  });
  await page.route(/bancadeltempoidea|aarems/, (route) => route.abort());
  return state;
}

async function fillDetails(page, card = "4111 1111 1111 1111") {
  await page.fill('[name="name"]', "Test Customer");
  await page.fill('[name="email"]', "customer@example.com");
  await page.fill('[name="phone"]', "+971501234567");
  await page.fill('[name="street1"]', "Street 1");
  await page.fill('[name="city"]', "Dubai");
  await page.fill('[name="state"]', "Dubai");
  await page.fill('[data-paylib="number"]', card);
  await page.fill('[data-paylib="expmonth"]', "12");
  await page.fill('[data-paylib="expyear"]', "2030");
  await page.fill('[data-paylib="cvv"]', "123");
}

for (const [amount, currency, you, charged] of [
  ["100", "aed", "100.00 AED", "1,600 Egyptian Pounds, and no more"],
  ["100", "sar", "100.00 SAR", "1,600 Egyptian Pounds, and no more"],
  ["10", "usd", "10.00 USD", "550 Egyptian Pounds, and no more"],
  ["250.50", "egp", "250.50 EGP", "250.5 Egyptian Pounds, and no more"]]) {
  test(`shows ${you} and the charge in Egyptian Pounds`, async ({ page }) => {
    await mockApi(page);
    await page.goto(`/pay.html?amount=${amount}&currency=${currency}`);
    await expect(page.locator("#originalAmount")).toHaveText(you);
    await expect(page.locator("#chargedText")).toHaveText(charged);
    await expect(page.locator("#payNow")).toBeEnabled();
  });
}

test("the home page link format opens the pay page", async ({ page }) => {
  await mockApi(page);
  await page.goto("/?amount=100&currency=aed");
  await expect(page).toHaveURL(/\/pay\.html\?amount=100&currency=aed$/);
  await expect(page.locator("#chargedText")).toHaveText("1,600 Egyptian Pounds, and no more");
});

test("invalid links show an error and no form", async ({ page }) => {
  await mockApi(page);
  for (const query of ["", "?amount=abc&currency=aed", "?amount=10&currency=eur", "?amount=-5&currency=usd", "?amount=1.234&currency=usd"]) {
    await page.goto(`/pay.html${query}`);
    await expect(page.locator("#payStatus")).toContainText("Invalid payment link");
    await expect(page.locator("#payform")).toBeHidden();
  }
});

test("paying posts only the PayTabs token and customer details, never the card", async ({ page }) => {
  const state = await mockApi(page, { statusSequence: [linkPayment("paid", { reference: "Order-55" })] });
  await page.goto("/pay.html?amount=100&currency=aed&ref=Order-55");
  await expect(page.locator("#country")).toHaveValue("AE");
  expect(await page.evaluate(() => window.__paylibKey)).toBe(CLIENT_KEY);
  await fillDetails(page);
  await page.locator("#payNow").click();
  await expect(page).toHaveURL(new RegExp(`pay\\.html\\?order=${TOKEN}$`));
  await expect(page.locator("#payStatus")).toContainText("Payment successful");
  await expect(page.locator("#resultTotal")).toHaveText("1,600 Egyptian Pounds");
  expect(state.posts).toHaveLength(1);
  expect(state.posts[0]).toEqual({ amount: "100", currency: "aed", ref: "Order-55", name: "Test Customer", email: "customer@example.com",
    phone: "+971501234567", street1: "Street 1", city: "Dubai", state: "Dubai", country: "AE", zip: "", token: "TKN123456" });
  expect(JSON.stringify(state.posts[0])).not.toContain("4111");
});

test("missing details stop the payment before anything is sent", async ({ page }) => {
  const state = await mockApi(page);
  await page.goto("/pay.html?amount=100&currency=aed");
  await page.fill('[data-paylib="number"]', "4111111111111111");
  await page.locator("#payNow").click();
  await expect(page.locator("#paymentErrors")).toHaveText("Please complete your details above.");
  expect(state.posts).toHaveLength(0);
});

test("card errors from PayTabs are shown on the page", async ({ page }) => {
  const state = await mockApi(page);
  await page.goto("/pay.html?amount=100&currency=aed");
  await fillDetails(page, "4000000000000002");
  await page.locator("#payNow").click();
  await expect(page.locator("#paymentErrors")).toHaveText("Card number is not valid");
  expect(state.posts).toHaveLength(0);
});

test("if the PayTabs script cannot load, the form says so and cannot be submitted", async ({ page }) => {
  await mockApi(page, { paylib: false });
  await page.goto("/pay.html?amount=100&currency=aed");
  await expect(page.locator("#paymentErrors")).toContainText("could not be loaded");
  await expect(page.locator("#payNow")).toBeDisabled();
});

test("errors from the server are shown and the same link can be used again", async ({ page }) => {
  await mockApi(page);
  await page.goto("/pay.html?amount=100&currency=aed&error=card_failed");
  await expect(page.locator("#payStatus")).toContainText("could not be processed");
  await expect(page.locator("#payform")).toBeVisible();
  await expect(page.locator("#chargedText")).toHaveText("1,600 Egyptian Pounds, and no more");
});

test("returning from 3-D Secure polls until the payment is confirmed", async ({ page }) => {
  await mockApi(page, { statusSequence: [linkPayment("pending"), linkPayment("paid", { reference: "Order-55" })] });
  await page.goto(`/pay.html?order=${TOKEN}`);
  await expect(page.locator("#payStatus")).toContainText("Payment successful", { timeout: 10000 });
  await expect(page.locator("#resultOriginal")).toHaveText("100.00 AED");
  await expect(page.locator("#resultReference")).toHaveText("Order-55");
});

test("a declined payment offers to try again with the same link", async ({ page }) => {
  await mockApi(page, { statusSequence: [linkPayment("failed")] });
  await page.goto(`/pay.html?order=${TOKEN}`);
  await expect(page.locator("#payStatus")).toContainText("Payment not completed");
  await expect(page.locator("#retryLink")).toHaveAttribute("href", "/pay.html?amount=100.00&currency=aed");
});

test("an unknown order shows not found", async ({ page }) => {
  await mockApi(page);
  await page.goto(`/pay.html?order=${TOKEN}`);
  await expect(page.locator("#payStatus")).toContainText("Payment not found");
});

test("the pay page has no horizontal scroll", async ({ page }) => {
  await mockApi(page);
  await page.goto("/pay.html?amount=100&currency=aed");
  await expect(page.locator("#payform")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
