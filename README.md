# Taraksh GPT

Taraksh GPT is a browser-based AI assistant for chat, app building, coding, web search, weather, images, voice, calculations, and conversation history. The frontend is a static HTML, CSS, and JavaScript app with a Cloudflare Worker for hosted services.

## Features

- **Chat:** Normal mode provides instant browser-side helpers and Worker-proxied web search; Smart mode streams Groq replies through the Worker and limits prior chat context to the latest 10 messages and 12,000 characters to reduce request latency.
- **AI Studio:** Uses its own Worker route and provider settings to build apps with a plan/build/debug/run workflow, preview generated HTML in a sandbox, inspect generated source and activity, and export a project ZIP.
- **AI Studio providers:** Use the built-in hosted provider without signing in (10 requests per IP address per UTC day for guests or 10 per signed-in account, with a per-request token limit capped at 8,192), or choose OpenRouter, Gemini, or Groq and provide your own key.
- **Code tools:** Check or work with code files, and browse/download VSIX packages from Open VSX. Extensions cannot be installed or executed in the browser app.
- **Chat tools:** Web search, weather, image understanding, image generation, voice input, speech playback, and calculator.
- **History:** Guest chats stay in browser storage. Clerk users can sync chats through Cloudflare D1. Chats can be exported as text, Markdown, or a print-ready PDF.
- **Customization:** Light/dark themes, text style, accent color, and message size.

## Screenshots

| Desktop | Mobile |
| --- | --- |
| ![Taraksh GPT desktop](screenshots/chat-desktop.png) | ![Taraksh GPT mobile](screenshots/chat-mobile.png) |

## Project layout

| File | Purpose |
| --- | --- |
| `index.html` | Complete frontend, styles, and browser-side application logic |
| `worker.js` | Cloudflare Worker for Groq requests, image generation, Clerk verification, and chat-history APIs |
| `config.js` | Public Worker URL and Clerk publishable key for this deployment |
| `config.example.js` | Safe template for public frontend configuration |
| `wrangler.toml` | Worker name, D1 binding, Workers AI binding, and compatibility date |
| `schema.sql` | D1 user, chat, memory, and AI Studio quota tables and indexes |
| `privacy.html`, `terms.html` | Privacy policy and terms |
| `favicon.svg`, `favicon.png` | Site icons |
| `screenshots/` | Desktop and mobile screenshots |

There is no frontend build step or package manifest. The app uses pinned browser libraries for Monaco source viewing and ZIP export; a plain text viewer remains available if Monaco cannot load.

## Architecture

```mermaid
flowchart LR
  user[User] --> browser["Browser app<br/>index.html"]
  browser -->|Built-in AI Studio and Smart chat| worker["Cloudflare Worker"]
  browser -->|AI Studio BYOK| providers["OpenRouter / Gemini / Groq"]
  browser -->|Clerk sign-in| clerk[Clerk]
  browser -->|Guest chats and settings| storage[("Browser localStorage")]
  browser -->|Generated HTML, CSS, and JavaScript| preview["Sandboxed preview iframe<br/>srcdoc; scripts and forms only"]
  preview -->|Layout and runtime report| browser
  worker -->|Chat, AI Studio, image understanding| groq[Groq]
  worker -->|Web search| search[DuckDuckGo]
  worker -->|Image generation| workersai["Cloudflare Workers AI"]
  browser -->|Weather| weather[Open-Meteo]
  browser -->|Account history request| worker
  worker -->|Verify Clerk session and store account history or quotas| d1[("Cloudflare D1")]
```

Built-in AI requests pass through the Worker; BYOK requests go directly from the browser to the selected provider. Generated projects run in an isolated iframe without `allow-same-origin`.

## Run locally

Open `index.html` in a browser to explore the interface, Normal mode, and guest history. Features that call hosted services require a deployed Worker and a valid site origin. Browser origin rules mean opening the file directly is not a substitute for testing the hosted app.

Create `config.js` from `config.example.js` if it is not already present:

```js
window.GROQ_PROXY_URL = 'https://your-worker.workers.dev';
window.CLERK_PUBLISHABLE_KEY = '';
```

Both values are public configuration. **Never put API secrets or private credentials in `config.js`, `index.html`, or the GitHub Pages site.**

## AI Studio providers

Open **Settings → AI Studio provider** and choose **Taraksh GPT (built in)** or a bring-your-own-key provider. The built-in option is the default and works without sign-in. The Worker allows guests 10 requests per IP address per UTC day and signed-in accounts 10 requests per account per UTC day; replies are capped at 8,192 tokens. The built-in option uses Groq's `openai/gpt-oss-20b` model, requires no provider key, and does not send saved BYOK keys. Small browser apps are planned as a self-contained file when practical to preserve the daily request budget. Single-file browser apps skip a redundant pre-run model review and are checked in the isolated preview instead.

For OpenRouter, Gemini, or Groq, enter your API key and select **Save**. **Clear** removes the selected provider key. **Reset settings** clears saved BYOK keys and returns to the built-in option. BYOK keys remain in this browser's `localStorage` and are sent directly to the selected provider:

| Provider | Model |
| --- | --- |
| OpenRouter | `deepseek/deepseek-v4.1-flash-1017` |
| Gemini | `gemini-2.5-flash` |
| Groq | `openai/gpt-oss-20b` |

Anyone with access to this browser profile can access saved BYOK keys, so clear them on shared devices. Selected providers may process the prompts and project files you submit to AI Studio. Provider availability, pricing, quotas, and CORS behavior can change. Smart chat and image understanding continue to use the site's Groq Worker configuration.

## Cloudflare Worker setup

The Worker provides these hosted routes:

| Route | Purpose |
| --- | --- |
| `POST /` | Streaming Groq Smart chat |
| `GET /api/search?q=...` | CORS-enabled DuckDuckGo HTML search proxy (query limited to 300 characters) |
| `POST /api/ai-studio` | Built-in AI Studio, with a 10-request daily IP limit for guests or account limit when signed in |
| `POST /api/images/generate` | Image generation with Cloudflare Workers AI |
| `/api/account` | Clerk-authenticated profile sync |
| `/api/memories`, `/api/memories/:id`, `/api/memories/settings` | Clerk-authenticated account memory and opt-in setting |
| `/api/chats` and `/api/chats/:id` | Clerk-authenticated D1 chat history |

Deploy `worker.js` using the included `wrangler.toml` or the Cloudflare dashboard. The Wrangler config schedules guest quota cleanup daily at 00:17 UTC; for dashboard-only deployments, add a Cron Trigger with `17 0 * * *`. Configure the bindings and values below before testing:

- **Secret `GROQ_API_KEY`:** Groq key for Smart chat and image understanding.
- **Optional secret `AI_STUDIO_GROQ_API_KEY`:** Separate Groq key for built-in AI Studio. If unset, AI Studio falls back to `GROQ_API_KEY`.
- **Secret `AI_STUDIO_IP_HASH_SECRET`:** Random secret of at least 32 characters used to HMAC guest IPs for daily quota tracking. The raw IP is not stored.
- **Variable `ALLOWED_ORIGIN`:** Exact frontend origin, such as `https://taraksh9123-droid.github.io`; use comma-separated origins when required. Do not include a path or trailing slash.
- **Binding `AI`:** Cloudflare Workers AI binding for image generation.
- **Binding `CHAT_HISTORY`:** D1 database for account history. Run `schema.sql` against that database.
- **Variable `CLERK_ISSUER`:** HTTPS issuer origin for the Clerk instance, required for account routes.

The repository's `wrangler.toml` contains the Worker name and binding declarations. Verify its D1 database ID and the target Cloudflare account before deployment.

The built-in AI Studio route needs the existing `CHAT_HISTORY` D1 binding, `ALLOWED_ORIGIN`, a Groq key (`AI_STUDIO_GROQ_API_KEY` or `GROQ_API_KEY`), and the `AI_STUDIO_IP_HASH_SECRET` Worker secret. `CLERK_ISSUER` remains necessary for sign-in and account features, but not for guest AI Studio requests. Run the updated, idempotent schema against the remote database before deploying. The ID below is the one currently listed in `wrangler.toml`; confirm it is the intended Cloudflare database:

```powershell
wrangler d1 execute bfecf43b-229b-4830-85a6-9b034b94c294 --remote --file=./schema.sql
```

In **Cloudflare Dashboard → Workers & Pages → mute-bar-a279 → Settings → Variables and Secrets**, verify:

- `ALLOWED_ORIGIN` is the exact published site origin, without a trailing slash or path.
- `CLERK_ISSUER` is the HTTPS issuer origin for the same Clerk instance configured by the frontend, if sign-in/account features are enabled.
- `GROQ_API_KEY` is set as a **secret** (create or rotate it there if needed; never put it in `config.js`).
- `AI_STUDIO_IP_HASH_SECRET` is set as a **secret** with at least 32 random characters.
- The `CHAT_HISTORY` D1 binding points to the database where you ran `schema.sql`.

To generate a guest quota secret locally, run `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` and add the output as a Worker secret. Never commit or share the generated value. If either secret is not set yet, add it with `wrangler secret put GROQ_API_KEY` or `wrangler secret put AI_STUDIO_IP_HASH_SECRET`. Then deploy the updated Worker:

```powershell
wrangler deploy
```

If `GROQ_API_KEY` is already set, do not run `wrangler secret put` again. Set `ALLOWED_ORIGIN` and `CLERK_ISSUER` as Worker variables before relying on authenticated routes. Keep `config.js`'s public `GROQ_PROXY_URL` pointed at the Worker base URL (without `/api/ai-studio`) and its Clerk publishable key configured. Do not put OpenRouter, Gemini, or BYOK Groq keys in Worker secrets.

## Clerk sign-in and chat history

Clerk sign-in is optional for general use and for built-in AI Studio. Guest history remains in browser storage; signed-in history is saved in D1 and scoped to the verified Clerk user. Guest chats are migrated to the account after sign-in. Account Memory is off by default and only available to signed-in users. When enabled, the app saves short facts, blocks common sensitive-data patterns, and sends only relevant saved facts with Smart chat prompts to Groq. Memory can be managed or deleted in Settings; turning it off stops automatic collection and use in AI prompts but retains saved facts until deleted. Guest AI Studio usage is limited to 10 requests per IP address per UTC day; signed-in requests use a separate 10-per-account daily limit. The Worker verifies Clerk session tokens against the issuer's public signing keys and does not require `CLERK_SECRET_KEY`.

To enable account history:

1. Configure the Clerk application and copy its **Publishable key** into `config.js`.
2. Set `CLERK_ISSUER` to the instance's HTTPS issuer origin on the Worker.
3. Create or select the D1 database, run [`schema.sql`](schema.sql), and bind it as `CHAT_HISTORY`. For an existing deployment, re-run the updated schema to create the account Memory tables and the signed-in and guest daily usage tables.
4. Configure `ALLOWED_ORIGIN` for the deployed site and deploy the Worker.
5. Test sign-in, chat sync, sign-out, and guest history on the HTTPS site.

The Worker limits each account to 1,000 chats. Each chat can contain at most 500 messages and 750,000 serialized message bytes. Browser storage limits may prevent a guest browser from keeping that many large chats.

## Request and data flow

| Feature | Data path |
| --- | --- |
| Smart chat and AI titles | Browser → streaming chat route → Groq |
| Image understanding | Browser compresses the image → Worker → Groq vision model |
| Image generation | Browser → Worker → Cloudflare Workers AI |
| Built-in AI Studio | Browser → isolated AI Studio route (HMAC-IP or Clerk-account quota) → Groq |
| AI Studio BYOK | Browser → selected provider (OpenRouter, Gemini, or Groq) |
| Account history | Browser → Worker, verified Clerk session → D1 |
| Account Memory | Browser → Worker, verified Clerk session → D1; relevant enabled facts → Worker → Groq Smart chat |
| Guest history | Browser `localStorage` |
| Web search | Browser → Cloudflare Worker → DuckDuckGo |
| Weather | Browser → Open-Meteo |
| Project ZIP export | Generated project files are archived in the browser |
| Extension discovery | Browser → Open VSX; downloads are not installed or run by this app |

Chat transcripts and built-in AI Studio daily usage counters are stored in the configured D1 database. Guest transcripts and BYOK keys remain in browser storage. Guest quota counters use an HMAC of the Cloudflare-provided IP address; the app does not store the raw address. Prompts and project files are sent to the configured Groq service through the Worker for built-in AI Studio, or directly to the chosen provider for BYOK, only when the feature is used. See the [Privacy Policy](privacy.html) and [Terms of Service](terms.html).

## GitHub Pages deployment

1. Configure and deploy the Cloudflare Worker as described above.
2. Set `GROQ_PROXY_URL` and the public Clerk publishable key, if sign-in is enabled, in `config.js`.
3. Push the repository to GitHub.
4. In repository **Settings → Pages**, choose the branch and repository root as the deployment source.
5. Open the published HTTPS site and test the features that depend on the Worker.

## Validation and limitations

Run the focused regression tests and check Worker syntax before deploying:

```powershell
node --test app.test.mjs
node --check worker.js
```

AI features and speech depend on provider availability, network connectivity, browser support, configured keys, and applicable quotas. The AI Studio agent does not execute terminal commands. It can run browser-ready HTML in a sandboxed preview and inspect a limited DOM/runtime report; that is not a full end-to-end test.

## Author

Created by [Taraksh Choudhary](https://github.com/taraksh9123-droid).
