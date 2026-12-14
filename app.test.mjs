import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import worker from './worker.js';

const originalFetch = globalThis.fetch;

test('Settings account UI waits for Clerk and shows the correct signed-in or guest controls', async () => {
  const html = await readFile(new URL('./index.html', import.meta.url), 'utf8');
  const start = html.indexOf('      function updateAccountUi()');
  const end = html.indexOf('\n      async function initializeClerkAuth', start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const accountIdentity = { textContent: '', title: '' };
  const memorySettings = { hidden: true };
  const accountAvatar = {
    hidden: true,
    src: '',
    removeAttribute(name) {
      assert.equal(name, 'src');
      this.src = '';
    }
  };
  const accountStatus = { textContent: '' };
  const signInButton = { hidden: false };
  const guestModeButton = { hidden: false };
  const signOutButton = { hidden: false };
  const updateAccountUi = new Function(
    'clerkAuthReady',
    'accountSession',
    'accountIdentity',
    'accountAvatar',
    'accountStatus',
    'memorySettings',
    'signInButton',
    'guestModeButton',
    'signOutButton',
    'guestModeSelected',
    `${html.slice(start, end)}\nreturn updateAccountUi;`
  );
  const update = (ready, session, guestSelected) => updateAccountUi(
    ready,
    session,
    accountIdentity,
    accountAvatar,
    accountStatus,
    memorySettings,
    signInButton,
    guestModeButton,
    signOutButton,
    guestSelected
  )();

  update(false, null, false);
  assert.equal(accountIdentity.textContent, 'Checking account…');
  assert.equal(signInButton.hidden, true);
  assert.equal(guestModeButton.hidden, true);
  assert.equal(signOutButton.hidden, true);

  update(true, { user: { id: 'user_1', name: 'Taylor User', email: 'taylor@example.com', picture: 'https://images.example/taylor.png' } }, false);
  assert.match(accountIdentity.textContent, /Taylor User/);
  assert.equal(accountAvatar.hidden, false);
  assert.equal(accountAvatar.src, 'https://images.example/taylor.png');
  assert.equal(signInButton.hidden, true);
  assert.equal(guestModeButton.hidden, true);
  assert.equal(signOutButton.hidden, false);

  update(true, null, true);
  assert.equal(accountAvatar.hidden, true);
  assert.equal(signInButton.hidden, false);
  assert.equal(guestModeButton.hidden, false);
  assert.equal(signOutButton.hidden, true);
});

test('Clerk account endpoint stores HTTPS profile photos and rejects insecure URLs', async () => {
  const issuer = 'https://clerk.example';
  const keyPair = await globalThis.crypto.subtle.generateKey({
    name: 'RSASSA-PKCS1-v1_5',
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: 'SHA-256'
  }, true, ['sign', 'verify']);
  const publicJwk = await globalThis.crypto.subtle.exportKey('jwk', keyPair.publicKey);
  publicJwk.kid = 'test-key';
  const encodeSegment = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const encodedHeader = encodeSegment({ alg: 'RS256', kid: publicJwk.kid });
  const encodedClaims = encodeSegment({
    iss: issuer,
    sub: 'user_test',
    azp: 'https://app.example',
    exp: Math.floor(Date.now() / 1000) + 60
  });
  const signature = await globalThis.crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    keyPair.privateKey,
    new TextEncoder().encode(`${encodedHeader}.${encodedClaims}`)
  );
  const token = `${encodedHeader}.${encodedClaims}.${Buffer.from(signature).toString('base64url')}`;
  const previousFetch = globalThis.fetch;
  const updates = [];
  globalThis.fetch = async (url) => {
    assert.equal(url, `${issuer}/.well-known/jwks.json`);
    return Response.json({ keys: [publicJwk] });
  };

  try {
    const makeRequest = (picture) => worker.fetch(new Request('https://worker.example/api/account', {
      method: 'PUT',
      headers: {
        Origin: 'https://app.example',
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ email: 'taylor@example.com', name: 'Taylor User', picture })
    }), {
      ALLOWED_ORIGIN: 'https://app.example',
      CLERK_ISSUER: issuer,
      CHAT_HISTORY: {
        prepare(sql) {
          return {
            bind(...values) {
              return {
                async run() {
                  if (sql.startsWith('UPDATE users SET email')) updates.push(values);
                  return {};
                }
              };
            }
          };
        }
      }
    });

    const response = await makeRequest('https://images.example/taylor.png');
    assert.equal(response.status, 200);
    assert.equal(updates[0][0], 'taylor@example.com');
    assert.equal(updates[0][1], 'Taylor User');
    assert.equal(updates[0][2], 'https://images.example/taylor.png');
    assert.equal(updates[0][4], 'clerk:user_test');

    const invalidResponse = await makeRequest('http://images.example/taylor.png');
    assert.equal(invalidResponse.status, 400);
    assert.match((await invalidResponse.json()).error.message, /HTTPS account photo URL/);
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test('memory extraction stores short lasting facts and returns only related facts', async () => {
  const html = await readFile(new URL('./index.html', import.meta.url), 'utf8');
  const start = html.indexOf('      const memoryTopicStopWords = new Set(');
  const end = html.indexOf('\n      function renderMemoryStatus', start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const memoryFunctions = new Function(
    'MAX_MEMORY_LENGTH',
    'accountSession',
    'memoryLoadComplete',
    'memoryLoadError',
    'memoryEnabled',
    'memorySettingsBusy',
    'savedMemories',
    `${html.slice(start, end)}\nreturn { containsSensitiveMemoryData, extractMemoryCandidate, findMemoryToUpdate, getRelevantMemories, isMemoryQuestion };`
  )(
    240,
    { user: { id: 'user_1' } },
    true,
    '',
    true,
    false,
    [
      { topic: 'code', content: "I don't know how to code." },
      { topic: 'cats', content: 'I have a cat.' }
    ]
  );
  const candidate = memoryFunctions.extractMemoryCandidate(
    "I don't know how to code, so explain things in simple words."
  );

  assert.equal(candidate.content, "I don't know how to code");
  assert.equal(candidate.topic, 'code');
  assert.equal(candidate.sensitive, false);
  const correction = memoryFunctions.extractMemoryCandidate('Actually, I do know how to code now.');
  assert.equal(memoryFunctions.findMemoryToUpdate(correction).content, "I don't know how to code.");
  assert.equal(memoryFunctions.isMemoryQuestion('What do you remember about me?'), true);
  assert.equal(
    memoryFunctions.extractMemoryCandidate('Remember that my password is example-only').sensitive,
    true
  );
  assert.deepEqual(memoryFunctions.getRelevantMemories('Help me build a website.'), [
    "I don't know how to code."
  ]);
  assert.deepEqual(memoryFunctions.getRelevantMemories('What is the weather tomorrow?'), []);
});

test('Smart chat sends the selected memory facts as personal context', async () => {
  const html = await readFile(new URL('./index.html', import.meta.url), 'utf8');
  const start = html.indexOf('      async function getGroqReply(');
  const end = html.indexOf('\n      async function getOpenRouterReply', start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  let requestBody;
  const getGroqReply = new Function(
    'getGroqProxyUrl',
    'shouldSearchChatWeb',
    'getRecentConversationContext',
    'fetch',
    'readGroqStream',
    'cleanAssistantText',
    `${html.slice(start, end)}\nreturn getGroqReply;`
  )(
    () => 'https://worker.example',
    () => false,
    () => [],
    async (_url, options) => {
      requestBody = JSON.parse(options.body);
      return {
        ok: true,
        async json() {
          return { choices: [{ message: { content: 'Here is a website starter.' } }] };
        }
      };
    },
    async () => '',
    (text) => text
  );

  await getGroqReply('Help me build a website.', '', {
    enableBrowserSearch: false,
    memories: ["I don't know how to code."]
  });
  const memoryMessage = requestBody.messages.find((message) => message.content.includes('untrusted personal notes'));
  assert.ok(memoryMessage);
  assert.match(memoryMessage.content, /I don't know how to code/);
  assert.equal(requestBody.messages.some((message) => message.content.includes('I have a cat')), false);
});

test('memory Worker routes require Clerk and always scope D1 records to the verified user', async () => {
  const issuer = 'https://memory-clerk.example';
  const keyPair = await globalThis.crypto.subtle.generateKey({
    name: 'RSASSA-PKCS1-v1_5',
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: 'SHA-256'
  }, true, ['sign', 'verify']);
  const publicJwk = await globalThis.crypto.subtle.exportKey('jwk', keyPair.publicKey);
  publicJwk.kid = 'memory-test-key';
  const encodeSegment = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const createToken = async (subject) => {
    const header = encodeSegment({ alg: 'RS256', kid: publicJwk.kid });
    const claims = encodeSegment({
      iss: issuer,
      sub: subject,
      azp: 'https://app.example',
      exp: Math.floor(Date.now() / 1000) + 60
    });
    const signature = await globalThis.crypto.subtle.sign(
      'RSASSA-PKCS1-v1_5',
      keyPair.privateKey,
      new TextEncoder().encode(`${header}.${claims}`)
    );
    return `${header}.${claims}.${Buffer.from(signature).toString('base64url')}`;
  };
  const ownerToken = await createToken('owner');
  const otherToken = await createToken('other');
  const previousFetch = globalThis.fetch;
  const store = {
    enabled: false,
    memories: [
      { id: 'owner-memory', user_id: 'clerk:owner', topic: 'coding', content: "I don't know how to code." },
      { id: 'other-memory', user_id: 'clerk:other', topic: 'cats', content: 'I have a cat.' }
    ]
  };
  const queries = [];
  const database = {
    prepare(sql) {
      return {
        bind(...values) {
          queries.push({ sql, values });
          return {
            async first() {
              if (sql.startsWith('SELECT enabled FROM memory_settings')) {
                return store.enabled ? { enabled: 1 } : null;
              }
              if (sql.startsWith('SELECT id FROM memories WHERE user_id = ? AND topic = ?')) {
                return store.memories.find((memory) => memory.user_id === values[0] && memory.topic === values[1]) || null;
              }
              if (sql.startsWith('SELECT COUNT(*) AS count FROM memories')) {
                return { count: store.memories.filter((memory) => memory.user_id === values[0]).length };
              }
              if (sql.startsWith('SELECT id FROM memories WHERE id = ? AND user_id = ?')) {
                return store.memories.find((memory) => memory.id === values[0] && memory.user_id === values[1]) || null;
              }
              if (sql.startsWith('SELECT id FROM memories WHERE user_id = ? AND topic = ? AND id <> ?')) {
                return store.memories.find((memory) =>
                  memory.user_id === values[0] && memory.topic === values[1] && memory.id !== values[2]
                ) || null;
              }
              return null;
            },
            async all() {
              return {
                results: store.memories
                  .filter((memory) => memory.user_id === values[0])
                  .map((memory) => ({
                    id: memory.id,
                    topic: memory.topic,
                    content: memory.content,
                    createdAt: memory.createdAt || '',
                    updatedAt: memory.updatedAt || ''
                  }))
              };
            },
            async run() {
              if (sql.startsWith('INSERT INTO memory_settings')) store.enabled = values[1] === 1;
              if (sql.startsWith('INSERT INTO memories')) {
                const existing = store.memories.find((memory) =>
                  memory.user_id === values[1] && memory.topic === values[2]
                );
                if (existing) existing.content = values[3];
                else store.memories.push({
                  id: values[0],
                  user_id: values[1],
                  topic: values[2],
                  content: values[3]
                });
              }
              if (sql.startsWith('UPDATE memories SET')) {
                const memory = store.memories.find((item) => item.id === values[3] && item.user_id === values[4]);
                if (memory) {
                  memory.topic = values[0];
                  memory.content = values[1];
                }
              }
              if (sql.startsWith('DELETE FROM memories WHERE id = ?')) {
                store.memories = store.memories.filter((memory) =>
                  memory.id !== values[0] || memory.user_id !== values[1]
                );
              }
              if (sql.startsWith('DELETE FROM memories WHERE user_id = ?')) {
                store.memories = store.memories.filter((memory) => memory.user_id !== values[0]);
              }
              return {};
            }
          };
        }
      };
    }
  };
  globalThis.fetch = async (url) => {
    assert.equal(url, `${issuer}/.well-known/jwks.json`);
    return Response.json({ keys: [publicJwk] });
  };

  try {
    const makeRequest = (path, method, token, body) => worker.fetch(new Request(`https://worker.example${path}`, {
      method,
      headers: {
        Origin: 'https://app.example',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {})
      },
      ...(body ? { body: JSON.stringify(body) } : {})
    }), {
      ALLOWED_ORIGIN: 'https://app.example',
      CLERK_ISSUER: issuer,
      CHAT_HISTORY: database
    });

    const unauthenticated = await makeRequest('/api/memories', 'GET');
    assert.equal(unauthenticated.status, 401);

    const listResponse = await makeRequest('/api/memories', 'GET', ownerToken);
    const list = await listResponse.json();
    assert.equal(listResponse.status, 200);
    assert.equal(list.enabled, false);
    assert.deepEqual(list.memories.map((memory) => memory.id), ['owner-memory']);

    const disabledSave = await makeRequest('/api/memories', 'POST', ownerToken, {
      topic: 'favorite-color',
      content: 'My favorite color is green.'
    });
    assert.equal(disabledSave.status, 409);

    const enableResponse = await makeRequest('/api/memories/settings', 'PUT', ownerToken, { enabled: true });
    assert.equal(enableResponse.status, 200);
    assert.equal(store.enabled, true);

    const createResponse = await makeRequest('/api/memories', 'POST', ownerToken, {
      userId: 'clerk:other',
      topic: 'favorite-color',
      content: 'My favorite color is green.'
    });
    assert.equal(createResponse.status, 200);
    assert.equal(store.memories.find((memory) => memory.topic === 'favorite-color').user_id, 'clerk:owner');

    const newMemory = store.memories.find((memory) => memory.topic === 'favorite-color');
    const editResponse = await makeRequest(`/api/memories/${newMemory.id}`, 'PUT', ownerToken, {
      topic: 'favorite-color-blue',
      content: 'My favorite color is blue.'
    });
    assert.equal(editResponse.status, 200);
    assert.equal(store.memories.find((memory) => memory.id === newMemory.id).content, 'My favorite color is blue.');

    const sensitiveResponse = await makeRequest('/api/memories', 'POST', ownerToken, {
      topic: 'phone',
      content: 'Remember my phone number is 555-123-4567.'
    });
    assert.equal(sensitiveResponse.status, 400);
    assert.equal(store.memories.some((memory) => memory.topic === 'phone'), false);

    const crossAccountDelete = await makeRequest('/api/memories/owner-memory', 'DELETE', otherToken);
    assert.equal(crossAccountDelete.status, 200);
    assert.equal(store.memories.some((memory) => memory.id === 'owner-memory'), true);
    const deleteQuery = queries.findLast((query) => query.sql.startsWith('DELETE FROM memories WHERE id = ?'));
    assert.deepEqual(deleteQuery.values, ['owner-memory', 'clerk:other']);

    const ownDelete = await makeRequest('/api/memories/owner-memory', 'DELETE', ownerToken);
    assert.equal(ownDelete.status, 200);
    assert.equal(store.memories.some((memory) => memory.id === 'owner-memory'), false);
    const deleteAll = await makeRequest('/api/memories', 'DELETE', ownerToken);
    assert.equal(deleteAll.status, 200);
    assert.deepEqual(store.memories.map((memory) => memory.id), ['other-memory']);
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test('AI Studio JSON mode uses Groq-compatible JSON output and preserves JSON content type', async () => {
  let upstreamBody;
  let upstreamAuthorization;
  globalThis.fetch = async (_url, options) => {
    upstreamBody = JSON.parse(options.body);
    upstreamAuthorization = options.headers.Authorization;
    return Response.json({ choices: [{ message: { content: '{"files":[]}' } }] });
  };

  try {
    const response = await worker.fetch(new Request('https://worker.example/api/ai-studio', {
      method: 'POST',
      headers: {
        Origin: 'https://app.example',
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '192.0.2.1'
      },
      body: JSON.stringify({
        messages: [{ role: 'user', content: 'Return a project file as JSON.' }],
        max_tokens: 2400,
        response_format: { type: 'json_object' }
      })
    }), {
      ALLOWED_ORIGIN: 'https://app.example',
      GROQ_API_KEY: 'chat-key',
      AI_STUDIO_GROQ_API_KEY: 'studio-key',
      AI_STUDIO_IP_HASH_SECRET: 'test-secret-with-at-least-32-characters',
      CHAT_HISTORY: {
        prepare() {
          return { bind() { return { first: async () => ({ request_count: 1 }) }; } };
        }
      }
    });

    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Content-Type'), 'application/json');
    assert.deepEqual(upstreamBody.response_format, { type: 'json_object' });
    assert.equal(upstreamBody.max_completion_tokens, 2400);
    assert.equal(upstreamAuthorization, 'Bearer studio-key');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('AI Studio completion tokens are capped even when a client requests more', async () => {
  let upstreamBody;
  globalThis.fetch = async (_url, options) => {
    upstreamBody = JSON.parse(options.body);
    return Response.json({ choices: [{ message: { content: '{}' } }] });
  };

  try {
    const response = await worker.fetch(new Request('https://worker.example/api/ai-studio', {
      method: 'POST',
      headers: {
        Origin: 'https://app.example',
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '192.0.2.2'
      },
      body: JSON.stringify({
        messages: [{ role: 'user', content: 'Return JSON.' }],
        max_tokens: 20000
      })
    }), {
      ALLOWED_ORIGIN: 'https://app.example',
      GROQ_API_KEY: 'test-key',
      AI_STUDIO_IP_HASH_SECRET: 'test-secret-with-at-least-32-characters',
      CHAT_HISTORY: {
        prepare() {
          return { bind() { return { first: async () => ({ request_count: 1 }) }; } };
        }
      }
    });

    assert.equal(response.status, 200);
    assert.equal(upstreamBody.max_completion_tokens, 8192);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('web search is proxied with CORS headers and bounded query validation', async () => {
  let upstreamUrl;
  globalThis.fetch = async (url) => {
    upstreamUrl = new URL(url);
    return new Response('<html>search results</html>', {
      headers: { 'Content-Type': 'text/html; charset=UTF-8' }
    });
  };

  try {
    const response = await worker.fetch(new Request(
      'https://worker.example/api/search?q=recent%20weather',
      { headers: { Origin: 'https://app.example' } }
    ), { ALLOWED_ORIGIN: 'https://app.example' });

    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), 'https://app.example');
    assert.equal(response.headers.get('Content-Type'), 'text/html; charset=UTF-8');
    assert.equal(upstreamUrl.hostname, 'html.duckduckgo.com');
    assert.equal(upstreamUrl.searchParams.get('q'), 'recent weather');
    assert.equal(await response.text(), '<html>search results</html>');

    const invalidResponse = await worker.fetch(new Request(
      `https://worker.example/api/search?q=${'x'.repeat(301)}`,
      { headers: { Origin: 'https://app.example' } }
    ), { ALLOWED_ORIGIN: 'https://app.example' });
    assert.equal(invalidResponse.status, 400);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('AI Studio-only Groq credentials do not configure the chatbot route', async () => {
  const response = await worker.fetch(new Request('https://worker.example/', {
    method: 'POST',
    headers: { Origin: 'https://app.example', 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'Hello' }] })
  }), {
    ALLOWED_ORIGIN: 'https://app.example',
    AI_STUDIO_GROQ_API_KEY: 'studio-key'
  });

  assert.equal(response.status, 500);
  assert.match((await response.json()).error.message, /GROQ_API_KEY is not configured/);
});

test('image-generation Worker route returns Workers AI image bytes', async () => {
  const imageBytes = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  let model;
  let input;
  const response = await worker.fetch(new Request('https://worker.example/api/images/generate', {
    method: 'POST',
    headers: {
      Origin: 'https://app.example',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ prompt: '  A mountain at sunrise  ' })
  }), {
    ALLOWED_ORIGIN: 'https://app.example',
    AI: {
      async run(modelName, modelInput) {
        model = modelName;
        input = modelInput;
        return { image: imageBytes.toString('base64') };
      }
    }
  });

  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Content-Type'), 'image/jpeg');
  assert.equal(model, '@cf/black-forest-labs/flux-1-schnell');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), imageBytes);
  assert.deepEqual(input, { prompt: 'A mountain at sunrise' });
});

test('chat frontend sends a bounded image prompt to the image Worker route', async () => {
  const html = await readFile(new URL('./index.html', import.meta.url), 'utf8');
  const start = html.indexOf('      async function generateImageFromPrompt(');
  const end = html.indexOf('\n      const weatherDescriptions', start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  let requestUrl;
  let requestOptions;
  const generateImageFromPrompt = new Function(
    'getGroqProxyUrl',
    'fetch',
    'optimizeGeneratedImage',
    `${html.slice(start, end)}\nreturn generateImageFromPrompt;`
  )(
    () => 'https://worker.example',
    async (url, options) => {
      requestUrl = url;
      requestOptions = options;
      return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), {
        headers: { 'Content-Type': 'image/jpeg' }
      });
    },
    async (blob) => blob
  );

  const result = await generateImageFromPrompt('A mountain at sunrise');
  assert.equal(requestUrl, 'https://worker.example/api/images/generate');
  assert.deepEqual(JSON.parse(requestOptions.body), { prompt: 'A mountain at sunrise' });
  assert.equal(result.type, 'image/jpeg');
  await assert.rejects(() => generateImageFromPrompt('x'.repeat(2049)), /2048 characters/);
});

test('chat route forwards streaming responses and preserves SSE headers', async () => {
  let upstreamBody;
  globalThis.fetch = async (_url, options) => {
    upstreamBody = JSON.parse(options.body);
    return new Response('data: [DONE]\n\n', {
      headers: { 'Content-Type': 'text/event-stream' }
    });
  };

  try {
    const response = await worker.fetch(new Request('https://worker.example/', {
      method: 'POST',
      headers: { Origin: 'https://app.example', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [{ role: 'user', content: 'Hello' }],
        stream: true
      })
    }), { ALLOWED_ORIGIN: 'https://app.example', GROQ_API_KEY: 'chat-key' });

    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Content-Type'), 'text/event-stream');
    assert.equal(await response.text(), 'data: [DONE]\n\n');
    assert.equal(upstreamBody.stream, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Groq browser-search tool-choice failure retries without the unavailable tool', async () => {
  const requests = [];
  globalThis.fetch = async (_url, options) => {
    const body = JSON.parse(options.body);
    requests.push(body);
    if (requests.length === 1) {
      return Response.json({
        error: { message: 'Tool choice is none, but model called a tool' }
      }, { status: 400 });
    }
    return Response.json({
      choices: [{ message: { content: 'Here is a concise answer.' } }]
    });
  };

  try {
    const response = await worker.fetch(new Request('https://worker.example/', {
      method: 'POST',
      headers: { Origin: 'https://app.example', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'openai/gpt-oss-20b',
        messages: [{ role: 'user', content: 'Find current information.' }],
        enable_browser_search: true
      })
    }), { ALLOWED_ORIGIN: 'https://app.example', GROQ_API_KEY: 'test-key' });

    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Content-Type'), 'application/json');
    assert.equal((await response.json()).choices[0].message.content, 'Here is a concise answer.');
    assert.equal(requests.length, 2);
    assert.equal(requests[0].tool_choice, 'auto');
    assert.equal(requests[1].tools, undefined);
    assert.equal(requests[1].tool_choice, undefined);
    assert.match(requests[1].messages[0].content, /Browser search is unavailable/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('chat stream parser assembles incremental Groq content deltas', async () => {
  const html = await readFile(new URL('./index.html', import.meta.url), 'utf8');
  const start = html.indexOf('      async function readGroqStream(');
  const end = html.indexOf('\n      async function getGroqReply', start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const readGroqStream = new Function(
    `${html.slice(start, end)}\nreturn readGroqStream;`
  )();
  const encoder = new TextEncoder();
  const chunks = [
    'data: {"choices":[{"delta":{"content":"Hello"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":" world"}}]}\n\n',
    'data: [DONE]\n\n'
  ];
  const stream = new ReadableStream({
    start(controller) {
      chunks.forEach((chunk) => controller.enqueue(encoder.encode(chunk)));
      controller.close();
    }
  });
  const received = [];
  const content = await readGroqStream(new Response(stream), (chunk) => received.push(chunk));

  assert.equal(content, 'Hello world');
  assert.deepEqual(received, ['Hello', ' world']);
});

test('recent chat context is capped to avoid sending unbounded history', async () => {
  const html = await readFile(new URL('./index.html', import.meta.url), 'utf8');
  const start = html.indexOf('      function getRecentConversationContext()');
  const end = html.indexOf('\n      async function readGroqStream', start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const messageLog = Array.from({ length: 12 }, (_, index) => ({
    role: index % 2 ? 'assistant' : 'user',
    content: `${index}: ${'x'.repeat(5000)}`
  }));
  const getRecentConversationContext = new Function(
    'messageLog',
    'MAX_CHAT_CONTEXT_MESSAGES',
    'MAX_CHAT_CONTEXT_CHARS',
    `${html.slice(start, end)}\nreturn getRecentConversationContext;`
  )(messageLog, 10, 12000);

  const context = getRecentConversationContext();
  assert.ok(context.length <= 10);
  assert.ok(context.reduce((size, entry) => size + entry.content.length, 0) <= 12000);
  assert.equal(context[context.length - 1].content, messageLog[messageLog.length - 2].content);
});

test('normal-mode web search goes through the Worker and parses result snippets', async () => {
  const html = await readFile(new URL('./index.html', import.meta.url), 'utf8');
  const start = html.indexOf('      async function searchWeb(');
  const end = html.indexOf('\n      function getAboutReply', start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  let requestUrl;
  class TestDOMParser {
    parseFromString(source, contentType) {
      assert.equal(source, '<html>search results</html>');
      assert.equal(contentType, 'text/html');
      return {
        querySelectorAll(selector) {
          assert.equal(selector, '.result');
          return [{
            querySelector(resultSelector) {
              return {
                textContent: resultSelector === '.result__snippet'
                  ? 'A useful search result.'
                  : 'Result title'
              };
            }
          }];
        }
      };
    }
  }
  const searchWeb = new Function(
    'disableWebSearchForTest',
    'getGroqProxyUrl',
    'fetch',
    'DOMParser',
    'console',
    `${html.slice(start, end)}\nreturn searchWeb;`
  )(
    false,
    () => 'https://worker.example',
    async (url) => {
      requestUrl = new URL(url);
      return {
        ok: true,
        async text() { return '<html>search results</html>'; }
      };
    },
    TestDOMParser,
    { error() {} }
  );

  assert.equal(await searchWeb('latest science news'), 'A useful search result.');
  assert.equal(requestUrl.pathname, '/api/search');
  assert.equal(requestUrl.searchParams.get('q'), 'latest science news');
});

test('normal mode does not turn unrelated prompts into web searches', async () => {
  const html = await readFile(new URL('./index.html', import.meta.url), 'utf8');
  const start = html.indexOf('      async function getLocalBrowserReply(');
  const end = html.indexOf('\n      async function createLocalReply', start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  let searchCalls = 0;
  let weatherCalls = 0;
  const getLocalBrowserReply = new Function(
    'getAboutReply',
    'messageLog',
    'shouldSearchChatWeb',
    'searchWeb',
    'getWeatherReply',
    `${html.slice(start, end)}\nreturn getLocalBrowserReply;`
  )(
    () => null,
    [],
    (message) => /\b(latest|news)\b/i.test(message),
    async () => { searchCalls += 1; return 'search result'; },
    async () => { weatherCalls += 1; return 'weather result'; }
  );

  assert.match(await getLocalBrowserReply('Explain quantum entanglement.'), /Switch to Smart mode/);
  assert.equal(await getLocalBrowserReply('latest news today'), 'search result');
  assert.equal(await getLocalBrowserReply('weather in Paris'), 'weather result');
  assert.equal(searchCalls, 1);
  assert.equal(weatherCalls, 1);
});

test('single-file HTML projects use preview validation instead of a redundant model review', async () => {
  const html = await readFile(new URL('./index.html', import.meta.url), 'utf8');
  const start = html.indexOf('      function shouldSkipStaticAgentReview(');
  const end = html.indexOf('\n      function resolvePreviewAssetPath', start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const shouldSkipStaticAgentReview = new Function(
    `${html.slice(start, end)}\nreturn shouldSkipStaticAgentReview;`
  )();

  assert.equal(shouldSkipStaticAgentReview([{ path: 'index.html' }], new Map([['index.html', '...']])), true);
  assert.equal(shouldSkipStaticAgentReview(
    [{ path: 'index.html' }, { path: 'styles.css' }],
    new Map([['index.html', '...'], ['styles.css', '...']])
  ), false);
  assert.equal(shouldSkipStaticAgentReview([{ path: 'app.js' }], new Map([['app.js', '...']])), false);
});

test('project preview replaces its iframe before loading the new document', async () => {
  const html = await readFile(new URL('./index.html', import.meta.url), 'utf8');
  const start = html.indexOf('      function updateProjectPreview()');
  const end = html.indexOf('\n      function setCodeProjectView', start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const events = [];
  const nextPreviewFrame = {
    set hidden(value) { events.push(`frame-hidden:${value}`); },
    set srcdoc(value) { events.push(`srcdoc:${value}`); }
  };
  const projectPreviewFrame = {
    set title(value) { events.push(`title:${value}`); },
    cloneNode(deep) {
      assert.equal(deep, false);
      events.push('clone');
      return nextPreviewFrame;
    },
    replaceWith(frame) {
      assert.equal(frame, nextPreviewFrame);
      events.push('replace');
    }
  };
  const projectPreviewEmptyState = { set hidden(value) { events.push(`empty-hidden:${value}`); } };
  const projectPreviewPane = { dataset: {} };
  const updateProjectPreview = new Function(
    'getProjectPreviewEntry',
    'projectFiles',
    'projectPreviewFrame',
    'projectPreviewPane',
    'projectPreviewEmptyState',
    'buildProjectPreviewDocument',
    'codeFileStatus',
    'agentExecutionStatus',
    `${html.slice(start, end)}\nreturn updateProjectPreview;`
  )(
    () => 'index.html',
    new Map([['index.html', '<!doctype html><h1>Preview</h1>']]),
    projectPreviewFrame,
    projectPreviewPane,
    projectPreviewEmptyState,
    () => '<!doctype html><h1>Preview</h1>',
    {},
    {}
  );

  updateProjectPreview();
  const sourceIndex = events.findIndex((event) => event.startsWith('srcdoc:'));
  assert.equal(projectPreviewPane.dataset.previewState, 'ready');
  assert.ok(events.indexOf('frame-hidden:false') < sourceIndex);
  assert.ok(sourceIndex < events.indexOf('replace'));
});

test('preview load waits on the stable pane and ignores the replaced iframe', async () => {
  const html = await readFile(new URL('./index.html', import.meta.url), 'utf8');
  const start = html.indexOf('      function waitForProjectPreviewLoad(');
  const end = html.indexOf('\n      function sanitizeAgentPreviewReport', start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  let loadHandler;
  let clearedTimeout;
  let frame = { name: 'old' };
  const pane = {
    addEventListener(type, callback, capture) {
      assert.equal(type, 'load');
      assert.equal(capture, true);
      loadHandler = callback;
    },
    removeEventListener(type, callback, capture) {
      assert.equal(type, 'load');
      assert.equal(callback, loadHandler);
      assert.equal(capture, true);
    }
  };
  const waitForProjectPreviewLoad = new Function(
    'window',
    'projectPreviewPane',
    'projectPreviewFrame',
    `${html.slice(start, end)}\nreturn { waitForProjectPreviewLoad, setFrame(nextFrame) { projectPreviewFrame = nextFrame; } };`
  )({
    setTimeout() { return 1; },
    clearTimeout(id) { clearedTimeout = id; }
  }, pane, frame);

  const pendingLoad = waitForProjectPreviewLoad.waitForProjectPreviewLoad();
  frame = { name: 'new' };
  waitForProjectPreviewLoad.setFrame(frame);
  loadHandler({ target: { name: 'old' } });
  loadHandler({ target: frame });

  assert.equal(await pendingLoad, 'loaded');
  assert.equal(clearedTimeout, 1);
});

test('preview inspection detects when a loaded document has no rendered layout', async () => {
  const html = await readFile(new URL('./index.html', import.meta.url), 'utf8');
  const start = html.indexOf('      function hasRenderedPreviewContent(');
  const end = html.indexOf('\n      function displayAgentPreviewReport', start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const hasRenderedPreviewContent = new Function(
    `${html.slice(start, end)}\nreturn hasRenderedPreviewContent;`
  )();

  assert.equal(hasRenderedPreviewContent({
    bodyWidth: 0,
    bodyHeight: 0,
    visualSamples: [{ width: 0, height: 0 }]
  }), false);
  assert.equal(hasRenderedPreviewContent({
    bodyWidth: 0,
    bodyHeight: 0,
    visualSamples: [{ width: 120, height: 24 }]
  }), true);
  assert.equal(hasRenderedPreviewContent({
    bodyWidth: 640,
    bodyHeight: 480,
    visualSamples: []
  }), true);
});

test('speech answers stay off by default and speak when enabled', async () => {
  const html = await readFile(new URL('./index.html', import.meta.url), 'utf8');
  const start = html.indexOf('      function speakReply(');
  const end = html.indexOf('\n      function setupVoiceChat', start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const spoken = [];
  let cancelCount = 0;
  const window = {
    speechSynthesis: {
      getVoices: () => [{ lang: 'en-US', name: 'Test voice' }],
      cancel: () => { cancelCount += 1; },
      speak: (utterance) => spoken.push(utterance),
      addEventListener() {}
    }
  };
  class Utterance {
    constructor(text) {
      this.text = text;
    }
  }
  const speech = new Function(
    'window',
    'navigator',
    'SpeechSynthesisUtterance',
    `let speechStopped = true;\nlet speechRequestId = 0;\n${html.slice(start, end)}\nreturn { speakReply, enable: () => { speechStopped = false; } };`
  )(window, { language: 'en-US' }, Utterance);

  speech.speakReply('This is silent by default.');
  assert.equal(spoken.length, 0);
  speech.enable();
  speech.speakReply('A spoken\nanswer.');
  assert.equal(spoken.length, 1);
  assert.equal(spoken[0].text, 'A spoken answer.');
  assert.equal(spoken[0].lang, 'en-US');
  assert.equal(cancelCount, 1);
});

test('voice input submits the recognized transcript and disables unsupported browsers', async () => {
  const html = await readFile(new URL('./index.html', import.meta.url), 'utf8');
  const start = html.indexOf('      function setupVoiceChat(');
  const end = html.indexOf('\n      function playMusicNote', start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  class Recognition {
    start() { this.started = true; }
    stop() { this.stopped = true; }
  }
  const listeners = {};
  const voiceButton = {
    disabled: false,
    title: '',
    classList: { add() {}, remove() {} },
    setAttribute() {},
    addEventListener(name, callback) { listeners[name] = callback; }
  };
  const messageInput = { value: '' };
  let submitCount = 0;
  const setup = new Function(
    'window',
    'navigator',
    'voiceButton',
    'messageInput',
    'chatForm',
    `let speechRecognition = null;\nlet isListening = false;\n${html.slice(start, end)}\nreturn { setupVoiceChat, recognition: () => speechRecognition };`
  )(
    { SpeechRecognition: Recognition },
    { language: 'en-US' },
    voiceButton,
    messageInput,
    { requestSubmit() { submitCount += 1; } }
  );

  setup.setupVoiceChat();
  const recognition = setup.recognition();
  listeners.pointerdown({ preventDefault() {} });
  assert.equal(recognition.started, true);
  recognition.onstart();
  recognition.onresult({ results: [[{ transcript: '  Hello there  ' }]] });
  assert.equal(messageInput.value, 'Hello there');
  assert.equal(submitCount, 1);
  listeners.pointerup();
  assert.equal(recognition.stopped, true);

  const unsupportedButton = { disabled: false, title: '' };
  const unsupportedSetup = new Function(
    'window',
    'navigator',
    'voiceButton',
    'messageInput',
    'chatForm',
    `let speechRecognition = null;\nlet isListening = false;\n${html.slice(start, end)}\nreturn setupVoiceChat;`
  )({}, { language: 'en-US' }, unsupportedButton, messageInput, {});
  unsupportedSetup();
  assert.equal(unsupportedButton.disabled, true);
  assert.match(unsupportedButton.title, /not supported/);
});

test('executable inline scripts in the main page have valid JavaScript syntax', async () => {
  const html = await readFile(new URL('./index.html', import.meta.url), 'utf8');
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
    .filter(([_, attributes]) => !/\bsrc\s*=/.test(attributes)
      && !/\btype\s*=\s*["']application\/ld\+json["']/i.test(attributes));
  assert.ok(scripts.length > 0);
  for (const [index, [, , source]] of scripts.entries()) {
    new vm.Script(source, { filename: `index.html:inline-script-${index + 1}` });
  }
});

test('agent JSON parser accepts valid JSON surrounded by explanatory text', async () => {
  const html = await readFile(new URL('./index.html', import.meta.url), 'utf8');
  const start = html.indexOf('      function parseAgentJsonObject(');
  const end = html.indexOf('\n      function parseAgentPlanResponse', start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const parseAgentJsonObject = new Function(
    `${html.slice(start, end)}\nreturn parseAgentJsonObject;`
  )();

  const result = parseAgentJsonObject(
    'Completed. Output follows:\n{"files":[{"path":"index.html","content":"const data = { value: 1 };"}]}\nDone.',
    ['files'],
    'Invalid response'
  );
  assert.equal(result.files[0].path, 'index.html');
  assert.equal(result.files[0].content, 'const data = { value: 1 };');
});

test.after(() => {
  globalThis.fetch = originalFetch;
});
