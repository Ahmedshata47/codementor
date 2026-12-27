/* Sending a message, reading the answer stream, and the main buttons. */

// ── SEND + SSE STREAM ─────────────────────────────────────────────────────
async function send() {
  const text = input.value.trim();
  if (!text || controller) return;
  input.value = "";
  autoResize();

  let convo = currentConversation();
  if (!convo) {
    convo = {
      id: uid(),
      title: titleFrom(text),
      messages: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    conversations.push(convo);
    currentId = convo.id;
  } else if (!convo.title) {
    convo.title = titleFrom(text);
  }

  const userIndex = convo.messages.length;
  convo.messages.push({ role: "user", content: text });
  convo.updatedAt = Date.now();
  history = convo.messages;
  chatTitle.textContent = convo.title;
  addUserBubble(text, userIndex);
  saveStore();
  streamAssistant(convo);
}

async function streamAssistant(convo) {
  if (controller) return;
  const convoId = convo.id;
  const parts = addMentorBubble();
  const localController = new AbortController();
  controller = localController;
  setStreaming(true);
  let content = "", reasoning = "", aborted = false;

  const wakeTimer = setTimeout(() => {
    if (controller === localController && !content && !reasoning) {
      parts.status.hidden = false;
      scrollBottom();
    }
  }, 2200);

  const slowTimer = setTimeout(() => {
    if (controller === localController && !content && !reasoning) {
      parts.statusText.textContent = "Still waking the coach…";
      scrollBottom();
    }
  }, 12000);

  const stopWake = () => {
    clearTimeout(wakeTimer);
    clearTimeout(slowTimer);
    parts.status.hidden = true;
  };

  let renderRaf = 0;
  let dirtyContent = false;
  let dirtyReasoning = false;
  const flushRender = (withCursor) => {
    if (renderRaf) {
      cancelAnimationFrame(renderRaf);
      renderRaf = 0;
    }
    if (dirtyReasoning) {
      parts.details.hidden = false;
      parts.details.open = true;
      parts.thinkBody.textContent = reasoning;
      parts.thinkBody.scrollTop = parts.thinkBody.scrollHeight;
      dirtyReasoning = false;
    }
    if (dirtyContent) {
      parts.body.innerHTML = renderMarkdown(content) + (withCursor ? '<span class="cursor"></span>' : "");
      dirtyContent = false;
    }
    scrollBottom();
  };
  const scheduleRender = () => {
    if (renderRaf) return;
    renderRaf = requestAnimationFrame(() => flushRender(true));
  };

  const finalize = () => {
    stopWake();
    if (!aborted) flushRender(false);
    else if (renderRaf) {
      cancelAnimationFrame(renderRaf);
      renderRaf = 0;
    }
    parts.bubble.classList.remove("streaming");
    const cur = parts.body.querySelector(".cursor");
    if (cur) cur.remove();
    if (!content && !reasoning && !parts.errored && !aborted) {
      parts.body.textContent = EMPTY_ANSWER;
    }
    const target = conversations.find((c) => c.id === convoId);
    let assistantIndex = -1;
    if (target && (content || reasoning || (!parts.errored && !aborted))) {
      target.messages.push({ role: "assistant", content: content || EMPTY_ANSWER });
      assistantIndex = target.messages.length - 1;
      target.updatedAt = Date.now();
      if (currentId === convoId) history = target.messages;
    }
    saveStore();
    if (target && currentId === convoId && assistantIndex >= 0 && !parts.errored) {
      attachMentorActions(parts, assistantIndex);
    }
  };

  try {
    const chatHeaders = { "Content-Type": "application/json" };
    if (appSession) chatHeaders.Authorization = "Bearer " + appSession;
    const res = await fetch(BACKEND_URL + "/api/chat", {
      method: "POST",
      headers: chatHeaders,
      body: JSON.stringify({
        messages: convo.messages.filter((m) => m.content !== EMPTY_ANSWER).slice(-MAX_CHAT_MESSAGES),
      }),
      signal: localController.signal,
    });

    stopWake();

    if (res.status === 401) {
      parts.errored = true;
      parts.row.remove();
      requireSignIn("Your session ended. Sign in again to continue. Your chat is saved.");
      return;
    }
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(errorText(data.detail, "Backend returned HTTP " + res.status));
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";

    const handleEvent = (ev) => {
      stopWake();
      if (ev.type === "reasoning") {
        reasoning += ev.text;
        dirtyReasoning = true;
        scheduleRender();
      } else if (ev.type === "content") {
        content += ev.text;
        dirtyContent = true;
        scheduleRender();
      } else if (ev.type === "error") {
        appendError(parts, ev.message, () => retryConversation(convoId));
      }
    };

    const drainFrames = (flushTail) => {
      buf = buf.replace(/\r\n/g, "\n");
      let idx;
      while ((idx = buf.indexOf("\n\n")) !== -1) {
        const frame = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        if (!frame.startsWith("data:")) continue;
        try { handleEvent(JSON.parse(frame.slice(5))); } catch (_) {}
      }
      if (flushTail && buf.trim().startsWith("data:")) {
        try { handleEvent(JSON.parse(buf.trim().slice(5))); } catch (_) {}
        buf = "";
      }
    };

    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        buf += decoder.decode();
        drainFrames(true);
        break;
      }
      buf += decoder.decode(value, { stream: true });
      drainFrames(false);
    }
  } catch (err) {
    stopWake();
    if (err.name === "AbortError") {
      aborted = true;
      parts.body.innerHTML += '<p class="stopped"><em>— stopped —</em></p>';
    } else {
      const message = err.name === "TypeError"
        ? "Could not reach the coach. The server may still be waking up — retry in a few seconds."
        : err.message;
      appendError(parts, message, () => retryConversation(convoId));
    }
  } finally {
    finalize();
    if (controller === localController) {
      setStreaming(false);
      controller = null;
    }
  }
}

// ── INPUT WIRING ──────────────────────────────────────────────────────────
function autoResize() {
  input.style.height = "auto";
  input.style.height = Math.min(input.scrollHeight, 160) + "px";
}

input.addEventListener("input", autoResize);
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
});
sendBtn.onclick = send;
stopBtn.onclick = () => controller && controller.abort();
newChatBtn.onclick = startNewChat;
newChatTopBtn.onclick = startNewChat;
sidebarToggle.onclick = () => {
  if (sidebar.classList.contains("open")) closeSidebar();
  else openSidebar();
};
scrim.onclick = closeSidebar;
practiceOpen.onclick = openPractice;
practiceClose.onclick = () => practiceDialog.close();
if (practiceAskTutor) practiceAskTutor.onclick = askTutorFromPractice;
practiceRun.onclick = runPractice;
practiceReset.onclick = resetPractice;
practiceStop.onclick = () => stopPractice(true);
practiceLangs.forEach((btn) => {
  btn.onclick = () => setPracticeLang(btn.dataset.lang);
});
practiceGitHub.onclick = connectGh;
practicePush.onclick = pushGh;
signOutBtn.onclick = signOutNow;
