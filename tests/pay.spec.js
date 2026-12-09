// Pay page tests with a mocked backend and mocked PayTabs page (no real payment).
const { test, expect } = require("@playwright/test");

const API = "https://lozatv-back-app.onrender.com";
const TOKEN = "0123456789abcdef0123456789abcdef";
const PAYTABS = "https://secure-egypt.paytabs.com/payment/page/TEST";

async function mockApi(page, overrides = {}) {
  const state = {
    createResponse: null,
    statusSequence: [],
    createDelay: 0,
    requests: [],
    ...overrides
  };
  await page.route(`${API}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    state.requests.push({ method: req.method(), path: url.pathname, body: req.postData(), auth: req.headers()["authorization"] });
    const json = (status, body) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (url.pathname === "/payment/link" && req.method() === "POST") {
      if (state.createDelay) await new Promise((r) => setTimeout(r, state.createDelay));
      if (state.createResponse) return json(state.createResponse.status, state.createResponse.body);
      const body = JSON.parse(req.postData());
      const rate = { EGP: 1, AED: 16, SAR: 16, USD: 55 }[body.currency];
      return json(201, {
        redirectUrl: PAYTABS,
        payment: { token: TOKEN, originalAmount: Number(body.amount).toFixed(2), originalCurrency: body.currency, rate, amount: (Number(body.amount) * rate).toFixed(2), currency: "EGP", status: "pending", reference: body.reference || null }
      });
    }
    if (url.pathname === `/payment/link/${TOKEN}`) {
      const next = state.statusSequence.length > 1 ? state.statusSequence.shift() : state.statusSequence[0];
      return next ? json(200, { payment: next }) : json(404, { message: "Payment not found" });
    }
    return json(404, { message: "Not found" });
  });
  await page.route("https://secure-egypt.paytabs.com/**", (route) => route.fulfill({ contentType: "text/html", body: "<h1>PayTabs mock form</h1>" }));
  await page.route(/bancadeltempoidea|aarems/, (route) => route.abort());
  return state;
}

const linkPayment = (status, extra = {}) => ({ token: TOKEN, originalAmount: "100.00", originalCurrency: "AED", rate: 16, amount: "1600.00", currency: "EGP", status, reference: null, ...extra });

for (const [amount, currency, total] of [["100", "aed", "1,600.00 EGP"], ["100", "sar", "1,600.00 EGP"], ["10", "usd", "550.00 EGP"], ["250.50", "egp", "250.50 EGP"]]) {
  test(`shows the EGP total for ${amount} ${currency}`, async ({ page }) => {
    await mockApi(page);
    await page.goto(`/pay.html?amount=${amount}&currency=${currency}`);
    await expect(page.locator("#originalAmount")).toHaveText(`${Number(amount).toLocaleString("en-US", { minimumFractionDigits: 2 })} ${currency.toUpperCase()}`);
    await expect(page.locator("#totalAmount")).toHaveText(total);
    await expect(page.locator("#egpNote")).toBeVisible({ visible: currency !== "egp" });
    await expect(page.locator("#payNow")).toBeEnabled();
  });
}

test("the home page link format opens the pay page", async ({ page }) => {
  await mockApi(page);
  await page.goto("/?amount=100&currency=aed");
  await expect(page).toHaveURL(/\/pay\.html\?amount=100&currency=aed$/);
  await expect(page.locator("#totalAmount")).toHaveText("1,600.00 EGP");
});

test("invalid links show an error and no pay button", async ({ page }) => {
  await mockApi(page);
  for (const query of ["", "?amount=abc&currency=aed", "?amount=10&currency=eur", "?amount=-5&currency=usd", "?amount=1.234&currency=usd"]) {
    await page.goto(`/pay.html${query}`);
    await expect(page.locator("#payStatus")).toContainText("Invalid payment link");
    await expect(page.locator("#payNow")).toBeHidden();
  }
});

test("pay now starts the payment and shows the PayTabs form inside the page", async ({ page }) => {
  const state = await mockApi(page, { createDelay: 300 });
  await page.goto("/pay.html?amount=100&currency=aed&ref=Order-55");
  await expect(page.locator("#referenceText")).toHaveText("Order-55");
  await page.locator("#payNow").click();
  await expect(page.locator("#payNow")).toBeDisabled();
  await page.locator("#payNow").click({ force: true }).catch(() => {});
  await expect(page.locator("#payFrame")).toHaveAttribute("src", PAYTABS);
  await expect(page.frameLocator("#payFrame").locator("h1")).toHaveText("PayTabs mock form");
  expect(page.url()).toContain("/pay.html");
  const creates = state.requests.filter((r) => r.path === "/payment/link");
  expect(creates).toHaveLength(1);
  expect(JSON.parse(creates[0].body)).toEqual({ amount: "100", currency: "AED", reference: "Order-55" });
  expect(creates[0].auth).toBeUndefined();
});

test("a redirect URL that is not PayTabs is never loaded", async ({ page }) => {
  await mockApi(page, { createResponse: { status: 201, body: { redirectUrl: "https://evil.example.com/pay", payment: linkPayment("pending") } } });
  await page.goto("/pay.html?amount=100&currency=aed");
  await page.locator("#payNow").click();
  await expect(page.locator("#payMessage")).toContainText("Could not start the payment");
  await expect(page.locator("#frameView")).toBeHidden();
  await expect(page.locator("#payNow")).toBeEnabled();
});

test("server errors are shown and the button can be used again", async ({ page }) => {
  await mockApi(page, { createResponse: { status: 503, body: { message: "Online payment is not available right now. Please try again later." } } });
  await page.goto("/pay.html?amount=100&currency=aed");
  await page.locator("#payNow").click();
  await expect(page.locator("#payMessage")).toHaveText("Online payment is not available right now. Please try again later.");
  await expect(page.locator("#payNow")).toBeEnabled();
});

test("returning from PayTabs polls until the payment is confirmed", async ({ page }) => {
  await mockApi(page, { statusSequence: [linkPayment("pending"), linkPayment("paid", { reference: "Order-55" })] });
  await page.goto(`/pay.html?order=${TOKEN}`);
  await expect(page.locator("#payStatus")).toContainText("Payment successful", { timeout: 10000 });
  await expect(page.locator("#resultTotal")).toHaveText("1,600.00 EGP");
  await expect(page.locator("#resultReference")).toHaveText("Order-55");
  await expect(page.locator("#retryLink")).toBeHidden();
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
  await page.locator("#payNow").click();
  await expect(page.locator("#frameView")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
