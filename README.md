# Taraksh's Chatbot

A browser-based AI assistant for chat, coding, web searches, weather updates, image previews, voice input, calculations, and conversation history. The project is a lightweight static website built with HTML, CSS, and vanilla JavaScript.

## Features

- **Smart chat mode** powered by Groq
- **Normal mode** with built-in browser responses and web search helpers
- **Agent-first app builder** with live build activity, a sandboxed app preview, and a read-only generated-code viewer
- **Multi-file app generation** from a natural-language request, with project ZIP export
- **Open VSX extensions panel** for searching and downloading compatible VSIX packages
- **Project Agent** that generates complete, visually polished applications across multiple files and gives each project a fitting name
- **Browser preview** for generated HTML apps, isolated in a sandboxed frame
- **Calculator** with keyboard-friendly controls
- **Weather updates** using Open-Meteo
- **Web search** using DuckDuckGo
- **Image understanding, previews, and text-to-image generation**
- **Voice input** and text-to-speech replies where supported by the browser
- **Conversation history** with AI-generated titles for Smart mode chats, summaries, likes, plain-text and Markdown downloads, print-ready PDF export, themes, fonts, and message customization
- **Collapsible sidebar** with icon-led workspace shortcuts, a New chat action, and a scrollable Recents list with per-chat deletion
- **Guest mode** with conversations saved in this browser
- **Clerk sign-in** with per-account conversation history stored in Cloudflare D1
- **Up to 1,000 saved chats** per guest browser or signed-in account

## Screenshots

| Desktop | Mobile |
| --- | --- |
| ![Taraksh GPT on desktop](screenshots/chat-desktop.png) | ![Taraksh GPT on mobile](screenshots/chat-mobile.png) |

## How the app is built

The project is a static, browser-first application with a small server-side proxy:

- **Frontend:** `index.html` contains the page markup, styles, and vanilla JavaScript. It manages the interface, chat state, local guest storage, exports, browser features, and calls to external services. Monaco is loaded from a pinned jsDelivr release for read-only inspection; a read-only text viewer remains available if the CDN cannot load. There is no bundler or compile step.
- **Public configuration:** `config.js` supplies the deployed Worker URL and Clerk publishable key. These values are visible to website visitors and must never contain private API keys or secrets.
- **Backend:** `worker.js` runs on Cloudflare Workers. It proxies Smart mode requests to Groq and AI Studio requests to OpenRouter, generates images with Workers AI, verifies Clerk session tokens, and accesses D1 for account history.
- **Account database:** `schema.sql` defines the D1 tables for Clerk users and saved chats.
- **Deployment configuration:** `wrangler.toml` names the Worker and declares its `CHAT_HISTORY` D1 and `AI` Workers AI bindings.

### Request and data flow

| Feature | Flow |
| --- | --- |
| Smart chat and AI titles | Browser → `POST /` on the Worker → Groq Chat Completions API; text chat can use Groq browser search for fresh information |
| Image understanding | Browser resizes and compresses the image → Worker → Groq vision model |
| Image generation | Browser → `POST /api/images/generate` → Cloudflare Workers AI (`@cf/black-forest-labs/flux-1-schnell`) |
| Clerk sign-in | Browser → Clerk JavaScript SDK; browser sends a Clerk session token to the Worker for verification |
| Signed-in history | Browser → Worker `/api/chats...` → Cloudflare D1, scoped to the verified account |
| Guest history | Browser → this browser's `localStorage`; it is not uploaded unless the user signs in and history migration runs |
| AI Studio requests | User's explicit app prompt and relevant project files → Worker → OpenRouter; generated files stay in browser memory and can be exported locally as a ZIP |
| Extension search | Browser → Open VSX search API; VSIX packages are downloaded from Open VSX and are not installed or run in this app |
| Normal-mode web search and weather | Browser → DuckDuckGo and Open-Meteo |
| Project ZIP | Browser loads pinned JSZip from jsDelivr and creates the archive locally; project contents are not uploaded to the CDN |

The Worker applies the configured `ALLOWED_ORIGIN` check to API requests and returns CORS headers for approved origins. Browser code does not receive the Groq or OpenRouter API keys or Clerk secret key.

### Main interface and conversation behavior

- The sidebar can collapse and expand; its state is retained in browser storage. **Recents** has its own scroll area so a long history does not push other navigation offscreen. The scrollbar is hidden visually while scrolling remains enabled.
- Starting a chat creates a separate conversation ID. Recent sessions are sorted by last update and can be reopened or deleted. Deletion asks for confirmation.
- Guest chats are stored locally. Signed-in chats are stored in D1 and can be loaded on another device after sign-in. Existing guest chats are migrated to the account on sign-in.
- Each guest browser and each signed-in account can save up to **1,000 chats**. At the limit, creating another chat is blocked and the app asks the user to delete a session from Recents. Paid upgrades are not currently available. The Worker enforces the account limit when saving, including concurrent create attempts.
- In Smart mode, after the first exchange the app makes a separate Groq request to create a concise session title. If title generation fails, the first prompt is used as a fallback; old chats with that fallback title retry title generation when opened in Smart mode. Normal mode does not request AI titles.
- Markdown tables and inline formatting in assistant replies are rendered in the chat. The application stores message content so history can be restored and exported.
- TXT and Markdown exports download the current conversation. PDF uses the browser print dialog; choose **Save as PDF**. Generated images are included in saved history and supported exports.
- The **AI Studio** workspace is centered on the App Builder. Its empty preview introduces the **Plan → Build → Debug → Run** workflow; generated apps appear there when ready. Each request follows **Plan → Build → Debug → Run → Inspect**: the agent plans the user flows and visual direction, builds the app, performs a thorough static review, runs browser-ready HTML in the sandbox, then inspects rendered text, layout/style samples, accessibility indicators, and runtime errors. When needed, it makes one focused post-run repair and reruns the preview. The inspection is a DOM/runtime report, not a pixel screenshot. The **Activity** tab lists files sent as request context, exact files created or updated, and preview files. The model does not provide per-file read telemetry, and the agent has no terminal or shell access, so command execution is reported as none. Activity summaries do not expose private model reasoning.
- **Preview** runs generated HTML in a sandboxed frame. **Code** shows generated files in a read-only Monaco viewer; users cannot edit source directly. Use **Export** to download the project ZIP.
- **AI Studio code review, Code Agent, and Build app** send the explicit prompt and relevant project files to OpenRouter through the Worker. App files are generated and reviewed in separate requests to support larger projects; transient rate limits are retried, and truncated responses are never applied or run. For a new app, the agent selects a concise project name and uses a polished, product-appropriate visual design by default; existing names are preserved unless the user asks to change them. Unmentioned files are preserved, and generated files remain in browser memory until exported. When no framework is specified, the agent is asked to create a browser-runnable `index.html` app when practical.
- The **Open VSX** panel searches the Open VSX registry and links to package downloads/details. This static Monaco app cannot install or run VS Code extensions; install a downloaded VSIX in a compatible desktop IDE.
- Voice recognition, speech synthesis, image understanding, and network-backed services depend on browser support and connectivity. Image understanding requires the configured Worker and Groq vision-model availability.

### Saved data and limits

- A chat record contains an ID, title, messages, and creation/update timestamps. Messages store a role and text, optional feedback, and optional generated-image data.
- The Worker accepts at most 500 messages per chat and 750,000 UTF-8 bytes of serialized messages per chat. Generated JPEG data URLs are limited to 160,000 characters each by the Worker; the browser compresses generated images to a smaller size before saving.
- The 1,000-chat limit is a count limit, not a promise that a browser's storage quota can hold 1,000 large chats. Browser storage may run out earlier, especially for image-heavy conversations.
- The Worker verifies Clerk-signed session tokens against the Clerk instance's public signing keys before accessing account history.

## Groq configuration

The app sends Smart mode requests to the configured Cloudflare Worker, which proxies them to:

`https://api.groq.com/openai/v1/chat/completions`

Smart text chat uses `openai/gpt-oss-20b`, which supports Groq's built-in browser search and is currently the lowest-priced publicly listed production model with that capability ($0.075 per million input tokens and $0.30 per million output tokens; see [Groq's current model pricing](https://console.groq.com/docs/models)). Browser search is enabled for text chats, and the model uses it when the question needs current information. Image understanding uses a separate vision-capable model. Do not put a Groq key in `index.html`, GitHub Pages, or `config.js`. Deploy `worker.js`, store the key in the Worker secret `GROQ_API_KEY`, and set only the proxy URL in `config.js`.

The Worker forwards the model, messages, temperature, and completion-token settings it needs. It does not expose the Groq credential to the browser.

## OpenRouter configuration

AI Studio code review, Code Agent, and app-building requests use the OpenRouter Chat Completions API through the configured Cloudflare Worker:

`https://openrouter.ai/api/v1/chat/completions`

The Worker uses DeepSeek V4.1 Flash (`deepseek/deepseek-v4.1-flash-1017`), a non-Pro coding model with a 1M-token context. OpenRouter currently lists it at $0.02 per million input tokens and $0.20 per million output tokens; provider pricing can vary. AI Studio processes files in separate requests and allows up to 99,999 completion tokens per request. The Worker reads the private `OPENROUTER_API_KEY` secret. Add it under **Settings → Variables and Secrets** in Cloudflare. Do not put an OpenRouter key in `index.html`, GitHub Pages, or `config.js`. AI Studio uses the same public `GROQ_PROXY_URL` Worker base URL, while Smart chat and image understanding continue to use Groq.

## Image generation

In chat, ask for an image (for example, **“Generate an image of a dog”**). The Worker uses Cloudflare Workers AI with `@cf/black-forest-labs/flux-1-schnell`; `wrangler.toml` configures the required `AI` binding. If deploying from the Cloudflare dashboard, add a **Workers AI** binding named `AI` under the Worker’s **Settings → Bindings**, then deploy.

Workers AI currently includes a free daily allocation of 10,000 Neurons. Requests beyond that allocation may require a paid Workers plan; check [current pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/). Image prompts are sent to Cloudflare, and generated images are compressed and saved with the conversation.

## GitHub Pages deployment, step by step

1. Create API keys in the Groq and OpenRouter consoles. Do not share or paste them into GitHub.
2. Open Cloudflare Dashboard, then go to **Workers & Pages**.
3. Select **Create**, **Start with Hello World**, and name the Worker `taraksh-gpt-groq-proxy`.
4. Open the Worker editor, replace the example code with the contents of `worker.js`, add the Workers AI binding named `AI` under **Settings → Bindings**, and deploy it.
5. Open **Settings**, **Variables and Secrets**, and add a secret named `GROQ_API_KEY` with the replacement key as its value, plus a secret named `OPENROUTER_API_KEY` for AI Studio.
6. Add a plain variable named `ALLOWED_ORIGIN` with your exact GitHub Pages origin, for example `https://taraksh9123-droid.github.io`. Do not include a path or trailing slash.
7. Copy the Worker URL, which normally looks like `https://taraksh-gpt-groq-proxy.<account-subdomain>.workers.dev`.
8. In this repository, create `config.js` from `config.example.js` and set `GROQ_PROXY_URL` to the Worker URL.
9. Commit and push `config.js` and `index.html`. `config.js` contains public configuration only; never put API keys or `CLERK_SECRET_KEY` in it.
10. In GitHub, open **Settings**, **Pages**, and deploy from the repository branch if Pages is not already enabled.
11. Open the GitHub Pages site and test Chat in Smart mode.

If Groq reports that a key is invalid or revoked, create a replacement key and update only the Cloudflare `GROQ_API_KEY` secret. Redeploy is not required.

## Cloudflare history and Clerk sign-in

Each **New chat** creates a separate conversation session with its own ID, title, and messages, shown in the sidebar like ChatGPT chat history. Guest sessions stay in browser storage. Clerk accounts sync their sessions to D1, keyed by Clerk's stable user ID; the client never supplies an owner ID for history operations. The Worker verifies Clerk-signed session tokens before allowing history access.

Guest history in this browser and each signed-in account support up to 1,000 saved chats. At the limit, starting another chat is blocked with a notice to delete a conversation from **Recents**. Paid upgrades are not currently available.

Clerk manages its own browser session and token renewal. The app does not persist Clerk tokens in its own local storage or create a separate app sign-in cookie.

Configure Clerk and the Worker:

1. Use the Dashboard-selected Clerk application and choose the sign-in methods enabled for your users. Leave Google/GitHub providers disabled in Clerk if you want to remove those methods entirely.
2. Copy the Clerk **Publishable key** into `window.CLERK_PUBLISHABLE_KEY` in `config.js`.
3. In Cloudflare Worker **Settings → Variables and Secrets**, set `CLERK_ISSUER` to the HTTPS issuer URL for your Clerk instance (for example, `https://your-instance.clerk.accounts.dev`). Keep `CLERK_SECRET_KEY` private if you configure it for other Clerk integrations; this Worker verifies JWTs with Clerk's public keys and does not need the secret key.
4. In Cloudflare, create a D1 database, run all SQL from [`schema.sql`](./schema.sql), and bind the database to the Worker as `CHAT_HISTORY` under **Settings → Bindings**.
5. In Worker **Settings → Variables and Secrets**, set `ALLOWED_ORIGIN` to the exact site origin (comma-separated if using multiple sites), with no path or trailing slash. Keep `GROQ_API_KEY` as a Worker secret.
6. Deploy the updated `worker.js` and publish `index.html` and `config.js`. Test Clerk sign-in and chat-history sync from the deployed HTTPS site.

Clerk controls which identity providers and sign-in methods are available in its hosted UI. Guest mode and other chat tools continue to work. Existing guest chats are copied to the account after sign-in. Previous Google/GitHub account records remain in D1 but are not automatically linked to Clerk users. Signing out leaves account history on the server and returns to local guest history.

## AI Studio

Open the **AI Studio** workspace tab to use the App Builder:

1. Describe the application or project change in the agent prompt.
2. Click **Build app** (or press Ctrl+Enter).
3. Review the plan and visual direction, then follow the **Build → Debug → Run → Inspect** status updates.
4. Open **Activity** to inspect context files, applied changes, build steps, and the sandbox preview run.
5. Use **Preview** to try a browser-ready app or **Code** to inspect its read-only source.
6. Click **Export** to download the generated project as a ZIP.

The agent applies generated changes after its static debug review, runs browser-ready HTML apps in the sandbox, then inspects a limited DOM/runtime report and can make one focused repair followed by a rerun. This inspection is not a screenshot or full end-to-end test. The agent does not execute terminal commands; framework projects without an HTML entry point are not run in this browser workspace.

## Deployment

This is a static site and can be deployed with GitHub Pages or any static hosting provider. The included `robots.txt` and `sitemap.xml` support search engine discovery for the published GitHub Pages site.

For GitHub Pages:

1. Push the repository to GitHub.
2. Open **Settings → Pages**.
3. Select the deployment branch and repository root.
4. Open the generated site URL.

For local development, open `index.html` in a browser. Normal mode and guest history can be explored without a build step. Smart chat, generated images, Clerk sign-in, and account history require a reachable, correctly configured Worker. A `file://` preview is not a substitute for testing the published HTTPS site because browser origin checks differ.

There is no package manager manifest or bundled automated test suite. Before publishing Worker changes, run `node --check worker.js`; also test the affected flow from the deployed site.

## Privacy and limitations

- Read the [Privacy Policy](./privacy.html) and [Terms of Service](./terms.html) for the app's data practices and usage terms.
- Chat requests in Smart mode are sent to Groq; AI Studio code review and build-agent requests are sent to OpenRouter.
- Smart text chat can use Groq's built-in browser search (powered by Exa) for current information; normal-mode web searches use DuckDuckGo.
- Attached images and their prompts are sent through the configured Worker to Groq for image understanding.
- Smart mode sends the first user message and assistant reply to Groq once more to generate a concise title. Older chats whose title still matches the first prompt retry title generation when opened in Smart mode; if generation fails, the first prompt remains the fallback.
- Signed-in chat transcripts are stored in the configured Cloudflare D1 database. Guest transcripts remain in this browser's local storage.
- Image prompts are processed by Cloudflare Workers AI, and generated images are saved with their conversations.
- Clerk authenticates users; the Worker verifies Clerk session tokens and scopes D1 access to the verified Clerk account.
- Search requests are sent to DuckDuckGo.
- Weather requests are sent to Open-Meteo.
- Voice, speech, and image features depend on browser support and network availability.
- Browser local storage can be cleared by resetting settings or clearing site data.

## Project files

```text
index.html                     Complete UI, styles, and browser-side application logic
worker.js                      Cloudflare Worker API proxy, image generation, Clerk token verification, and chat-history routes
config.js                      Public Worker URL and Clerk publishable key for this deployment
config.example.js              Safe template for public frontend configuration
wrangler.toml                  Worker name, D1 binding, Workers AI binding, and compatibility date
schema.sql                     D1 users and chats tables and indexes
README.md                      Setup, architecture, deployment, privacy, and feature documentation
favicon.svg                    Scalable site icon
favicon.png                    PNG site icon for browser compatibility
screenshots/                   Desktop and mobile interface screenshots
robots.txt                     Search crawler rules
sitemap.xml                    Public-site sitemap
privacy.html                    Public privacy policy for Clerk sign-in and app data
terms.html                      Public terms of service
google0ae9b6fc5df16510.html     Google site-verification file
```

`config.js` is deployment-specific and should be reviewed before publishing. It may contain public URLs and Clerk's public publishable key only; it must not contain `GROQ_API_KEY`, `CLERK_SECRET_KEY`, or other credentials.

## Author

Created by [Taraksh Choudhary](https://github.com/taraksh9123-droid).
