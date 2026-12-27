import assert from "node:assert/strict";
import test from "node:test";
import { openApp } from "./helpers.mjs";

const cells = (...codes) => ({
  codementor_python_mode: "notebook",
  codementor_nb_draft_v1: JSON.stringify(codes.map((code, i) => ({ id: "c" + i, code, exec: 7 }))),
});
const idle = (page) => page.waitForFunction(() => !document.getElementById("nbRunAll").disabled);
const output = (page, i = 0) => page.locator(".nb-cell-text").nth(i).textContent();
const label = (page, i = 0) => page.locator(".nb-exec").nth(i).textContent();
const run = async (page, i = 0) => {
  await page.locator(".nb-run-btn").nth(i).click();
  await idle(page);
};

test("Python keeps its variables while the window is closed or another tab is used", async (t) => {
  const app = await openApp(t, { storage: cells("x = 1") });
  const { page } = app;
  await page.click("#practiceOpen");
  assert.equal(await label(page), "In [ ]:"); // nothing has run since the page was loaded
  await run(page);
  assert.equal(await output(page), "run 1\n");

  await page.click("#practiceAskTutor");
  await page.click("#practiceOpen");
  await run(page);
  assert.equal(await output(page), "run 2\n");

  await page.locator('[data-lang="dart"]').click();
  await page.locator('[data-lang="python"]').click();
  await page.locator('[data-py-mode="editor"]').click();
  await page.locator('[data-py-mode="notebook"]').click();
  await run(page);
  assert.equal(await output(page), "run 3\n");
  assert.equal(await label(page), "In [3]:");
});

test("stopping Python says that the variables are gone", async (t) => {
  const app = await openApp(t, { storage: cells("x = 1", "forever") });
  const { page } = app;
  await page.click("#practiceOpen");
  await run(page, 0);
  await page.locator(".nb-run-btn").nth(1).click();
  await page.click("#nbStop");
  assert.equal(await label(page, 0), "In [ ]:");
  assert.equal(await label(page, 1), "In [ ]:");
  assert.match(await page.locator("#notebookNotice").textContent(), /variables are gone/);
  assert.match(await output(page, 1), /\[stopped\]/);
});

test("deleting a waiting cell does not block Run all", async (t) => {
  const app = await openApp(t, { storage: cells("a", "b", "c") });
  const { page } = app;
  await page.click("#practiceOpen");
  await page.evaluate(() => { // in one step, so the second cell is certainly still waiting
    document.getElementById("nbRunAll").click();
    document.querySelectorAll(".nb-cell")[1].querySelector('[title="Delete cell"]').click();
  });
  await idle(page);
  assert.equal(await page.locator(".nb-cell").count(), 2);
  assert.equal(await output(page, 1), "run 2\n");
  assert.equal(await page.locator("#notebookState").textContent(), "Done");
});

test("typed input appears in the running cell", async (t) => {
  const app = await openApp(t, { storage: cells("input()") });
  app.dialogs.answers.push("Alice");
  await app.page.click("#practiceOpen");
  await run(app.page);
  assert.match(await output(app.page), /Alice/);
});
