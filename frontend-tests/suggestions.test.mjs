import assert from "node:assert/strict";
import test from "node:test";
import { openApp } from "./helpers.mjs";

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// complete: (request body) => suggested text, or [status, answer], or a promise
async function openEditor(t, complete, { mode = "coach", storage = {}, ...options } = {}) {
  const app = await openApp(t, {
    storage: { codementor_ghost_mode: mode, codementor_practice_hints: "0", ...storage },
    api: {
      "/api/complete": async (body) => {
        const answer = await complete(body);
        return Array.isArray(answer) ? answer : [200, { completion: answer, model: body.model }];
      },
    },
    ...options,
  });
  await app.page.click("#practiceOpen");
  const code = app.page.locator("#practiceCode");
  return {
    ...app, code,
    asked: () => app.calls.filter((c) => c.path === "/api/complete").map((c) => c.body),
    ghost: () => app.page.locator("#practiceGhostSuffix").textContent(),
    ghostIs: (text) => app.page.waitForFunction((want) => document.getElementById("practiceGhostSuffix").textContent === want, text),
    type: async (text) => { await code.fill(""); await code.pressSequentially(text); },
  };
}

test("a late answer is used when it still fits, without asking again", async (t) => {
  const { page, type, asked, ghostIs } = await openEditor(t, () => pause(700).then(() => "len(nums)"));
  await type("x = ");
  await page.waitForTimeout(350); // the question is on its way
  await page.keyboard.type("le");
  await ghostIs("n(nums)");
  await page.waitForTimeout(700);
  assert.equal(asked().length, 1);
});

test("one question at a time, and a new one when the answer does not fit", async (t) => {
  let open = 0;
  let most = 0;
  const { page, type, asked, ghostIs } = await openEditor(t, async (body) => {
    most = Math.max(most, ++open);
    await pause(600);
    open -= 1;
    return body.prefix.endsWith("max(") ? "a, b)" : "len(nums)";
  });
  await type("x = ");
  await page.waitForTimeout(300);
  await page.keyboard.type("max(", { delay: 60 });
  await ghostIs("a, b)");
  assert.equal(most, 1);
  assert.equal(asked().length, 2);
});

test("Ctrl+Right takes one word", async (t) => {
  const { page, code, type, asked, ghostIs } = await openEditor(t, () => "alpha + beta");
  await type("x = ");
  await ghostIs("alpha + beta");
  await page.keyboard.press("Control+ArrowRight");
  assert.equal(await code.inputValue(), "x = alpha");
  await ghostIs(" + beta");
  await page.keyboard.press("Control+ArrowRight");
  await page.keyboard.press("Tab");
  assert.equal(await code.inputValue(), "x = alpha + beta");
  await page.waitForTimeout(600);
  assert.equal(asked().length, 1);
  await page.keyboard.press("Control+z");
  assert.equal(await code.inputValue(), "x = alpha +"); // only the last piece, not what was typed
});

test("Alt+] shows another suggestion", async (t) => {
  const answers = ["one", "two", ""];
  const { page, type, asked, ghostIs } = await openEditor(t, (body) => answers[(body.avoid || []).length]);
  await type("x = ");
  await ghostIs("one");
  await page.keyboard.press("Alt+BracketRight");
  await ghostIs("two");
  assert.deepEqual(asked().at(-1).avoid, ["one"]);
  await page.keyboard.press("Alt+BracketLeft");
  await ghostIs("one");
  await page.keyboard.press("Alt+BracketRight");
  await ghostIs("two");
  assert.equal(asked().length, 2);
  await page.keyboard.press("Alt+BracketRight");
  await page.waitForFunction(() => document.getElementById("practiceState").textContent === "No other suggestion");
  await ghostIs("two");
});

test("Copilot goes on with the next line after Tab, Coach does not", async (t) => {
  const answer = (body) => (body.prefix.endsWith("def f(") ? "x):" : body.prefix.endsWith("x):\n    ") ? "return x" : "");
  const copilot = await openEditor(t, answer, { mode: "copilot" });
  await copilot.type("def f(");
  await copilot.ghostIs("x):");
  await copilot.page.keyboard.press("Tab");
  await copilot.ghostIs("\n    return x");
  await copilot.page.keyboard.press("Enter"); // a normal new line, and the suggestion stays
  await copilot.ghostIs("return x");
  await copilot.page.keyboard.press("Tab");
  assert.equal(await copilot.code.inputValue(), "def f(x):\n    return x");

  const coach = await openEditor(t, answer);
  await coach.type("def f(");
  await coach.ghostIs("x):");
  await coach.page.keyboard.press("Tab");
  await coach.page.waitForTimeout(700);
  assert.equal(coach.asked().length, 1);
});

test("suggestions between brackets and above other code", async (t) => {
  const { page, code, type, ghostIs } = await openEditor(t, (body) => (body.prefix.endsWith("print(") ? "x" : "a = 1\nb = 2"), {
    mode: "copilot", storage: { codementor_practice_hints: "1" },
  });
  await type("pri");
  await page.keyboard.press("Enter"); // the hint gives print() with the cursor inside
  await ghostIs("x");
  assert.equal(await page.locator("#practiceGhostRest").textContent(), ")");
  await page.keyboard.press("Tab");
  assert.equal(await code.inputValue(), "print(x)");

  await code.fill("\nprint(a)");
  await page.keyboard.press("Control+Home");
  await page.keyboard.type("#x");
  await page.keyboard.press("Enter");
  await ghostIs("a = 1\nb = 2");
  assert.ok(await code.evaluate((el) => el.classList.contains("is-ghosting")));
  await page.keyboard.press("Escape");
  assert.ok(!(await code.evaluate((el) => el.classList.contains("is-ghosting"))));
  assert.equal(await code.inputValue(), "#x\n\nprint(a)");
});

test("no questions inside comments and strings, or right after an error", async (t) => {
  let fail = false;
  const { page, type, asked, ghostIs } = await openEditor(t, () => (fail ? [429, { detail: "The AI models are busy." }] : "y"));
  await type("# explain the ");
  await page.waitForTimeout(600);
  await type("s = 'hello ");
  await page.waitForTimeout(600);
  assert.equal(asked().length, 0);
  await type("x = ");
  await ghostIs("y");
  fail = true;
  await type("z = ");
  await page.waitForFunction(() => document.getElementById("practiceState").textContent.includes("busy"));
  await type("w = ");
  await page.waitForTimeout(600);
  assert.equal(asked().length, 2);
});

test("the page says when another model answered", async (t) => {
  const { page, type, ghostIs } = await openEditor(t, () => [200, { completion: "y", model: "openai/gpt-oss-20b" }]);
  await type("x = ");
  await ghostIs("y");
  assert.match(await page.locator(".rules-hint").textContent(), /busy, using GPT-OSS 20B/);
});

test("a notebook tells the AI which variables exist", async (t) => {
  const { page, asked } = await openEditor(t, () => "", {
    storage: { codementor_python_mode: "notebook", codementor_nb_draft_v1: JSON.stringify([{ id: "a", code: "df = 1" }, { id: "b", code: "" }]) },
  });
  const ask = async (text) => {
    const before = asked().length;
    await page.locator(".nb-cell-code").nth(1).fill(text);
    for (let i = 0; i < 40 && asked().length === before; i++) await page.waitForTimeout(50);
    return asked().at(-1).variables;
  };
  assert.equal(await ask("x = "), "");
  await page.locator(".nb-run-btn").first().click();
  await page.waitForFunction(() => !document.getElementById("nbRunAll").disabled);
  assert.match(await ask("y = "), /^df: DataFrame/);
  await page.click("#nbRestart");
  assert.equal(await ask("z = "), "");
});

test("Enter, Backspace and closing brackets keep the indentation right", async (t) => {
  const { page, code } = await openEditor(t, () => "", { mode: "off" });
  const typed = async (text, ...keys) => {
    await code.fill("");
    for (const line of text.split("\n")) {
      if (await code.inputValue()) await page.keyboard.press("Enter");
      await page.keyboard.type(line);
    }
    for (const key of keys) await page.keyboard.press(key);
    return code.inputValue();
  };
  assert.equal(await typed("def f(x):\nif x:\nreturn 1\nreturn 2\nf(1)"), "def f(x):\n    if x:\n        return 1\n    return 2\nf(1)");
  assert.equal(await typed("if x:  # why\npass"), "if x:  # why\n    pass");
  assert.equal(await typed("# note:\nx = 1"), "# note:\nx = 1");
  assert.equal(await typed("nums = [\n1,\n]"), "nums = [\n    1,\n]");
  assert.equal(await typed("if x:\n", "Backspace"), "if x:\n");
  assert.equal(await typed("f()", "ArrowLeft", "Enter"), "f(\n    \n)");
  await page.locator('[data-lang="csharp"]').click();
  assert.equal(await typed("void F() {\nif (x) {\nG();\n}\n}"), "void F() {\n    if (x) {\n        G();\n    }\n}");
  await page.keyboard.press("Control+z");
  assert.notEqual(await code.inputValue(), "void F() {\n    if (x) {\n        G();\n    }\n}");
});
