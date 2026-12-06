import { test, expect } from "@playwright/test";

async function openWorkspace(page) {
  await page.goto("/");
  await expect(page.locator(".connection")).toHaveText("Server connected");
  await expect(page.locator(".wallet")).toContainText("10,000.00");
}

async function ledger(page) {
  return page.evaluate(async () => {
    const response = await fetch("/api/transactions", { cache: "no-store" });
    if (!response.ok) throw new Error("Could not read the demo ledger");
    return response.json();
  });
}

async function waitForWorker(page) {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise((resolve) => navigator.serviceWorker.addEventListener("controllerchange", resolve, { once: true }));
    }
  });
}

test("practice queue leaves balances unchanged until reconnect settles one transfer", async ({ page }) => {
  await openWorkspace(page);
  await page.getByRole("switch").check();
  await page.getByLabel(/^Amount/).fill("23.45");
  await page.getByRole("button", { name: /Save to the queue/ }).click();
  await expect(page.locator(".outcome.queued")).toHaveCount(1);
  await expect(page.locator(".wallet")).toContainText("10,000.00");
  expect(await ledger(page)).toEqual([]);

  await page.getByRole("switch").uncheck();
  await expect(page.locator(".outcome.confirmed")).toHaveCount(1);
  await expect(page.locator(".wallet")).toContainText("9,976.55");
  const entries = await ledger(page);
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({ amount: 23.45, status: "SETTLED" });
});

test("real offline reload preserves the queue and reconnect settles it", async ({ page, context }) => {
  await openWorkspace(page);
  await waitForWorker(page);
  await context.setOffline(true);
  await expect(page.locator(".connection")).toHaveText("No internet");
  await page.getByLabel(/^Amount/).fill("12.34");
  await page.getByRole("button", { name: /Save to the queue/ }).click();
  await expect(page.locator(".outcome.queued")).toHaveCount(1);

  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Try it yourself" })).toBeVisible();
  await expect(page.locator(".outcome.queued")).toHaveCount(1);
  await expect(page.locator(".connection")).toHaveText("No internet");

  await context.setOffline(false);
  await expect(page.locator(".outcome.confirmed")).toHaveCount(1);
  await expect(page.locator(".wallet")).toContainText("9,987.66");
  expect(await ledger(page)).toHaveLength(1);
  // Private account/ledger responses must never be stored in Cache Storage.
  const cachedPaths = await page.evaluate(async () => {
    const paths = [];
    for (const key of await caches.keys()) {
      for (const request of await (await caches.open(key)).keys()) paths.push(new URL(request.url).pathname);
    }
    return paths;
  });
  expect(cachedPaths.some((path) => path.startsWith("/api/"))).toBe(false);
});

test("lost creation response reuses the same request and settles only once", async ({ page }) => {
  await openWorkspace(page);
  const requests = [];
  const packets = [];
  await page.route("**/api/demo/send", async (route) => {
    requests.push(route.request().postDataJSON());
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    packets.push((await response.json()).packetId);
    if (requests.length === 1) {
      // The server has created the packet, but the browser never receives its ID.
      await route.abort("failed");
    } else {
      await route.fulfill({ response });
    }
  });
  await page.getByLabel(/^Amount/).fill("19.99");
  await page.getByRole("button", { name: /Send practice payment/ }).click();
  await expect(page.locator(".outcome.queued")).toHaveCount(1);
  const sync = page.getByRole("button", { name: /Sync queue/ });
  await expect(sync).toBeEnabled();
  await sync.click();
  await expect(page.locator(".outcome.confirmed")).toHaveCount(1);
  expect(requests).toHaveLength(2);
  expect(requests[0].clientRequestId).toBeTruthy();
  expect(requests[1].clientRequestId).toBe(requests[0].clientRequestId);
  expect(packets[1]).toBe(packets[0]);
  await expect(page.locator(".wallet")).toContainText("9,980.01");
  expect(await ledger(page)).toHaveLength(1);
});

test("separate browser sessions cannot see or debit each other's workspace", async ({ page, browser, baseURL }) => {
  await openWorkspace(page);
  const otherContext = await browser.newContext({ baseURL });
  try {
    const other = await otherContext.newPage();
    await openWorkspace(other);
    const firstIdentity = await page.evaluate(async () => (await fetch("/api/auth/me")).json());
    const otherIdentity = await other.evaluate(async () => (await fetch("/api/auth/me")).json());
    expect(firstIdentity.accountVpa).not.toBe(otherIdentity.accountVpa);

    const forbidden = await other.evaluate(async (senderVpa) => {
      const accounts = await (await fetch("/api/accounts")).json();
      const response = await fetch("/api/demo/send", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ senderVpa, receiverVpa: accounts[1].vpa, amount: 1, clientRequestId: crypto.randomUUID() })
      });
      return response.status;
    }, firstIdentity.accountVpa);
    expect(forbidden).toBe(403);

    await page.getByLabel(/^Amount/).fill("5");
    await page.getByRole("button", { name: /Send practice payment/ }).click();
    await expect(page.locator(".outcome.confirmed")).toHaveCount(1);
    expect(await ledger(page)).toHaveLength(1);
    expect(await ledger(other)).toEqual([]);
    await other.reload();
    await expect(other.locator(".wallet")).toContainText("10,000.00");
  } finally {
    await otherContext.close();
  }
});
