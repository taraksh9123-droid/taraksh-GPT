const MAX_CHAT_BYTES = 750000;
const MAX_SAVED_CHATS = 1000;
const MAX_IMAGE_DATA_URL_LENGTH = 160000;
const MAX_AI_STUDIO_REQUESTS_PER_DAY = 10;
const MAX_AI_STUDIO_COMPLETION_TOKENS = 8192;
const MAX_AI_STUDIO_REQUEST_BYTES = 300000;
const MAX_SEARCH_QUERY_LENGTH = 300;
const MAX_MEMORIES_PER_USER = 100;
const MAX_MEMORY_LENGTH = 240;
const AI_STUDIO_PROJECT_RESPONSE_FORMAT = { type: 'json_object' };
const CLERK_JWKS_CACHE_MS = 60 * 60 * 1000;
const clerkJwksCache = new Map();

function jsonResponse(data, status, corsHeaders) {
  return Response.json(data, { status, headers: corsHeaders });
}

function proxyJsonResponse(response, corsHeaders) {
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: {
      ...corsHeaders,
      'Cache-Control': 'no-store',
      'Content-Type': response.headers.get('Content-Type') || 'application/json'
    }
  });
}

function errorResponse(message, status, corsHeaders) {
  return jsonResponse({ error: { message } }, status, corsHeaders);
}

function getBearerToken(request) {
  const authorization = request.headers.get('Authorization') || '';
  const match = authorization.match(/^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/);
  return match ? match[1] : '';
}

function decodeJwtSegment(segment) {
  const base64 = segment.replace(/-/g, '+').replace(/_/g, '/');
  const bytes = Uint8Array.from(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')), (char) => char.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes));
}

async function getClerkJwks(issuer, refresh = false) {
  const cached = clerkJwksCache.get(issuer);
  if (!refresh && cached && cached.expiresAt > Date.now()) return cached.keys;

  const response = await fetch(`${issuer}/.well-known/jwks.json`);
  if (!response.ok) throw new Error('Clerk public signing keys could not be loaded.');
  const jwks = await response.json();
  if (!Array.isArray(jwks.keys)) throw new Error('Clerk returned invalid public signing keys.');
  clerkJwksCache.set(issuer, { keys: jwks.keys, expiresAt: Date.now() + CLERK_JWKS_CACHE_MS });
  return jwks.keys;
}

async function getClerkSession(request, env, allowedOrigins) {
  const token = getBearerToken(request);
  if (!token) return null;

  const issuer = typeof env.CLERK_ISSUER === 'string' ? env.CLERK_ISSUER.replace(/\/$/, '') : '';
  let issuerUrl;
  try {
    issuerUrl = new URL(issuer);
  } catch {
    throw new Error('Set CLERK_ISSUER to the HTTPS issuer URL from your Clerk instance.');
  }
  if (issuerUrl.protocol !== 'https:' || issuerUrl.pathname !== '/' || issuerUrl.search || issuerUrl.hash) {
    throw new Error('CLERK_ISSUER must be an HTTPS origin without a path.');
  }

  const [encodedHeader, encodedClaims, encodedSignature] = token.split('.');
  let header;
  let claims;
  try {
    header = decodeJwtSegment(encodedHeader);
    claims = decodeJwtSegment(encodedClaims);
  } catch {
    return null;
  }
  if (!header || typeof header !== 'object' || Array.isArray(header) ||
      !claims || typeof claims !== 'object' || Array.isArray(claims) ||
      header.alg !== 'RS256' || typeof header.kid !== 'string' ||
      claims.iss !== issuer || typeof claims.sub !== 'string' ||
      typeof claims.exp !== 'number' || claims.exp <= Math.floor(Date.now() / 1000) ||
      (typeof claims.nbf === 'number' && claims.nbf > Math.floor(Date.now() / 1000))) {
    return null;
  }
  const authorizedParty = claims.azp;
  const requestOrigin = request.headers.get('Origin');
  if (authorizedParty !== undefined &&
      (typeof authorizedParty !== 'string' || !allowedOrigins.includes(authorizedParty) ||
       (requestOrigin && authorizedParty !== requestOrigin))) {
    return null;
  }

  let keys = await getClerkJwks(issuer);
  let jwk = keys.find((key) => key && key.kid === header.kid && key.kty === 'RSA');
  if (!jwk) {
    keys = await getClerkJwks(issuer, true);
    jwk = keys.find((key) => key && key.kid === header.kid && key.kty === 'RSA');
  }
  if (!jwk) return null;

  let isValid;
  try {
    const publicKey = await crypto.subtle.importKey(
      'jwk',
      jwk,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify']
    );
    const signature = Uint8Array.from(
      atob(encodedSignature.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(encodedSignature.length / 4) * 4, '=')),
      (char) => char.charCodeAt(0)
    );
    isValid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      publicKey,
      signature,
      new TextEncoder().encode(`${encodedHeader}.${encodedClaims}`)
    );
  } catch {
    return null;
  }
  if (!isValid) return null;

  const userId = `clerk:${claims.sub}`;
  const now = new Date().toISOString();
  await env.CHAT_HISTORY.prepare(
    'INSERT INTO users (id, provider, provider_user_id, email, name, picture, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ' +
    'ON CONFLICT(id) DO UPDATE SET email = excluded.email, name = excluded.name, picture = excluded.picture, updated_at = excluded.updated_at'
  ).bind(
    userId,
    'clerk',
    claims.sub,
    null,
    'Clerk user',
    '',
    now,
    now
  ).run();

  return { user_id: userId };
}

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

function validateChat(body, pathId) {
  if (!body || typeof body !== 'object' || body.id !== pathId ||
      !Array.isArray(body.messages) || body.messages.length > 500) {
    return 'A valid chat with messages is required.';
  }
  for (const message of body.messages) {
    if (!message || !['user', 'assistant'].includes(message.role) ||
        typeof message.content !== 'string' || message.content.length > 30000 ||
        ![null, undefined, 'like', 'dislike'].includes(message.feedback)) {
      return 'The chat contains an invalid message.';
    }
    if (message.imageDataUrl !== undefined &&
        (message.role !== 'assistant' || typeof message.imageDataUrl !== 'string' ||
         message.imageDataUrl.length > MAX_IMAGE_DATA_URL_LENGTH ||
         !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(message.imageDataUrl))) {
      return 'The chat contains an invalid generated image.';
    }
    if (message.imagePrompt !== undefined &&
        (message.role !== 'assistant' || typeof message.imagePrompt !== 'string' ||
         message.imagePrompt.length > 2048 || message.imageDataUrl === undefined)) {
      return 'The chat contains invalid generated image details.';
    }
  }
  if (new TextEncoder().encode(JSON.stringify(body.messages)).length > MAX_CHAT_BYTES) {
    return 'This chat is too large to save.';
  }
  return '';
}

async function handleChats(request, env, url, corsHeaders, allowedOrigins) {
  if (!env.CHAT_HISTORY) return errorResponse('Cloudflare D1 binding CHAT_HISTORY is not configured.', 503, corsHeaders);
  if (!env.CLERK_ISSUER) return errorResponse('Set CLERK_ISSUER on the Cloudflare Worker to enable Clerk authentication.', 503, corsHeaders);
  const session = await getClerkSession(request, env, allowedOrigins);
  if (!session) return errorResponse('Your Clerk session is invalid or expired. Sign in again to sync history.', 401, corsHeaders);

  const path = url.pathname.replace(/\/+$/, '') || '/';
  if (path === '/api/chats' && request.method === 'GET') {
    const result = await env.CHAT_HISTORY.prepare(
      'SELECT id, title, created_at AS createdAt, updated_at AS updatedAt FROM chats WHERE user_id = ? ORDER BY updated_at DESC'
    ).bind(session.user_id).all();
    return jsonResponse({ chats: result.results || [] }, 200, corsHeaders);
  }

  const match = path.match(/^\/api\/chats\/([A-Za-z0-9_-]{1,100})$/);
  if (!match) return errorResponse('Not found.', 404, corsHeaders);
  const chatId = decodeURIComponent(match[1]);

  if (request.method === 'GET') {
    const row = await env.CHAT_HISTORY.prepare(
      'SELECT id, title, messages, created_at AS createdAt, updated_at AS updatedAt FROM chats WHERE id = ? AND user_id = ?'
    ).bind(chatId, session.user_id).first();
    if (!row) return errorResponse('Chat not found.', 404, corsHeaders);
    let messages;
    try {
      messages = JSON.parse(row.messages);
    } catch {
      return errorResponse('Saved chat history is invalid.', 500, corsHeaders);
    }
    return jsonResponse({ chat: { ...row, messages } }, 200, corsHeaders);
  }

  if (request.method === 'PUT') {
    const body = await readJson(request);
    const validationError = validateChat(body, chatId);
    if (validationError) return errorResponse(validationError, 400, corsHeaders);

    const existing = await env.CHAT_HISTORY.prepare('SELECT user_id FROM chats WHERE id = ?')
      .bind(chatId).first();
    if (existing && existing.user_id !== session.user_id) return errorResponse('Chat not found.', 404, corsHeaders);

    const now = new Date().toISOString();
    const createdAt = typeof body.createdAt === 'string' && !Number.isNaN(Date.parse(body.createdAt))
      ? body.createdAt
      : now;
    const title = typeof body.title === 'string' ? body.title.trim().slice(0, 120) : 'New chat';
    const saveResult = await env.CHAT_HISTORY.prepare(
      'INSERT INTO chats (id, user_id, title, messages, created_at, updated_at) ' +
      'SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM chats WHERE id = ? AND user_id = ?) ' +
      'OR (SELECT COUNT(*) FROM chats WHERE user_id = ?) < ? ' +
      'ON CONFLICT(id) DO UPDATE SET title = excluded.title, messages = excluded.messages, updated_at = excluded.updated_at ' +
      'WHERE chats.user_id = excluded.user_id'
    ).bind(
      chatId,
      session.user_id,
      title || 'New chat',
      JSON.stringify(body.messages),
      createdAt,
      now,
      chatId,
      session.user_id,
      session.user_id,
      MAX_SAVED_CHATS
    ).run();
    if (saveResult.meta?.changes === 0) {
      return errorResponse(
        'You have reached the 1,000-chat limit. Delete a chat from Recents before creating another. Paid upgrades are not available yet.',
        409,
        corsHeaders
      );
    }
    return jsonResponse({ ok: true }, 200, corsHeaders);
  }

  if (request.method === 'DELETE') {
    await env.CHAT_HISTORY.prepare('DELETE FROM chats WHERE id = ? AND user_id = ?')
      .bind(chatId, session.user_id).run();
    return jsonResponse({ ok: true }, 200, corsHeaders);
  }

  return errorResponse('Method not allowed.', 405, corsHeaders);
}

async function handleAccount(request, env, corsHeaders, allowedOrigins) {
  if (request.method !== 'PUT') return errorResponse('Method not allowed.', 405, corsHeaders);
  if (!env.CHAT_HISTORY) return errorResponse('Cloudflare D1 binding CHAT_HISTORY is not configured.', 503, corsHeaders);
  if (!env.CLERK_ISSUER) return errorResponse('Set CLERK_ISSUER on the Cloudflare Worker to enable Clerk authentication.', 503, corsHeaders);

  const session = await getClerkSession(request, env, allowedOrigins);
  if (!session) return errorResponse('Your Clerk session is invalid or expired. Sign in again to register your account.', 401, corsHeaders);

  const profile = await readJson(request);
  if (!profile || typeof profile !== 'object' || Array.isArray(profile) ||
      typeof profile.email !== 'string' || typeof profile.name !== 'string') {
    return errorResponse('A valid account email and name are required.', 400, corsHeaders);
  }
  const email = profile.email.trim().slice(0, 320);
  const name = profile.name.trim().slice(0, 200);
  const picture = typeof profile.picture === 'string' ? profile.picture.trim() : null;
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return errorResponse('A valid account email is required.', 400, corsHeaders);
  }
  if (profile.picture !== undefined && typeof profile.picture !== 'string') {
    return errorResponse('A valid HTTPS account photo URL is required.', 400, corsHeaders);
  }
  if (picture !== null && picture.length > 2048) {
    return errorResponse('A valid HTTPS account photo URL is required.', 400, corsHeaders);
  }
  if (picture) {
    let pictureUrl;
    try {
      pictureUrl = new URL(picture);
    } catch {
      return errorResponse('A valid HTTPS account photo URL is required.', 400, corsHeaders);
    }
    if (pictureUrl.protocol !== 'https:') {
      return errorResponse('A valid HTTPS account photo URL is required.', 400, corsHeaders);
    }
  }

  const now = new Date().toISOString();
  await env.CHAT_HISTORY.prepare(
    'UPDATE users SET email = COALESCE(NULLIF(?, \'\'), email), ' +
    'name = COALESCE(NULLIF(?, \'\'), name), ' +
    'picture = COALESCE(?, picture), updated_at = ? WHERE id = ?'
  ).bind(email, name, picture, now, session.user_id).run();
  return jsonResponse({ ok: true }, 200, corsHeaders);
}

function containsSensitiveMemoryData(content) {
  const sensitivePatterns = [
    /\b(?:password|passphrase|passcode|api[\s_-]?key|secret|access token|refresh token|credential|private key|verification code|one[-\s]?time password|otp)\b/i,
    /\b(?:health|medical|diagnos\w*|disease|disorder|illness|condition|medication\w*|prescription\w*|allerg\w*|symptom\w*|therapy|therapist|mental health|pregnan\w*|disability|anxiety|depression|bipolar|cancer|diabetes|hiv|asthma|adhd|autism|epilepsy|arthritis|migraine|chronic)\b/i,
    /\b(?:home|mailing|street|postal|physical)\s+address\b|\bmy address\b/i,
    /\b\d{1,6}\s+(?:[\w'-]+\s+){0,5}(?:street|st|road|rd|avenue|ave|boulevard|blvd|lane|ln|drive|dr|court|ct|way)\b/i,
    /\b(?:my location|gps coordinates|home city|home town|live at|live in|located at|located in)\b/i,
    /\b(?:social security|ssn|passport|driver'?s license|national id|credit card|bank account|account number|routing number|income|salary|religion|christian|muslim|jewish|hindu|buddhist|atheist|political affiliation|democrat|republican|sexual orientation|sexuality|gender identity|transgender|gay|lesbian|bisexual|race|ethnicity|immigration status|citizenship|biometric|date of birth|birthday|relationship status|married|divorced|widowed|criminal record|arrest|conviction|homeless|abuse|abused|trauma|addiction|substance use)\b/i,
    /\b(?:i am|i'm|age|aged|born in)\s+\d{1,3}\b/i,
    /\b(?:sk|pk|ghp|github_pat|xox[baprs]|AIza)[_-][A-Za-z0-9_-]{12,}\b/i,
    /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i,
    /\b[A-Za-z0-9_-]{40,}\b/
  ];
  return (content.match(/\d/g) || []).length >= 7 ||
    sensitivePatterns.some((pattern) => pattern.test(content));
}

function validateMemory(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      typeof body.content !== 'string' || typeof body.topic !== 'string') {
    return 'A short memory fact and topic are required.';
  }
  const content = body.content.trim();
  const topic = body.topic.trim().toLowerCase();
  if (!content || content.length > MAX_MEMORY_LENGTH) {
    return `Memory facts must be between 1 and ${MAX_MEMORY_LENGTH} characters.`;
  }
  if (!topic || topic.length > 100 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(topic)) {
    return 'The memory topic is invalid.';
  }
  if (containsSensitiveMemoryData(content) || containsSensitiveMemoryData(topic.replace(/-/g, ' '))) {
    return 'This looks like sensitive information and cannot be saved as a memory.';
  }
  return { content, topic };
}

async function getMemorySetting(env, userId) {
  const row = await env.CHAT_HISTORY.prepare(
    'SELECT enabled FROM memory_settings WHERE user_id = ?'
  ).bind(userId).first();
  return row?.enabled === 1;
}

async function handleMemories(request, env, url, corsHeaders, allowedOrigins) {
  if (!env.CHAT_HISTORY) return errorResponse('Cloudflare D1 binding CHAT_HISTORY is not configured.', 503, corsHeaders);
  if (!env.CLERK_ISSUER) return errorResponse('Set CLERK_ISSUER on the Cloudflare Worker to enable account features.', 503, corsHeaders);
  const session = await getClerkSession(request, env, allowedOrigins);
  if (!session) return errorResponse('Your Clerk session is invalid or expired. Sign in again to use account memory.', 401, corsHeaders);

  const path = url.pathname.replace(/\/+$/, '') || '/';
  if (path === '/api/memories' && request.method === 'GET') {
    const [enabled, result] = await Promise.all([
      getMemorySetting(env, session.user_id),
      env.CHAT_HISTORY.prepare(
        'SELECT id, topic, content, created_at AS createdAt, updated_at AS updatedAt ' +
        'FROM memories WHERE user_id = ? ORDER BY updated_at DESC LIMIT ?'
      ).bind(session.user_id, MAX_MEMORIES_PER_USER).all()
    ]);
    if (!Array.isArray(result.results)) throw new Error('D1 returned an invalid memories list.');
    return jsonResponse({ enabled, memories: result.results }, 200, corsHeaders);
  }

  if (path === '/api/memories/settings' && request.method === 'PUT') {
    const body = await readJson(request);
    if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.enabled !== 'boolean') {
      return errorResponse('A memory on/off setting is required.', 400, corsHeaders);
    }
    await env.CHAT_HISTORY.prepare(
      'INSERT INTO memory_settings (user_id, enabled, updated_at) VALUES (?, ?, ?) ' +
      'ON CONFLICT(user_id) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at'
    ).bind(session.user_id, body.enabled ? 1 : 0, new Date().toISOString()).run();
    return jsonResponse({ enabled: body.enabled }, 200, corsHeaders);
  }

  if (path === '/api/memories' && request.method === 'POST') {
    const body = await readJson(request);
    const memory = validateMemory(body);
    if (typeof memory === 'string') return errorResponse(memory, 400, corsHeaders);
    if (!await getMemorySetting(env, session.user_id)) {
      return errorResponse('Turn on Memory in Settings before saving facts.', 409, corsHeaders);
    }
    const existing = await env.CHAT_HISTORY.prepare(
      'SELECT id FROM memories WHERE user_id = ? AND topic = ?'
    ).bind(session.user_id, memory.topic).first();
    if (!existing) {
      const count = await env.CHAT_HISTORY.prepare(
        'SELECT COUNT(*) AS count FROM memories WHERE user_id = ?'
      ).bind(session.user_id).first();
      if (!count || !Number.isInteger(count.count)) throw new Error('D1 returned an invalid memory count.');
      if (count.count >= MAX_MEMORIES_PER_USER) {
        return errorResponse(`You can save up to ${MAX_MEMORIES_PER_USER} memories. Delete an old fact first.`, 409, corsHeaders);
      }
    }
    const now = new Date().toISOString();
    await env.CHAT_HISTORY.prepare(
      'INSERT INTO memories (id, user_id, topic, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?) ' +
      'ON CONFLICT(user_id, topic) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at'
    ).bind(
      existing?.id || crypto.randomUUID(),
      session.user_id,
      memory.topic,
      memory.content,
      now,
      now
    ).run();
    return jsonResponse({ ok: true }, 200, corsHeaders);
  }

  if (path === '/api/memories' && request.method === 'DELETE') {
    await env.CHAT_HISTORY.prepare(
      'DELETE FROM memories WHERE user_id = ?'
    ).bind(session.user_id).run();
    return jsonResponse({ ok: true }, 200, corsHeaders);
  }

  const match = path.match(/^\/api\/memories\/([A-Za-z0-9_-]{1,100})$/);
  if (!match) return errorResponse('Not found.', 404, corsHeaders);
  const memoryId = match[1];

  if (request.method === 'PUT') {
    const body = await readJson(request);
    const memory = validateMemory(body);
    if (typeof memory === 'string') return errorResponse(memory, 400, corsHeaders);
    const existing = await env.CHAT_HISTORY.prepare(
      'SELECT id FROM memories WHERE id = ? AND user_id = ?'
    ).bind(memoryId, session.user_id).first();
    if (!existing) return errorResponse('Memory not found.', 404, corsHeaders);
    const topicOwner = await env.CHAT_HISTORY.prepare(
      'SELECT id FROM memories WHERE user_id = ? AND topic = ? AND id <> ?'
    ).bind(session.user_id, memory.topic, memoryId).first();
    if (topicOwner) return errorResponse('Another saved memory already uses this topic.', 409, corsHeaders);
    await env.CHAT_HISTORY.prepare(
      'UPDATE memories SET topic = ?, content = ?, updated_at = ? WHERE id = ? AND user_id = ?'
    ).bind(memory.topic, memory.content, new Date().toISOString(), memoryId, session.user_id).run();
    return jsonResponse({ ok: true }, 200, corsHeaders);
  }

  if (request.method === 'DELETE') {
    await env.CHAT_HISTORY.prepare(
      'DELETE FROM memories WHERE id = ? AND user_id = ?'
    ).bind(memoryId, session.user_id).run();
    return jsonResponse({ ok: true }, 200, corsHeaders);
  }

  return errorResponse('Method not allowed.', 405, corsHeaders);
}

async function handleGroq(request, env, corsHeaders) {
  const groqApiKey = env.GROQ_API_KEY || env.Groq_Api_key;
  if (!groqApiKey) return errorResponse('GROQ_API_KEY is not configured on the Worker.', 500, corsHeaders);

  const body = await readJson(request);
  if (!body) return errorResponse('Invalid JSON request.', 400, corsHeaders);
  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    return errorResponse('Messages are required.', 400, corsHeaders);
  }

  const groqRequestBody = {
    model: body.model || 'openai/gpt-oss-20b',
    messages: body.messages,
    temperature: body.temperature ?? 0.7,
    max_completion_tokens: body.max_completion_tokens ?? body.max_tokens ?? 1024,
    stream: body.stream === true
  };
  if (body.reasoning_effort !== undefined) {
    groqRequestBody.reasoning_effort = body.reasoning_effort;
  }
  if (body.enable_browser_search === true && groqRequestBody.model === 'openai/gpt-oss-20b') {
    groqRequestBody.tools = [{ type: 'browser_search' }];
    groqRequestBody.tool_choice = 'auto';
  }

  const endpoint = 'https://api.groq.com/openai/v1/chat/completions';
  let groqResponse = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${groqApiKey}`
    },
    body: JSON.stringify(groqRequestBody)
  });

  if (groqRequestBody.tools && groqResponse.status === 400) {
    const errorBody = await groqResponse.clone().json().catch(() => null);
    const message = errorBody?.error?.message || '';
    if (/tool choice is none.{0,80}model called a tool/i.test(message)) {
      const fallbackBody = { ...groqRequestBody };
      delete fallbackBody.tools;
      delete fallbackBody.tool_choice;
      fallbackBody.messages = [
        {
          role: 'system',
          content: 'Browser search is unavailable for this request. Do not claim to have searched or cite invented sources; state when current facts cannot be verified.'
        },
        ...fallbackBody.messages
      ];
      groqResponse = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${groqApiKey}`
        },
        body: JSON.stringify(fallbackBody)
      });
    }
  }

  return proxyJsonResponse(groqResponse, corsHeaders);
}

async function handleWebSearch(request, corsHeaders) {
  if (request.method !== 'GET') return errorResponse('Method not allowed.', 405, corsHeaders);

  const query = new URL(request.url).searchParams.get('q')?.trim() || '';
  if (!query || query.length > MAX_SEARCH_QUERY_LENGTH) {
    return errorResponse(`A search query of 1 to ${MAX_SEARCH_QUERY_LENGTH} characters is required.`, 400, corsHeaders);
  }

  const searchUrl = new URL('https://html.duckduckgo.com/html/');
  searchUrl.searchParams.set('q', query);
  const response = await fetch(searchUrl, {
    headers: { Accept: 'text/html' }
  });
  if (!response.ok) return errorResponse('The web search service did not respond.', 502, corsHeaders);

  return new Response(response.body, {
    status: 200,
    headers: {
      ...corsHeaders,
      'Cache-Control': 'public, max-age=60',
      'Content-Type': response.headers.get('Content-Type') || 'text/html; charset=utf-8'
    }
  });
}

async function handleBuiltInAiStudio(request, env, corsHeaders, allowedOrigins) {
  if (request.method !== 'POST') return errorResponse('Method not allowed.', 405, corsHeaders);
  if (!env.CHAT_HISTORY) return errorResponse('Cloudflare D1 binding CHAT_HISTORY is not configured.', 503, corsHeaders);

  const session = getBearerToken(request) && env.CLERK_ISSUER
    ? await getClerkSession(request, env, allowedOrigins)
    : null;

  const groqApiKey = env.AI_STUDIO_GROQ_API_KEY || env.GROQ_API_KEY || env.Groq_Api_key;
  if (!groqApiKey) return errorResponse('AI_STUDIO_GROQ_API_KEY or GROQ_API_KEY is not configured on the Worker.', 503, corsHeaders);

  const contentLength = Number(request.headers.get('Content-Length') || 0);
  if (contentLength > MAX_AI_STUDIO_REQUEST_BYTES) {
    return errorResponse('This AI Studio request is too large. Reduce the project context and try again.', 413, corsHeaders);
  }
  const body = await readJson(request);
  if (!body || !Array.isArray(body.messages) || body.messages.length === 0 || body.messages.length > 20) {
    return errorResponse('A valid AI Studio request with messages is required.', 400, corsHeaders);
  }
  if (new TextEncoder().encode(JSON.stringify(body)).length > MAX_AI_STUDIO_REQUEST_BYTES ||
      body.messages.some((message) => !message || !['system', 'user', 'assistant'].includes(message.role) ||
        typeof message.content !== 'string' || message.content.length > MAX_AI_STUDIO_REQUEST_BYTES)) {
    return errorResponse('The AI Studio request contains invalid or oversized messages.', 400, corsHeaders);
  }

  const usageDate = new Date().toISOString().slice(0, 10);
  let usage;
  if (session) {
    usage = await env.CHAT_HISTORY.prepare(
      'INSERT INTO ai_studio_daily_usage (user_id, usage_date, request_count) VALUES (?, ?, 1) ' +
      'ON CONFLICT(user_id) DO UPDATE SET ' +
      'usage_date = excluded.usage_date, ' +
      'request_count = CASE WHEN ai_studio_daily_usage.usage_date = excluded.usage_date ' +
      'THEN ai_studio_daily_usage.request_count + 1 ELSE 1 END ' +
      'WHERE ai_studio_daily_usage.usage_date <> excluded.usage_date ' +
      'OR ai_studio_daily_usage.request_count < ? RETURNING request_count'
    ).bind(session.user_id, usageDate, MAX_AI_STUDIO_REQUESTS_PER_DAY).first();
  } else {
    const ipAddress = request.headers.get('CF-Connecting-IP');
    if (typeof env.AI_STUDIO_IP_HASH_SECRET !== 'string' || env.AI_STUDIO_IP_HASH_SECRET.length < 32) {
      return errorResponse('Guest AI Studio is not configured. Set AI_STUDIO_IP_HASH_SECRET on the Worker.', 503, corsHeaders);
    }
    if (!ipAddress) {
      return errorResponse('The Worker could not determine your network address for the guest usage limit.', 503, corsHeaders);
    }
    const hashKey = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(env.AI_STUDIO_IP_HASH_SECRET),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const ipSignature = new Uint8Array(await crypto.subtle.sign(
      'HMAC',
      hashKey,
      new TextEncoder().encode(ipAddress)
    ));
    const ipHash = Array.from(ipSignature, (byte) => byte.toString(16).padStart(2, '0')).join('');

    usage = await env.CHAT_HISTORY.prepare(
      'INSERT INTO ai_studio_anonymous_daily_usage (ip_hash, usage_date, request_count) VALUES (?, ?, 1) ' +
      'ON CONFLICT(ip_hash) DO UPDATE SET ' +
      'usage_date = excluded.usage_date, ' +
      'request_count = CASE WHEN ai_studio_anonymous_daily_usage.usage_date = excluded.usage_date ' +
      'THEN ai_studio_anonymous_daily_usage.request_count + 1 ELSE 1 END ' +
      'WHERE ai_studio_anonymous_daily_usage.usage_date <> excluded.usage_date ' +
      'OR ai_studio_anonymous_daily_usage.request_count < ? RETURNING request_count'
    ).bind(ipHash, usageDate, MAX_AI_STUDIO_REQUESTS_PER_DAY).first();
  }
  if (!usage) {
    return errorResponse(
      session
        ? "You've reached today's 10 built-in AI Studio requests for this account. Your limit resets at midnight UTC. You can still use an AI Studio provider with your own API key."
        : "You've reached today's 10 built-in AI Studio requests for this network. Your limit resets at midnight UTC. You can sign in to use your account's separate limit or choose a provider with your own API key.",
      429,
      corsHeaders
    );
  }

  const temperature = typeof body.temperature === 'number' && Number.isFinite(body.temperature)
    ? Math.max(0, Math.min(2, body.temperature))
    : 0.2;
  const maxCompletionTokens = Number.isInteger(body.max_tokens)
    ? Math.max(1, Math.min(body.max_tokens, MAX_AI_STUDIO_COMPLETION_TOKENS))
    : MAX_AI_STUDIO_COMPLETION_TOKENS;
  const groqRequestBody = {
    model: 'openai/gpt-oss-20b',
    messages: body.messages,
    temperature,
    max_completion_tokens: maxCompletionTokens
  };
  if (body.response_format?.type === 'json_object') {
    groqRequestBody.response_format = AI_STUDIO_PROJECT_RESPONSE_FORMAT;
  }

  const groqResponse = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${groqApiKey}`
    },
    body: JSON.stringify(groqRequestBody)
  });
  return proxyJsonResponse(groqResponse, corsHeaders);
}

async function handleImageGeneration(request, env, corsHeaders) {
  if (!env.AI) {
    return errorResponse('Workers AI binding AI is not configured. Add the AI binding to the Worker and deploy it.', 503, corsHeaders);
  }

  const body = await readJson(request);
  if (!body) return errorResponse('Invalid JSON request.', 400, corsHeaders);
  if (typeof body.prompt !== 'string' || !body.prompt.trim() || body.prompt.length > 2048) {
    return errorResponse('An image prompt of 1 to 2048 characters is required.', 400, corsHeaders);
  }

  const result = await env.AI.run('@cf/black-forest-labs/flux-1-schnell', {
    prompt: body.prompt.trim()
  });
  if (!result || typeof result.image !== 'string') {
    return errorResponse('Workers AI returned no image.', 502, corsHeaders);
  }

  const imageBytes = Uint8Array.from(atob(result.image), (character) => character.charCodeAt(0));
  return new Response(imageBytes, {
    status: 200,
    headers: {
      ...corsHeaders,
      'Cache-Control': 'no-store',
      'Content-Type': 'image/jpeg'
    }
  });
}

export default {
  async scheduled(controller, env) {
    if (!env.CHAT_HISTORY) throw new Error('Cloudflare D1 binding CHAT_HISTORY is not configured.');
    const usageDate = new Date(controller.scheduledTime).toISOString().slice(0, 10);
    await env.CHAT_HISTORY.prepare(
      'DELETE FROM ai_studio_anonymous_daily_usage WHERE usage_date < ?'
    ).bind(usageDate).run();
  },

  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || '';
    const allowedOrigins = (env.ALLOWED_ORIGIN || '')
      .split(',')
      .map((value) => value.trim().replace(/\/$/, ''))
      .filter(Boolean);
    const isAccountRoute = url.pathname.startsWith('/api/');
    if (isAccountRoute && !allowedOrigins.length) {
      return new Response('ALLOWED_ORIGIN must be configured for account routes.', { status: 503 });
    }
    if (allowedOrigins.length && origin && !allowedOrigins.includes(origin)) {
      return new Response('Forbidden', { status: 403 });
    }
    if (isAccountRoute && !origin) return new Response('Forbidden', { status: 403 });

    const corsHeaders = {
      'Access-Control-Allow-Origin': origin || allowedOrigins[0] || '*',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Vary': 'Origin'
    };
    if (request.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });

    try {
      if (url.pathname === '/api/images/generate') {
        if (request.method !== 'POST') return errorResponse('Method not allowed.', 405, corsHeaders);
        return await handleImageGeneration(request, env, corsHeaders);
      }
      if (url.pathname === '/api/search') {
        return await handleWebSearch(request, corsHeaders);
      }
      if (url.pathname === '/api/ai-studio') {
        return await handleBuiltInAiStudio(request, env, corsHeaders, allowedOrigins);
      }
      if (url.pathname === '/api/account') {
        return await handleAccount(request, env, corsHeaders, allowedOrigins);
      }
      if (url.pathname === '/api/memories' || url.pathname.startsWith('/api/memories/')) {
        return await handleMemories(request, env, url, corsHeaders, allowedOrigins);
      }
      if (url.pathname === '/api/chats' || url.pathname.startsWith('/api/chats/')) {
        return await handleChats(request, env, url, corsHeaders, allowedOrigins);
      }
      if (url.pathname !== '/') return errorResponse('Not found.', 404, corsHeaders);
      if (request.method !== 'POST') return errorResponse('Method not allowed.', 405, corsHeaders);
      return await handleGroq(request, env, corsHeaders);
    } catch (error) {
      console.error('Worker request failed.', error);
      return errorResponse('The service could not complete the request.', 500, corsHeaders);
    }
  }
};
