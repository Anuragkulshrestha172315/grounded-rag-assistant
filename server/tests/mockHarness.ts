import Module from "node:module";
import path from "node:path";
import { Readable } from "node:stream";

export type MockRecord = {
  id: string;
  document: string;
  metadata: Record<string, any>;
  embedding: number[];
};

export type ModelBehavior = {
  mode: "normal" | "rate_limit_429" | "empty" | "leak_secret" | "throw_error";
  text?: string;
  chunkDelayMs?: number;
  errorMessage?: string;
};

export const harnessState = {
  chromaRecords: [] as MockRecord[],
  savedMessages: [] as Array<{ sessionId: string; role: string; content: string }>,
  sessionSummaries: new Map<string, string>(),
  embedCalls: 0,
  embeddedChunkCount: 0,
  chromaAddCalls: 0,
  chromaDeleteCalls: 0,
  modelInvocations: [] as Array<{ provider: string; modelId: string; systemPrompt: string; userPrompt: string }>,
  primaryBehavior: { mode: "normal", text: "Model: Primary (gemini-2.5-flash)\nMode: Knowledge base\nFrom test.md: Mocked grounded answer.", chunkDelayMs: 15 } as ModelBehavior,
  fallbackBehavior: { mode: "normal", text: "Model: Fallback (openai/gpt-oss-120b:free)\nMode: Knowledge base\nFrom test.md: Fallback grounded answer.", chunkDelayMs: 15 } as ModelBehavior,
  // Custom semantic scorer override for deterministic RAG evaluation
  semanticScorer: null as null | ((query: string, doc: string) => number),
};

export function resetHarnessState() {
  harnessState.chromaRecords = [];
  harnessState.savedMessages = [];
  harnessState.sessionSummaries.clear();
  harnessState.embedCalls = 0;
  harnessState.embeddedChunkCount = 0;
  harnessState.chromaAddCalls = 0;
  harnessState.chromaDeleteCalls = 0;
  harnessState.modelInvocations = [];
  harnessState.primaryBehavior = {
    mode: "normal",
    text: "Model: Primary (gemini-2.5-flash)\nMode: Knowledge base\nFrom test.md: Mocked grounded answer.",
    chunkDelayMs: 15,
  };
  harnessState.fallbackBehavior = {
    mode: "normal",
    text: "Model: Fallback (openai/gpt-oss-120b:free)\nMode: Knowledge base\nFrom test.md: Fallback grounded answer.",
    chunkDelayMs: 15,
  };
  harnessState.semanticScorer = null;
}

function deterministicEmbed(text: string): number[] {
  const vec = new Array<number>(64).fill(0);
  const normalized = text.toLowerCase();
  for (let i = 0; i < normalized.length; i++) {
    const code = normalized.charCodeAt(i);
    vec[code % 64] += 1;
    if (i + 2 < normalized.length) {
      const trigram =
        (normalized.charCodeAt(i) * 31 +
          normalized.charCodeAt(i + 1) * 17 +
          normalized.charCodeAt(i + 2)) %
        64;
      vec[trigram] += 1;
    }
  }
  const norm = Math.sqrt(vec.reduce((s, v) => s + v * v, 0)) || 1;
  return vec.map((v) => v / norm);
}

function cosineDistance(a: number[], b: number[]): number {
  let dot = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    dot += a[i] * b[i];
  }
  return Math.max(0, 1 - dot);
}

function matchesWhere(metadata: Record<string, any>, where?: Record<string, any>): boolean {
  if (!where) return true;
  return Object.entries(where).every(([k, v]) => metadata?.[k] === v);
}

let installed = false;

export function installMocks() {
  if (installed) return;
  installed = true;

  const serverSrcRoot = path.resolve(__dirname, "..", "src");
  const originalLoad = (Module as any)._load;

  (Module as any)._load = function patchedLoad(request: string, parent: any, isMain: boolean) {
    let resolvedTarget = request;
    if (request.startsWith(".") && parent?.filename) {
      resolvedTarget = path.resolve(path.dirname(parent.filename), request).replace(/\.ts$/, "");
    }
    const normTarget = resolvedTarget.toLowerCase();

    const chromaPath = path.join(serverSrcRoot, "lib", "chromaClient").toLowerCase();
    const embeddingsPath = path.join(serverSrcRoot, "lib", "embeddings").toLowerCase();
    const chatMessagesPath = path.join(serverSrcRoot, "lib", "chatMessages").toLowerCase();
    const chatSessionsPath = path.join(serverSrcRoot, "lib", "chatSessions").toLowerCase();

    if (normTarget === chromaPath) {
      return {
        DEFAULT_COLLECTION_NAME: "grounded_rag",
        getOrCreateCollection: async () => ({
          get: async (opts?: { where?: Record<string, any> }) => {
            const matched = harnessState.chromaRecords.filter((r) => matchesWhere(r.metadata, opts?.where));
            return {
              ids: matched.map((r) => r.id),
              documents: matched.map((r) => r.document),
              metadatas: matched.map((r) => r.metadata),
            };
          },
          add: async (opts: {
            ids: string[];
            documents: string[];
            metadatas: Record<string, any>[];
            embeddings: number[][];
          }) => {
            harnessState.chromaAddCalls += 1;
            for (let i = 0; i < opts.ids.length; i++) {
              harnessState.chromaRecords.push({
                id: opts.ids[i],
                document: opts.documents[i],
                metadata: opts.metadatas[i] ?? {},
                embedding: opts.embeddings[i] ?? deterministicEmbed(opts.documents[i]),
              });
            }
          },
          delete: async (opts: { where?: Record<string, any>; ids?: string[] }) => {
            harnessState.chromaDeleteCalls += 1;
            if (opts.ids) {
              const idSet = new Set(opts.ids);
              harnessState.chromaRecords = harnessState.chromaRecords.filter((r) => !idSet.has(r.id));
            } else if (opts.where) {
              harnessState.chromaRecords = harnessState.chromaRecords.filter(
                (r) => !matchesWhere(r.metadata, opts.where)
              );
            }
          },
          query: async (opts: { queryTexts: string[]; nResults?: number }) => {
            const query = opts.queryTexts?.[0] ?? "";
            const n = opts.nResults ?? 5;
            const qEmb = deterministicEmbed(query);
            const scored = harnessState.chromaRecords.map((r) => {
              const distance = harnessState.semanticScorer
                ? Math.max(0, 1 - harnessState.semanticScorer(query, r.document))
                : cosineDistance(qEmb, r.embedding);
              return { record: r, distance };
            });
            scored.sort((a, b) => a.distance - b.distance);
            const top = scored.slice(0, n);
            return {
              ids: [top.map((t) => t.record.id)],
              documents: [top.map((t) => t.record.document)],
              metadatas: [top.map((t) => t.record.metadata)],
              distances: [top.map((t) => t.distance)],
            };
          },
        }),
      };
    }

    if (normTarget === embeddingsPath) {
      return {
        embedTexts: async (texts: string[]) => {
          harnessState.embedCalls += 1;
          harnessState.embeddedChunkCount += texts.length;
          return texts.map((t) => deterministicEmbed(t));
        },
      };
    }

    if (normTarget === chatMessagesPath) {
      return {
        saveMessage: async (msg: { sessionId: string; role: string; content: string }) => {
          harnessState.savedMessages.push(msg);
          return { insertedId: "mock-msg-id" };
        },
        countMessagesBySession: async (sessionId: string) =>
          harnessState.savedMessages.filter((m) => m.sessionId === sessionId).length,
        getRecentMessagesBySession: async (sessionId: string, limit: number) =>
          harnessState.savedMessages.filter((m) => m.sessionId === sessionId).slice(-limit),
        getMessagesBySession: async (sessionId: string) =>
          harnessState.savedMessages.filter((m) => m.sessionId === sessionId),
        deleteChatSession: async () => {},
      };
    }

    if (normTarget === chatSessionsPath) {
      return {
        getChatSessionSummary: async (sessionId: string) =>
          harnessState.sessionSummaries.get(sessionId) ?? "",
        updateChatSessionSummary: async (sessionId: string, summary: string) => {
          harnessState.sessionSummaries.set(sessionId, summary);
        },
        getChatSessions: async () => [],
        createChatSession: async () => ({ _id: "507f1f77bcf86cd799439011" }),
      };
    }

    if (request === "@ai-sdk/google") {
      return {
        google: (modelId: string) => ({ provider: "google", modelId }),
      };
    }

    if (request === "@ai-sdk/openai") {
      return {
        openai: (modelId: string) => ({ provider: "openai", modelId }),
      };
    }

    if (request === "ai") {
      return {
        convertToModelMessages: (msgs: any[]) => msgs,
        streamText: (opts: {
          model: { provider: string; modelId: string };
          messages: any[];
          onFinish?: (event: { text: string }) => Promise<void> | void;
        }) => {
          const behavior =
            opts.model.provider === "google"
              ? harnessState.primaryBehavior
              : harnessState.fallbackBehavior;

          const systemMsg = opts.messages?.find((m) => m.role === "system");
          const userMsg = opts.messages?.find((m) => m.role === "user");
          const systemPrompt = systemMsg?.parts?.[0]?.text ?? "";
          const userPrompt = userMsg?.parts?.[0]?.text ?? "";

          harnessState.modelInvocations.push({
            provider: opts.model.provider,
            modelId: opts.model.modelId,
            systemPrompt,
            userPrompt,
          });

          const buildFullText = async () => {
            if (behavior.mode === "rate_limit_429") {
              const err: any = new Error("429 RESOURCE_EXHAUSTED: Rate limit exceeded");
              err.statusCode = 429;
              throw err;
            }
            if (behavior.mode === "throw_error") {
              throw new Error(behavior.errorMessage || "Simulated model error");
            }
            if (behavior.mode === "empty") {
              return "";
            }
            return behavior.text ?? "OK";
          };

          const delay = behavior.chunkDelayMs ?? 15;
          let chunksPromise: Promise<string[]> | null = null;
          const getChunks = () => {
            if (!chunksPromise) {
              chunksPromise = (async () => {
                const full = await buildFullText();
                if (full.length === 0) return [];
                const mid = Math.max(1, Math.floor(full.length / 3));
                return [full.slice(0, mid), full.slice(mid, mid * 2), full.slice(mid * 2)].filter(
                  Boolean
                );
              })();
            }
            return chunksPromise;
          };

          // Simulate an actual single underlying token stream shared by .text, .textStream, and Response
          let streamStartedAt = 0;
          const emittedChunks: string[] = [];
          let streamDone = false;
          let streamError: unknown = null;
          let streamRunner: Promise<void> | null = null;
          const listeners = new Set<() => void>();

          const ensureRunner = () => {
            if (!streamRunner) {
              streamStartedAt = Date.now();
              streamRunner = (async () => {
                try {
                  const chunks = await getChunks();
                  for (const chunk of chunks) {
                    if (delay > 0) await new Promise((r) => setTimeout(r, delay));
                    emittedChunks.push(chunk);
                    listeners.forEach((fn) => fn());
                  }
                  streamDone = true;
                  listeners.forEach((fn) => fn());
                  if (opts.onFinish) {
                    await opts.onFinish({ text: emittedChunks.join("") });
                  }
                } catch (err) {
                  streamError = err;
                  streamDone = true;
                  listeners.forEach((fn) => fn());
                }
              })();
            }
            return streamRunner;
          };

          async function* iterateChunks(): AsyncGenerator<string> {
            ensureRunner();
            let cursor = 0;
            while (true) {
              while (cursor < emittedChunks.length) {
                yield emittedChunks[cursor++];
              }
              if (streamError) throw streamError;
              if (streamDone) break;
              await new Promise<void>((resolve) => {
                const cb = () => {
                  listeners.delete(cb);
                  resolve();
                };
                listeners.add(cb);
              });
            }
          }

          const makeWebStream = () => {
            const gen = iterateChunks();
            return new ReadableStream({
              async pull(controller) {
                try {
                  const next = await gen.next();
                  if (next.done) {
                    controller.close();
                  } else {
                    controller.enqueue(new TextEncoder().encode(next.value));
                  }
                } catch (err) {
                  controller.error(err);
                }
              },
            });
          };

          return {
            get text() {
              return (async () => {
                await ensureRunner();
                if (streamError) throw streamError;
                return emittedChunks.join("");
              })();
            },
            textStream: iterateChunks(),
            toTextStreamResponse: () =>
              new Response(makeWebStream(), {
                status: 200,
                headers: { "content-type": "text/plain; charset=utf-8" },
              }),
            toUIMessageStreamResponse: () =>
              new Response(makeWebStream(), {
                status: 200,
                headers: { "content-type": "text/event-stream; charset=utf-8" },
              }),
          };
        },
      };
    }

    return originalLoad.apply(this, arguments);
  };
}
