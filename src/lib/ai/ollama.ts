export type LlmScope = "default" | "assistant";

export type OllamaChatResult =
  | {
      ok: true;
      content: string;
      provider: "ollama" | "ollama_cloud" | "openai-compatible" | "gemini" | "groq";
      model: string;
    }
  | {
      ok: false;
      warning: string;
      provider: "disabled" | "ollama" | "ollama_cloud" | "openai-compatible" | "gemini" | "groq";
      model: string | null;
    };

type OllamaMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

export async function runOllamaChat({
  system,
  user,
  temperature = 0.1,
  format,
  scope = "default",
}: {
  system: string;
  user: string;
  temperature?: number;
  format?: "json";
  scope?: LlmScope;
}): Promise<OllamaChatResult> {
  const provider =
    (scope === "assistant" ? readEnv("XASS_ASSISTANT_LLM_PROVIDER") : undefined) ??
    readEnv("XASS_LLM_PROVIDER") ??
    "ollama";

  if (provider === "ollama") {
    return runOllamaRequest({ system, user, temperature, format, scope });
  }

  if (provider === "ollama_cloud") {
    return runOllamaCloudRequest({ system, user, temperature, format, scope });
  }

  if (provider === "openai-compatible" || provider === "groq") {
    return runOpenAiCompatibleRequest({
      provider,
      system,
      user,
      temperature,
      format,
      scope,
    });
  }

  if (provider === "gemini") {
    return runGeminiRequest({ system, user, temperature, format, scope });
  }

  return {
    ok: false,
    provider: "disabled",
    model: null,
    warning: `LLM provider '${provider}' is not enabled for this demo.`,
  };
}

async function runOllamaRequest({
  system,
  user,
  temperature,
  format,
  scope,
}: {
  system: string;
  user: string;
  temperature: number;
  format?: "json";
  scope: LlmScope;
}): Promise<OllamaChatResult> {
  const model =
    (scope === "assistant" ? readEnv("XASS_ASSISTANT_LLM_MODEL") : undefined) ??
    readEnv("OLLAMA_MODEL") ??
    "qwen2.5:3b";
  const baseUrl =
    (scope === "assistant" ? readEnv("XASS_ASSISTANT_LLM_BASE_URL") : undefined) ??
    readEnv("OLLAMA_BASE_URL");

  if (!baseUrl) {
    return {
      ok: false,
      provider: "ollama",
      model,
      warning:
        scope === "assistant"
          ? "XASS_ASSISTANT_LLM_BASE_URL or OLLAMA_BASE_URL is not configured."
          : "OLLAMA_BASE_URL is not configured.",
    };
  }

  const messages: OllamaMessage[] = [
    { role: "system", content: system },
    { role: "user", content: user },
  ];

  try {
    const response = await fetch(`${normalizeBaseUrl(baseUrl)}/api/chat`, {
      method: "POST",
      signal: AbortSignal.timeout(llmTimeoutMs(scope)),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        stream: false,
        messages,
        ...(format ? { format } : {}),
        options: { temperature },
      }),
    });

    if (!response.ok) {
      return {
        ok: false,
        provider: "ollama",
        model,
        warning: `Ollama returned HTTP ${response.status}.`,
      };
    }

    const payload = (await response.json()) as {
      message?: { content?: string };
      response?: string;
    };
    const content = (payload.message?.content ?? payload.response ?? "").trim();

    if (!content) {
      return {
        ok: false,
        provider: "ollama",
        model,
        warning: "Ollama returned an empty response.",
      };
    }

    return { ok: true, provider: "ollama", model, content };
  } catch (error) {
    return {
      ok: false,
      provider: "ollama",
      model,
      warning:
        error instanceof Error
          ? error.message
          : "Ollama request failed.",
    };
  }
}

async function runOllamaCloudRequest({
  system,
  user,
  temperature,
  format,
  scope,
}: {
  system: string;
  user: string;
  temperature: number;
  format?: "json";
  scope: LlmScope;
}): Promise<OllamaChatResult> {
  const model =
    (scope === "assistant" ? readEnv("XASS_ASSISTANT_LLM_MODEL") : undefined) ??
    readEnv("OLLAMA_CLOUD_MODEL") ??
    "gpt-oss:20b";
  const globalBaseUrl = readEnv("OLLAMA_CLOUD_BASE_URL") ?? "https://ollama.com/api";
  const assistantBaseUrl =
    scope === "assistant" ? readEnv("XASS_ASSISTANT_LLM_BASE_URL") : undefined;
  const customEndpoint = hasCustomAssistantBaseUrl(assistantBaseUrl, globalBaseUrl);
  const baseUrl = assistantBaseUrl ?? globalBaseUrl;
  const apiKey = customEndpoint
    ? readEnv("XASS_ASSISTANT_LLM_API_KEY")
    : (scope === "assistant" ? readEnv("XASS_ASSISTANT_LLM_API_KEY") : undefined) ??
      readEnv("OLLAMA_API_KEY");

  if (!apiKey) {
    return {
      ok: false,
      provider: "ollama_cloud",
      model,
      warning: customEndpoint
        ? "XASS_ASSISTANT_LLM_API_KEY is not configured for custom base URL."
        : "OLLAMA_API_KEY is not configured.",
    };
  }

  try {
    const response = await fetch(`${normalizeBaseUrl(baseUrl)}/chat`, {
      method: "POST",
      signal: AbortSignal.timeout(llmTimeoutMs(scope)),
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        stream: false,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        ...(format ? { format } : {}),
        options: { temperature },
      }),
    });

    if (!response.ok) {
      return {
        ok: false,
        provider: "ollama_cloud",
        model,
        warning: `Ollama Cloud returned HTTP ${response.status}.`,
      };
    }

    const payload = (await response.json()) as {
      message?: { content?: string };
      response?: string;
    };
    const content = (payload.message?.content ?? payload.response ?? "").trim();

    if (!content) {
      return {
        ok: false,
        provider: "ollama_cloud",
        model,
        warning: "Ollama Cloud returned an empty response.",
      };
    }

    return { ok: true, provider: "ollama_cloud", model, content };
  } catch (error) {
    return {
      ok: false,
      provider: "ollama_cloud",
      model,
      warning:
        error instanceof Error
          ? error.message
          : "Ollama Cloud request failed.",
    };
  }
}

async function runOpenAiCompatibleRequest({
  provider,
  system,
  user,
  temperature,
  format,
  scope,
}: {
  provider: "openai-compatible" | "groq";
  system: string;
  user: string;
  temperature: number;
  format?: "json";
  scope: LlmScope;
}): Promise<OllamaChatResult> {
  const globalBaseUrl =
    provider === "groq"
      ? readEnv("GROQ_API_BASE_URL") ?? "https://api.groq.com/openai/v1"
      : readEnv("XASS_CLOUD_LLM_BASE_URL") ?? "https://ollama.com/v1";
  const assistantBaseUrl =
    scope === "assistant" ? readEnv("XASS_ASSISTANT_LLM_BASE_URL") : undefined;
  const customEndpoint = hasCustomAssistantBaseUrl(assistantBaseUrl, globalBaseUrl);
  const baseUrl = assistantBaseUrl ?? globalBaseUrl;

  const model =
    (scope === "assistant" ? readEnv("XASS_ASSISTANT_LLM_MODEL") : undefined) ??
    (provider === "groq"
      ? readEnv("GROQ_MODEL")
      : readEnv("XASS_CLOUD_LLM_MODEL") ?? "gpt-oss:20b");

  // Never send a global provider key to a different host configured only for the assistant.
  const apiKey = customEndpoint
    ? readEnv("XASS_ASSISTANT_LLM_API_KEY")
    : (scope === "assistant" ? readEnv("XASS_ASSISTANT_LLM_API_KEY") : undefined) ??
      (provider === "groq"
        ? readEnv("GROQ_API_KEY")
        : readEnv("XASS_CLOUD_LLM_API_KEY") ?? readEnv("OLLAMA_API_KEY"));

  if (!apiKey) {
    return {
      ok: false,
      provider,
      model: model ?? null,
      warning: customEndpoint
        ? "XASS_ASSISTANT_LLM_API_KEY is not configured for custom base URL."
        : provider === "groq"
          ? "GROQ_API_KEY is not configured."
          : "Cloud LLM API key is not configured.",
    };
  }
  if (!model) {
    return {
      ok: false,
      provider,
      model: null,
      warning:
        provider === "groq"
          ? "GROQ_MODEL is not configured."
          : "Cloud LLM model is not configured.",
    };
  }

  const allowGlobalFlags = scope === "default" || !customEndpoint;
  const disableResponseFormat = resolveBooleanFlag(
    "XASS_ASSISTANT_LLM_DISABLE_RESPONSE_FORMAT",
    "XASS_LLM_DISABLE_RESPONSE_FORMAT",
    scope,
    allowGlobalFlags,
  );
  const reasoningEffort = resolveStringFlag(
    "XASS_ASSISTANT_LLM_REASONING_EFFORT",
    "XASS_LLM_REASONING_EFFORT",
    scope,
    allowGlobalFlags,
  );
  const disableThinking = resolveBooleanFlag(
    "XASS_ASSISTANT_LLM_DISABLE_THINKING",
    "XASS_LLM_DISABLE_THINKING",
    scope,
    allowGlobalFlags,
  );
  const cachePrompt = resolveBooleanFlag(
    "XASS_ASSISTANT_LLM_CACHE_PROMPT",
    "XASS_LLM_CACHE_PROMPT",
    scope,
    allowGlobalFlags,
  );

  try {
    const response = await fetch(`${normalizeBaseUrl(baseUrl)}/chat/completions`, {
      method: "POST",
      signal: AbortSignal.timeout(llmTimeoutMs(scope)),
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature,
        stream: false,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        ...(format && !disableResponseFormat
          ? { response_format: { type: "json_object" } }
          : {}),
        ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
        // Self-hosted OpenAI-compatible endpoints only; opt in per deployment.
        ...(provider === "openai-compatible" && disableThinking
          ? { chat_template_kwargs: { enable_thinking: false } }
          : {}),
        ...(provider === "openai-compatible" && cachePrompt
          ? { cache_prompt: true }
          : {}),
      }),
    });

    if (!response.ok) {
      return {
        ok: false,
        provider,
        model,
        warning: `Cloud LLM returned HTTP ${response.status}.`,
      };
    }

    const payload = (await response.json()) as {
      choices?: { message?: { content?: string } }[];
    };
    const content = (payload.choices?.[0]?.message?.content ?? "").trim();

    if (!content) {
      return {
        ok: false,
        provider,
        model,
        warning: "Cloud LLM returned an empty response.",
      };
    }

    return { ok: true, provider, model, content };
  } catch (error) {
    return {
      ok: false,
      provider,
      model,
      warning:
        error instanceof Error ? error.message : "Cloud LLM request failed.",
    };
  }
}

async function runGeminiRequest({
  system,
  user,
  temperature,
  format,
  scope,
}: {
  system: string;
  user: string;
  temperature: number;
  format?: "json";
  scope: LlmScope;
}): Promise<OllamaChatResult> {
  const model =
    (scope === "assistant" ? readEnv("XASS_ASSISTANT_LLM_MODEL") : undefined) ??
    readEnv("GEMINI_MODEL");
  const globalBaseUrl =
    readEnv("GEMINI_API_BASE_URL") ?? "https://generativelanguage.googleapis.com/v1beta";
  const assistantBaseUrl =
    scope === "assistant" ? readEnv("XASS_ASSISTANT_LLM_BASE_URL") : undefined;
  const customEndpoint = hasCustomAssistantBaseUrl(assistantBaseUrl, globalBaseUrl);
  const baseUrl = assistantBaseUrl ?? globalBaseUrl;
  const apiKey = customEndpoint
    ? readEnv("XASS_ASSISTANT_LLM_API_KEY")
    : (scope === "assistant" ? readEnv("XASS_ASSISTANT_LLM_API_KEY") : undefined) ??
      readEnv("GEMINI_API_KEY");

  if (!apiKey) {
    return {
      ok: false,
      provider: "gemini",
      model: model ?? null,
      warning: customEndpoint
        ? "XASS_ASSISTANT_LLM_API_KEY is not configured for custom base URL."
        : "GEMINI_API_KEY is not configured.",
    };
  }
  if (!model) {
    return {
      ok: false,
      provider: "gemini",
      model: null,
      warning:
        scope === "assistant"
          ? "XASS_ASSISTANT_LLM_MODEL or GEMINI_MODEL is not configured."
          : "GEMINI_MODEL is not configured.",
    };
  }

  try {
    const response = await fetch(
      `${normalizeBaseUrl(baseUrl)}/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: "POST",
        signal: AbortSignal.timeout(llmTimeoutMs(scope)),
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: "user", parts: [{ text: user }] }],
          generationConfig: {
            temperature,
            ...(format ? { responseMimeType: "application/json" } : {}),
          },
        }),
      },
    );

    if (!response.ok) {
      return {
        ok: false,
        provider: "gemini",
        model,
        warning: `Gemini returned HTTP ${response.status}.`,
      };
    }

    const payload = (await response.json()) as {
      candidates?: { content?: { parts?: { text?: string }[] } }[];
    };
    const content = (payload.candidates?.[0]?.content?.parts ?? [])
      .map((part) => part.text ?? "")
      .join("")
      .trim();
    if (!content) {
      return {
        ok: false,
        provider: "gemini",
        model,
        warning: "Gemini returned an empty response.",
      };
    }
    return { ok: true, provider: "gemini", model, content };
  } catch (error) {
    return {
      ok: false,
      provider: "gemini",
      model,
      warning: error instanceof Error ? error.message : "Gemini request failed.",
    };
  }
}

export function parseJsonObject(raw: string) {
  const cleaned = raw
    // Self-hosted reasoning models may prepend one or more <think> blocks.
    .replace(/^(?:\s*<think>[\s\S]*?<\/think>\s*)+/i, "")
    .replace(/```json/g, "")
    .replace(/```/g, "")
    .trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");

  if (start === -1 || end === -1 || end <= start) {
    return null;
  }

  try {
    return JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function readEnv(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

function hasCustomAssistantBaseUrl(
  assistantBaseUrl: string | undefined,
  globalBaseUrl: string,
): boolean {
  return Boolean(
    assistantBaseUrl &&
      normalizeBaseUrl(assistantBaseUrl) !== normalizeBaseUrl(globalBaseUrl),
  );
}

function resolveBooleanFlag(
  assistantKey: string,
  globalKey: string,
  scope: LlmScope,
  allowGlobalFallback: boolean,
): boolean {
  if (scope === "assistant") {
    const assistantValue = readEnv(assistantKey);
    if (assistantValue !== undefined) {
      return /^(?:1|true)$/i.test(assistantValue);
    }
    if (!allowGlobalFallback) return false;
  }
  const globalValue = readEnv(globalKey);
  return globalValue !== undefined && /^(?:1|true)$/i.test(globalValue);
}

function resolveStringFlag(
  assistantKey: string,
  globalKey: string,
  scope: LlmScope,
  allowGlobalFallback: boolean,
): string | undefined {
  if (scope === "assistant") {
    const assistantValue = readEnv(assistantKey);
    if (assistantValue !== undefined) return assistantValue;
    if (!allowGlobalFallback) return undefined;
  }
  return readEnv(globalKey);
}

function llmTimeoutMs(scope: LlmScope = "default") {
  const raw =
    (scope === "assistant" ? readEnv("XASS_ASSISTANT_LLM_TIMEOUT_MS") : undefined) ??
    readEnv("XASS_LLM_TIMEOUT_MS") ??
    "120000";
  const configured = Number(raw);

  if (!Number.isFinite(configured)) return 120000;
  return Math.max(5000, Math.min(300000, configured));
}
