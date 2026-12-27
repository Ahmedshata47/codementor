import assert from "node:assert/strict";
import test from "node:test";
import { openApp } from "./helpers.mjs";

const ghost = (page) => page.waitForSelector("#practiceGhost:not(.hidden)");
const completions = (app) => app.calls.filter((c) => c.path === "/api/complete");

test("typed code survives leaving the page", async (t) => {
  const app = await openApp(t);
  await app.page.click("#practiceOpen");
  await app.page.fill("#practiceCode", "my_homework = 42");
  await app.page.locator('[data-lang="dart"]').click();
  await app.page.fill("#practiceCode", "// my dart");
  await app.open();
  await app.page.click("#practiceOpen");
  assert.equal(await app.page.inputValue("#practiceCode"), "// my dart");
  await app.page.locator('[data-lang="python"]').click();
  assert.equal(await app.page.inputValue("#practiceCode"), "my_homework = 42");
});

test("Enter, Tab and arrow keys do what an editor should do", async (t) => {
  const app = await openApp(t, { api: { "/api/complete": () => [200, { completion: " + 999" }] } });
  const { page } = app;
  const code = page.locator("#practiceCode");
  await page.click("#practiceOpen");

  await code.fill("");
  await code.pressSequentially("total = 1");
  await ghost(page);
  await page.keyboard.press("Enter");
  assert.equal(await code.inputValue(), "total = 1\n");

  await code.pressSequentially("other = 2");
  await ghost(page);
  await page.keyboard.press("Tab");
  assert.equal(await code.inputValue(), "total = 1\nother = 2 + 999");

  // Hint list and AI text together: Tab takes the AI text, Enter the hint.
  for (const [key, want] of [["Tab", "le + 999"], ["Enter", "len()"]]) {
    await code.fill("");
    await code.pressSequentially("le");
    await ghost(page);
    await page.waitForSelector("#practiceSuggest:not(.hidden)");
    await page.keyboard.press(key);
    assert.equal(await code.inputValue(), want);
  }

  await page.locator("#ghostModeSelect").evaluate((el) => { el.value = "off"; el.onchange(); });
  await code.fill("");
  await page.keyboard.press("Tab");
  await page.keyboard.type("9");
  assert.equal(await code.inputValue(), "    9");
  await page.keyboard.press("Shift+Tab");
  assert.equal(await code.inputValue(), "9");
  await code.fill("a = 1\n\nb = 2");
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Tab");
  assert.equal(await code.inputValue(), "    a = 1\n\n    b = 2");
  await page.keyboard.press("Control+z");
  assert.equal(await code.inputValue(), "a = 1\n\nb = 2");
  assert.equal(await page.evaluate(() => document.activeElement.id), "practiceCode");
});

test("Enter picks a hint only while a word is being typed", async (t) => {
  const { page } = await openApp(t, { storage: { codementor_ghost_mode: "off" } });
  const code = page.locator("#practiceCode");
  await page.click("#practiceOpen");
  const typeThen = async (start, typed, ...keys) => {
    await code.fill(start);
    await code.pressSequentially(typed);
    for (const key of keys) await page.keyboard.press(key);
    return (await code.inputValue()).slice(start.length);
  };
  const cases = [
    // picks the hint
    ["", "x = le", "x = len()"],
    ["nums = [1]\n", "nums.so", "nums.sort()"],
    ["", "import ma", "import math"],
    // the word is finished: new line
    ["def f(x):\n    ", "return x", "return x\n"],
    ["", "kind = int", "kind = int\n"],
    ["", "import math", "import math\n"],
    ["nums = [1]\n", "nums.append", "nums.append\n"],
    ["for a in b:\n    ", "break", "break\n"],
    // plain text: new line
    ["", "# then sort", "# then sort\n"],
    ["", "s = 'a sort", "s = 'a sort\n"],
  ];
  for (const [start, typed, want] of cases) {
    assert.equal(await typeThen(start, typed, "Enter"), want, typed);
  }
  assert.equal(await typeThen("", "x = le", "Tab"), "x = len()"); // no AI text: Tab picks it too
  const second = await typeThen("", "x = ma", "ArrowDown", "Enter");
  assert.match(second, /^x = \w+(\(\))?$/);
  assert.notEqual(second, await typeThen("", "x = ma", "Enter"));
  assert.equal(await typeThen("", "# sort", "ArrowDown", "Enter").then((v) => v.includes("\n")), false); // chosen on purpose
  assert.equal(await typeThen("", "x = le", "Escape", "Enter"), "x = le\n");
});

test("AI suggestions: options, reuse and errors", async (t) => {
  let answer = [200, { completion: "n(nums)" }];
  const app = await openApp(t, { api: { "/api/complete": () => answer }, storage: { codementor_ghost_model: "openai/gpt-oss-20b" } });
  const { page } = app;
  const code = page.locator("#practiceCode");
  await page.click("#practiceOpen");

  // One line is the default. A model without a key on the server is not used.
  await code.fill("");
  await code.pressSequentially("x = le");
  await ghost(page);
  const request = completions(app).at(-1).body;
  assert.equal(request.mode, "coach");
  assert.equal(request.model, "default");
  assert.ok(await page.locator('#ghostModelSelect option[value="openai/gpt-oss-20b"]').isDisabled());

  // Typing the suggested letters keeps the suggestion without asking again.
  const before = completions(app).length;
  await page.keyboard.type("n(");
  await page.waitForTimeout(600);
  assert.equal(await page.locator("#practiceGhostSuffix").textContent(), "nums)");
  assert.equal(completions(app).length, before);

  answer = [429, { detail: "This AI model is busy." }];
  await code.fill("y = ");
  await page.waitForFunction(() => document.getElementById("practiceState").textContent.includes("busy"));
  assert.match(await page.locator(".rules-hint").textContent(), /busy/);

  await page.locator("#ghostModeSelect").evaluate((el) => { el.value = "off"; el.onchange(); });
  const calls = completions(app).length;
  await code.fill("z = ");
  await page.waitForTimeout(600);
  assert.equal(completions(app).length, calls);
});

test("students who had hints off do not suddenly get AI suggestions", async (t) => {
  const app = await openApp(t, { storage: { codementor_practice_hints: "0" } });
  assert.equal(await app.page.locator("#ghostModeSelect").inputValue(), "off");
});

test("C# shows where the code goes, clears old output and can be cancelled", async (t) => {
  const app = await openApp(t);
  const { page, dialogs } = app;
  const output = page.locator("#practiceOutput");
  const done = () => page.waitForFunction(() => document.getElementById("practiceState").textContent === "Done");
  await page.click("#practiceOpen");
  await page.locator('[data-lang="csharp"]').click();
  assert.match(await page.locator("#practiceNote").textContent(), /wandbox\.org/);
  for (const name of ["Alice", "Bob"]) {
    dialogs.answers.push(name);
    await page.click("#practiceRun");
    await done();
    assert.equal(await output.textContent(), `${name}\nHello!\n`);
  }
  dialogs.answers.push(null);
  await page.click("#practiceRun");
  assert.equal(await output.textContent(), "[stopped]\n");
});

test("Ask tutor keeps the indentation", async (t) => {
  const app = await openApp(t);
  await app.page.click("#practiceOpen");
  await app.page.fill("#practiceCode", "def f(x):\n    # note\n    return `x`");
  await app.page.click("#practiceAskTutor");
  await app.page.click("#send");
  assert.equal(await app.page.locator(".msg.user .md-code").first().textContent(), "def f(x):\n    # note\n    return `x`");
  assert.doesNotMatch(await app.page.locator(".msg.user").textContent(), /Press Run/); // not real output
});
