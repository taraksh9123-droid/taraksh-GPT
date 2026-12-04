# Taraksh GPT

Taraksh GPT is a browser-based AI assistant for chat, app building, coding, web search, weather, images, voice, calculations, and conversation history. The frontend is a static HTML, CSS, and JavaScript app with a Cloudflare Worker for hosted services.

## Features

- **Chat:** Normal mode provides browser-side helpers; Smart mode sends requests to Groq through the Worker.
- **AI Studio:** Build multi-file apps with a plan/build/debug/run workflow, preview generated HTML in a sandbox, inspect generated source and activity, and export a project ZIP.
- **AI Studio BYOK:** Choose OpenRouter, Gemini, or Groq and save that provider's API key in Settings. Keys are stored in this browser and used only for AI Studio.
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
| `schema.sql` | D1 user and chat tables and indexes |
| `privacy.html`, `terms.html` | Privacy policy and terms |
| `favicon.svg`, `favicon.png` | Site icons |
| `screenshots/` | Desktop and mobile screenshots |

There is no frontend build step or package manifest. The app uses pinned browser libraries for Monaco source viewing and ZIP export; a plain text viewer remains available if Monaco cannot load.

## Run locally

Open `index.html` in a browser to explore the interface, Normal mode, and guest history. Features that call hosted services require a deployed Worker and a valid site origin. Browser origin rules mean opening the file directly is not a substitute for testing the hosted app.

Create `config.js` from `config.example.js` if it is not already present:

```js
window.GROQ_PROXY_URL = 'https://your-worker.workers.dev';
window.CLERK_PUBLISHABLE_KEY = '';
```

Both values are public configuration. **Never put API secrets or private credentials in `config.js`, `index.html`, or the GitHub Pages site.**

## AI Studio provider keys

Open **Settings → AI Studio provider**, choose a provider, enter its API key, and select **Save**. **Clear** removes the saved key for the selected provider. **Reset settings** clears saved AI Studio keys and returns the provider to OpenRouter.

AI Studio sends requests directly from the browser to the selected provider:

| Provider | Model |
| --- | --- |
| OpenRouter | `deepseek/deepseek-v4.1-flash-1017` |
| Gemini | `gemini-2.5-flash` |
| Groq | `openai/gpt-oss-20b` |

Keys are stored in this browser's `localStorage`; they are not sent to this app's Worker. Anyone with access to this browser profile can access saved keys, so clear them on shared devices. The selected provider may process the prompt and project files you explicitly submit to AI Studio. Provider availability, pricing, quotas, and CORS behavior are controlled by each provider and can change.

AI Studio uses a separate key from Smart chat. Smart chat and image understanding continue to use the site's Groq Worker configuration.

## Cloudflare Worker setup

The Worker provides these hosted routes:

| Route | Purpose |
| --- | --- |
| `POST /` | Groq Smart chat |
| `POST /api/images/generate` | Image generation with Cloudflare Workers AI |
| `/api/account` | Clerk-authenticated profile sync |
| `/api/chats` and `/api/chats/:id` | Clerk-authenticated D1 chat history |

Deploy `worker.js` using the included `wrangler.toml` or the Cloudflare dashboard. Configure the bindings and values below before testing:

- **Secret `GROQ_API_KEY`:** Groq key for Smart chat and image understanding.
- **Variable `ALLOWED_ORIGIN`:** Exact frontend origin, such as `https://taraksh9123-droid.github.io`; use comma-separated origins when required. Do not include a path or trailing slash.
- **Binding `AI`:** Cloudflare Workers AI binding for image generation.
- **Binding `CHAT_HISTORY`:** D1 database for account history. Run `schema.sql` against that database.
- **Variable `CLERK_ISSUER`:** HTTPS issuer origin for the Clerk instance, required for account routes.

The repository's `wrangler.toml` contains the Worker name and binding declarations. Verify its D1 database ID and the target Cloudflare account before deployment.

With Wrangler installed and authenticated, secrets and deployment can be managed from the repository:

```powershell
wrangler secret put GROQ_API_KEY
wrangler deploy
```

Set `ALLOWED_ORIGIN` and `CLERK_ISSUER` as Worker variables in Cloudflare or through Wrangler before relying on account APIs. Do not configure an OpenRouter, Gemini, or AI Studio Groq key as a Worker secret; AI Studio uses BYOK in the browser.

## Clerk sign-in and chat history

Clerk sign-in is optional. Guest history remains in browser storage; signed-in history is saved in D1 and scoped to the verified Clerk user. Guest chats are migrated to the account after sign-in. The Worker verifies Clerk session tokens against the issuer's public signing keys and does not require `CLERK_SECRET_KEY`.

To enable account history:

1. Configure the Clerk application and copy its **Publishable key** into `config.js`.
2. Set `CLERK_ISSUER` to the instance's HTTPS issuer origin on the Worker.
3. Create or select the D1 database, run [`schema.sql`](schema.sql), and bind it as `CHAT_HISTORY`.
4. Configure `ALLOWED_ORIGIN` for the deployed site and deploy the Worker.
5. Test sign-in, chat sync, sign-out, and guest history on the HTTPS site.

The Worker limits each account to 1,000 chats. Each chat can contain at most 500 messages and 750,000 serialized message bytes. Browser storage limits may prevent a guest browser from keeping that many large chats.

## Request and data flow

| Feature | Data path |
| --- | --- |
| Smart chat and AI titles | Browser → Worker → Groq |
| Image understanding | Browser compresses the image → Worker → Groq vision model |
| Image generation | Browser → Worker → Cloudflare Workers AI |
| AI Studio | Browser → selected BYOK provider (OpenRouter, Gemini, or Groq) |
| Account history | Browser → Worker, verified Clerk session → D1 |
| Guest history | Browser `localStorage` |
| Web search and weather | Browser → DuckDuckGo and Open-Meteo |
| Project ZIP export | Generated project files are archived in the browser |
| Extension discovery | Browser → Open VSX; downloads are not installed or run by this app |

Chat transcripts for signed-in accounts are stored in the configured D1 database. Guest transcripts and AI Studio keys remain in browser storage. Prompts, attached images, and project files are sent to external providers only when the corresponding feature is used. See the [Privacy Policy](privacy.html) and [Terms of Service](terms.html).

## GitHub Pages deployment

1. Configure and deploy the Cloudflare Worker as described above.
2. Set `GROQ_PROXY_URL` and the public Clerk publishable key, if sign-in is enabled, in `config.js`.
3. Push the repository to GitHub.
4. In repository **Settings → Pages**, choose the branch and repository root as the deployment source.
5. Open the published HTTPS site and test the features that depend on the Worker.

## Validation and limitations

There is no bundled automated test suite. Check Worker syntax before deploying:

```powershell
node --check worker.js
```

AI features and speech depend on provider availability, network connectivity, browser support, configured keys, and applicable quotas. The AI Studio agent does not execute terminal commands. It can run browser-ready HTML in a sandboxed preview and inspect a limited DOM/runtime report; that is not a full end-to-end test.

## Author

Created by [Taraksh Choudhary](https://github.com/taraksh9123-droid).
