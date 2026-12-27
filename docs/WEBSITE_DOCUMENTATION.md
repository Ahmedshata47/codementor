# CodeMentor Website Documentation

## Overview
CodeMentor is the official programming coaching platform for the **IEEE Computer Society MNU Student Chapter**. It helps students work through programming problems, understand logic, and discover the right built-in tools without giving full code solutions.

The website combines:
- An AI coaching chat for guided problem-solving
- A Code Practice lab for Python, Dart, Flutter, and C#
- Google sign-in access control for the approved chapter allowlist
- GitHub export for saving practice files to a repository

---

## 1. Sign-In Page
![CodeMentor sign-in page](screenshots/01-login.png)

**What this page does**
- Welcomes users with IEEE CS MNU branding.
- Uses Google sign-in for access.
- Shows **“Welcome”** for first-time visitors and **“Welcome back”** for returning users on the same browser.
- Restricts access to approved chapter emails (allowlist). Unauthorized accounts see a clear access message.

---

## 2. Home / Coaching Workspace
![CodeMentor home page](screenshots/02-home.png)

**What this page does**
- Introduces CodeMentor as a coaching platform (“Code like a thinker”).
- Explains the rule: coaching, logic, and built-ins only — no full code answers.
- Provides starter prompts to help students begin quickly.
- Includes chat history, a new-chat action, and the Code Practice entry point.
- Shows the signed-in user and sign-out control in the top bar.
- Chats are stored in the browser, separately for each account. Signing out offers to delete them, for shared computers.

**Main areas**
- **Sidebar:** IEEE CS MNU identity, New Chat, Practice Code, saved chats, creator credit.
- **Main workspace:** current chat title, conversation area, and message input.

---

## 3. AI Coaching Chat
![CodeMentor chat conversation](screenshots/03-chat.png)

**What this page does**
- Students ask programming questions in plain language.
- CodeMentor responds with step-by-step guidance: problem definition, edge cases, plan, and useful built-in functions.
- The coach avoids writing full solutions; it teaches the student how to solve the problem.
- Responses stream live, and the interface supports normal chat actions (new chat, history, retry/stop during generation).

**Example shown**
- Prompt: “How can I check if a number is prime in Python?”
- Response: explains input/output, edge cases, a divisor plan, and relevant built-ins such as `range()` and `math.isqrt()`.

---

## 4. Code Practice Lab (Python)
![Code Practice Python](screenshots/04-practice-python.png)

**What this page does**
- Opens a dedicated coding workspace inside the website.
- Lets students write code in an editor and run it.
- Supports multiple languages through tabs: **Python, Dart, Flutter, C#**.
- Provides Run/Reset controls and an output panel.

**Python mode**
- Runs Python practice in the browser.
- When input is needed, the app prompts the user (no permanent input widget).
- Suitable for quick algorithm and logic practice.
- Typed code is saved in the browser for each account, so a refresh does not lose it.

**AI suggestions**
- Optional grey suggestions while typing: Tab takes all, Ctrl+→ one word, Alt+] shows another, Esc hides them. Enter picks from the hint list.
- In a notebook, the AI also gets the names and types of the variables, never their values.
- "AI rules" sets the style: Coach (one line, the default), Built-ins only, Copilot (multi-line) or Off.

---

## 5. Code Practice Lab (C#)
![Code Practice C#](screenshots/05-practice-csharp.png)

**What this page does**
- Provides the same premium practice workspace for C#.
- Runs C# code and shows program output/errors in the output panel.
- C# runs on wandbox.org, an outside service, so the code and input are sent there. The page says so.
- Handles console input through prompts when the program needs it.
- Includes GitHub actions in the toolbar (Connect GitHub / Push when connected).

---

## 6. Code Practice Lab (Flutter)
![Code Practice Flutter](screenshots/06-practice-flutter.png)

**What this page does**
- Lets students practice Flutter UI code.
- Shows a preview/output area suited to Flutter work.
- Keeps the same IEEE CS MNU visual style and workflow as other languages.

---

## 7. Mobile Experience
![CodeMentor mobile home](screenshots/07-mobile-home.png)

**What this page does**
- Adapts the same experience for smaller screens.
- Keeps the main actions accessible: menu/history, new chat, and Code Practice.
- Preserves the official chapter branding and readable layout on mobile.

---

## Key Features
- **Official chapter branding:** IEEE Computer Society MNU Student Chapter identity, colors, and logo.
- **Guided AI tutor:** coaching-focused answers that help students think, not copy.
- **Code Practice lab:** Python, Dart, Flutter, and C# in one workspace.
- **Secure access:** Google sign-in with backend allowlist enforcement.
- **GitHub export:** connect GitHub and push practice files to a repository.
- **Responsive design:** works on desktop and mobile.
- **Session-friendly UI:** chat history and returning-user experience.

## User Flow
1. User opens the website and signs in with an approved Google account.
2. User lands on the coaching workspace and starts a new chat or picks a starter prompt.
3. CodeMentor guides the user through the problem-solving process.
4. User opens Code Practice to test ideas in Python/Dart/Flutter/C#.
5. User can connect GitHub and push practice work to a repository.

## Credits
Built by **Ahmed Shata — Head of AI at IEEE CS**.
