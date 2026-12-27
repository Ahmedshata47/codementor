import assert from "node:assert/strict";
import test from "node:test";
import { openApp, sse } from "./helpers.mjs";

const ask = async (page, text) => {
  await page.fill("#input", text);
  await page.click("#send");
};

test("a lost session shows the login page and keeps the question", async (t) => {
  let signedIn = true;
  const app = await openApp(t, {
    auth: true,
    storage: { codementor_app_session: "s1" },
    api: {
      "/api/auth/me": () => [200, { email: "a@x" }],
      "/api/chat": () => (signedIn ? [200, sse({ type: "content", text: "Think about it." }, { type: "done" })] : [401, { detail: "Sign in to use the tutor." }]),
    },
  });
  const { page } = app;
  signedIn = false;
  await ask(page, "my question");
  await page.waitForSelector("#loginGate:not(.hidden)");
  assert.match(await page.locator("#loginError").textContent(), /session ended/i);

  signedIn = true;
  await page.evaluate(() => localStorage.setItem("codementor_app_session", "s2"));
  await app.open();
  await page.getByText("Get answer").click();
  await page.getByText("Think about it.").waitFor();
});

test("errors are readable and long chats are cut before sending", async (t) => {
  const messages = Array.from({ length: 90 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: i === 89 ? "(empty response)" : "m" + i }));
  const app = await openApp(t, {
    storage: { codementor_conversations_v1: JSON.stringify([{ id: "c", title: "t", messages, updatedAt: 1 }]) },
    api: { "/api/chat": () => [422, { detail: [{ loc: ["body"], msg: "Text is too long." }] }] },
  });
  await ask(app.page, "newest");
  await app.page.waitForSelector(".error-text");
  assert.equal(await app.page.locator(".error-text").textContent(), "Text is too long.");
  const sent = app.calls.find((c) => c.path === "/api/chat").body.messages;
  assert.equal(sent.length, 40);
  assert.equal(sent.at(-1).content, "newest");
  assert.ok(!sent.some((m) => m.content === "(empty response)"));
});

test("chat text is displayed correctly", async (t) => {
  const app = await openApp(t);
  const html = await app.page.evaluate(() => ({
    kwargs: renderMarkdown("Use `f(**kwargs)` or `g(**kwargs)` and **bold**"),
    code: renderMarkdown("Code:\n```\n# not a heading\nif x:\n    y = 1\n```\nafter"),
    unsafe: renderMarkdown("<img src=x onerror=alert(1)>\n```\n<script>\n```"),
  }));
  assert.equal(html.kwargs, "<p>Use <code>f(**kwargs)</code> or <code>g(**kwargs)</code> and <strong>bold</strong></p>");
  assert.equal(html.code, '<p>Code:</p><pre class="md-code"><code># not a heading\nif x:\n    y = 1</code></pre><p>after</p>');
  assert.ok(!/<img|<script/.test(html.unsafe));
});
