/* Google sign-in and sign-out. */

function showLoginError(message) {
  if (!loginError) return;
  if (message) {
    if (loginWait) loginWait.classList.add("hidden");
    loginError.textContent = message;
    loginError.classList.remove("hidden");
  } else {
    loginError.textContent = "";
    loginError.classList.add("hidden");
  }
}

function updateSignInUi() {
  if (userEmail) userEmail.classList.toggle("hidden", !appSession);
  if (signOutBtn) signOutBtn.classList.toggle("hidden", !appSession);
}

function renderGoogleButton() {
  if (!window.google || !window.google.accounts || !window.google.accounts.id) {
    showLoginError("Could not load Google sign-in.");
    return;
  }
  const gsiConfig = {
    client_id: authConfig.google_client_id,
    callback: onGoogleCredential,
    ux_mode: "redirect",
    login_uri: BACKEND_URL + "/api/auth/google/callback",
  };
  if (authConfig.google_nonce) gsiConfig.nonce = authConfig.google_nonce;
  window.google.accounts.id.initialize(gsiConfig);
  window.google.accounts.id.renderButton(document.getElementById("googleBtn"), {
    theme: "filled_black",
    size: "large",
    text: "signin_with",
    width: 260,
  });
  if (loginWait) loginWait.classList.add("hidden");
}

let _googleScriptPromise = null;
function loadGoogleScript() {
  if (window.google && window.google.accounts) {
    renderGoogleButton();
    return Promise.resolve();
  }
  if (_googleScriptPromise) return _googleScriptPromise;
  _googleScriptPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector('script[src="https://accounts.google.com/gsi/client"]');
    if (existing) {
      existing.addEventListener('load', () => { renderGoogleButton(); resolve(); }, { once: true });
      existing.addEventListener('error', () => { _googleScriptPromise = null; showLoginError("Could not load Google sign-in."); reject(new Error('gsi')); }, { once: true });
      return;
    }
    const script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    script.onload = () => { renderGoogleButton(); resolve(); };
    script.onerror = () => { _googleScriptPromise = null; showLoginError("Could not load Google sign-in."); reject(new Error('gsi')); };
    document.head.appendChild(script);
  });
  return _googleScriptPromise;
}

// Every sign-in must carry back a code this browser asked for. That way a link
// with somebody else's session in it is ignored.
function rememberLoginNonce(nonce) {
  if (!nonce) return;
  const known = readJson(LOGIN_NONCES_KEY);
  const list = (Array.isArray(known) ? known : []).filter((n) => n !== nonce);
  writeStore(LOGIN_NONCES_KEY, JSON.stringify([...list, nonce].slice(-10))); // several tabs may be open
}

function isOwnLogin(nonce) {
  const known = readJson(LOGIN_NONCES_KEY);
  if (!nonce || !Array.isArray(known) || !known.includes(nonce)) return false;
  writeStore(LOGIN_NONCES_KEY, JSON.stringify(known.filter((n) => n !== nonce)));
  return true;
}

async function loadAuthConfig() {
  try {
    const res = await fetch(BACKEND_URL + "/api/auth/config");
    if (!res.ok) return false;
    authConfig = await res.json();
  } catch (_) {
    return false;
  }
  rememberLoginNonce(authConfig.google_nonce);
  syncGhostRulesUi();
  return true;
}

// The session is gone (expired, or the server forgot it): go back to the login page.
async function requireSignIn(message) {
  clearAppSession();
  await loadAuthConfig(); // the login code from page load may be too old by now
  showLoginGate(message, true);
}

function clearAppSession() {
  appSession = null;
  try { localStorage.removeItem(APP_SESSION_KEY); } catch (_) {}
  if (userEmail) userEmail.textContent = "";
  updateSignInUi();
}

function showLoginGate(message, isError) {
  // An open dialog is always drawn on top, so it would hide the login page.
  if (practiceDialog.open) practiceDialog.close();
  if (loginGate) loginGate.classList.remove("hidden");
  if (message) {
    if (isError) showLoginError(message);
    else {
      showLoginError("");
      if (loginWait) {
        loginWait.textContent = message;
        loginWait.classList.remove("hidden");
      }
    }
  } else {
    const hasError = loginError && !loginError.classList.contains("hidden");
    if (loginWait && !hasError) loginWait.classList.remove("hidden");
  }
  if (!authConfig.google_client_id && authConfig.require_auth) {
    showLoginError("Google sign-in is not configured on the server.");
    return;
  }
  loadGoogleScript().catch(() => showLoginError("Could not load Google sign-in."));
}

async function onGoogleCredential(response) {
  showLoginError("");
  try {
    const res = await fetch(BACKEND_URL + "/api/auth/google", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        credential: response.credential,
        nonce: authConfig.google_nonce || "",
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(errorText(data.detail, "Sign-in failed."));
    appSession = data.session;
    try {
      localStorage.setItem(APP_SESSION_KEY, appSession);
    } catch (_) {}
    if (userEmail) userEmail.textContent = data.email || "";
    if (loginGate) loginGate.classList.add("hidden");
    updateSignInUi();
    openAccount(data.email);
  } catch (err) {
    showLoginError(String(err && err.message ? err.message : err));
  }
}

function handleAuthReturn() {
  const hash = location.hash.startsWith("#") ? location.hash.slice(1) : "";
  if (!hash) return false;
  const params = new URLSearchParams(hash);
  const sid = params.get("auth");
  const error = params.get("auth_error");
  if (!sid && !error) return false;
  window.history.replaceState(null, "", location.pathname + location.search);

  if (sid && !isOwnLogin(params.get("nonce"))) {
    showLoginError("That sign-in did not start in this browser. Please sign in here.");
    return false;
  }
  if (sid) {
    appSession = sid;
    writeStore(APP_SESSION_KEY, sid);
  }
  updateSignInUi();
  if (error) showLoginError(error);
  return true;
}

async function signOutNow() {
  const session = appSession;
  const deleteData = window.confirm(
    "Also delete your chats and code from this computer?\n\n" +
    "OK = delete them (best on a shared computer)\nCancel = keep them for your next sign-in"
  );
  if (deleteData) userDataKeys().forEach((base) => dropStore(userKey(base)));
  if (controller) controller.abort();
  if (practiceDialog.open) practiceDialog.close();
  if (practiceWorker) stopPractice(false); // its variables belong to this student
  disconnectGh();
  clearAppSession();
  closeAccount();
  if (session) {
    fetch(BACKEND_URL + "/api/auth/logout", {
      method: "POST",
      headers: { Authorization: "Bearer " + session },
    }).catch(() => {});
  }
  await loadAuthConfig();
  showLoginGate();
}

function serverUnreachable() {
  const title = document.getElementById("loginTitle");
  if (title) title.textContent = "Can't reach server";
  showLoginError("The server did not answer. Check your connection and refresh in a minute.");
  if (loginGate) loginGate.classList.remove("hidden");
}

// Returns true once the student can use the app.
async function initAuth() {
  if (!(await loadAuthConfig())) {
    serverUnreachable();
    return false;
  }
  let email = "";
  if (authConfig.require_auth) {
    if (!appSession) {
      showLoginGate();
      return false;
    }
    let res = null;
    try {
      res = await fetch(BACKEND_URL + "/api/auth/me", { headers: { Authorization: "Bearer " + appSession } });
    } catch (_) {}
    if (res && res.status === 401) {
      clearAppSession();
      showLoginGate();
      return false;
    }
    if (!res || !res.ok) {
      serverUnreachable(); // keep the session: it may be fine once the server is back
      return false;
    }
    email = (await res.json()).email || "";
    if (userEmail) userEmail.textContent = email;
    writeStore("codementor_signed_before", "1");
  }
  openAccount(email);
  if (loginGate) loginGate.classList.add("hidden");
  updateSignInUi();
  return true;
}
