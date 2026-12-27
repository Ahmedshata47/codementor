import assert from "node:assert/strict";
import test from "node:test";
import { openApp } from "./helpers.mjs";

const people = { "s-anna": "anna@x", "s-omar": "omar@x" };
const api = {
  "/api/auth/me": (_, req) => {
    const email = people[(req.headers.authorization || "").replace("Bearer ", "")];
    return email ? [200, { email }] : [401, { detail: "Not signed in." }];
  },
};
const lastNonce = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("codementor_login_nonces")).at(-1));

test("only a login started in this browser is accepted", async (t) => {
  const app = await openApp(t, { auth: true, api });
  await app.open("#auth=s-anna&nonce=somebody-elses");
  assert.ok(await app.gateShown());
  assert.match(await app.page.locator("#loginError").textContent(), /did not start in this browser/);
  assert.equal(await app.page.evaluate(() => localStorage.getItem("codementor_app_session")), null);

  const nonce = await lastNonce(app.page);
  await app.open(`#auth=s-anna&nonce=${nonce}`);
  assert.ok(!(await app.gateShown()));
  assert.equal(await app.page.locator("#userEmail").textContent(), "anna@x");
});

test("only a GitHub login started in this browser is accepted", async (t) => {
  const app = await openApp(t);
  const button = app.page.locator("#practiceGitHub");
  await app.open("#gh=stranger&client=whatever");
  assert.match(await button.textContent(), /Connect GitHub/);

  await app.page.evaluate(() => localStorage.setItem("codementor_gh_client", "mine"));
  await app.open("#gh=stranger&client=whatever");
  assert.match(await button.textContent(), /Connect GitHub/);

  await app.page.evaluate(() => localStorage.setItem("codementor_gh_client", "mine"));
  await app.open("#gh=ok&client=mine");
  await app.page.waitForFunction(() => document.getElementById("practiceGitHub").textContent.includes("student-gh"));
});

test("each account sees only its own chats and code", async (t) => {
  const chat = JSON.stringify([{ id: "c", title: "Anna's old chat", messages: [{ role: "user", content: "hi" }], updatedAt: 1 }]);
  // The chat was saved before accounts were separated: the first to sign in keeps it.
  const app = await openApp(t, { auth: true, api, storage: { codementor_app_session: "s-anna", codementor_conversations_v1: chat } });
  const { page } = app;
  const chats = () => page.locator(".history-open").allTextContents();
  const signIn = async (session) => app.open(`#auth=${session}&nonce=${await lastNonce(page)}`);
  assert.deepEqual(await chats(), ["Anna's old chat"]);
  await page.click("#practiceOpen");
  await page.fill("#practiceCode", "anna_homework = 1");
  await page.click("#practiceClose");

  app.dialogs.answers.push(null); // Cancel = keep the data
  await page.click("#signOut");
  await page.waitForSelector("#loginGate:not(.hidden)");
  assert.deepEqual(await chats(), []);
  assert.equal(await page.inputValue("#practiceCode"), "");

  await signIn("s-omar");
  assert.deepEqual(await chats(), []);
  assert.ok(!(await page.inputValue("#practiceCode")).includes("anna"));
  app.dialogs.answers.push(null);
  await page.click("#signOut");
  await page.waitForSelector("#loginGate:not(.hidden)");

  await signIn("s-anna");
  assert.deepEqual(await chats(), ["Anna's old chat"]);
  assert.equal(await page.inputValue("#practiceCode"), "anna_homework = 1");
  app.dialogs.answers.push(""); // OK = delete the data
  await page.click("#signOut");
  await page.waitForSelector("#loginGate:not(.hidden)");
  const left = await page.evaluate(() => JSON.stringify(localStorage));
  assert.ok(!left.includes("anna_homework") && !left.includes("old chat"));
});

test("a server problem does not sign the student out", async (t) => {
  const app = await openApp(t, { auth: true, storage: { codementor_app_session: "s-anna" }, api: { "/api/auth/me": () => [502, {}] } });
  assert.ok(await app.gateShown());
  assert.equal(await app.page.evaluate(() => localStorage.getItem("codementor_app_session")), "s-anna");
});
