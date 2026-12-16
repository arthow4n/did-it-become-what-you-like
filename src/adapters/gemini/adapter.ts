import { StableIdSchema } from "../../domain/schema/primitives.ts";
import { encodeImageBase64 } from "../receipt-ai/image-encoding.ts";
import {
  type AdapterError,
  adapterError,
  isAdapterError,
  type OperationOptions,
  type SecretStoragePort,
  SecretValue,
  throwIfAborted,
} from "../ports/index.ts";
import type {
  PreparedImage,
  ReceiptAiCapability,
  ReceiptAiModel,
  ReceiptAiModelQuery,
  ReceiptAiPort,
  ReceiptExtractionDraft,
  ReceiptExtractionRequest,
} from "../ports/receipt-ai.ts";
import { GEMINI_RECEIPT_JSON_SCHEMA, type GeminiJsonSchema } from "./schema.ts";
import {
  buildReceiptPrompt,
  mapReceiptOutputToDraft,
  parseReceiptOutput,
  RECEIPT_INSTRUCTION_VERSION,
  RECEIPT_SCHEMA_VERSION_NUMBER,
  ReceiptOutputError,
} from "../receipt-ai/schema.ts";
import { withEphemeralImages } from "./image.ts";

export { REQUIRED_RECEIPT_AI_CAPABILITIES } from "../receipt-ai/capabilities.ts";

export type GeminiRawModel = {
  readonly name?: unknown;
  readonly baseModelId?: unknown;
  readonly displayName?: unknown;
  readonly lifecycle?: unknown;
  readonly supportedActions?: unknown;
  readonly inputModalities?: unknown;
  readonly outputModalities?: unknown;
  readonly supportedResponseFormats?: unknown;
  readonly capabilities?: unknown;
};

export type GeminiListRequest = {
  readonly pageSize?: number;
  readonly pageToken?: string;
  readonly signal?: AbortSignal;
};

export type GeminiListPage = {
  readonly models: readonly GeminiRawModel[];
  readonly nextPageToken?: string;
};

export type GeminiListResult =
  | GeminiListPage
  | AsyncIterable<GeminiRawModel>;

export type GeminiContent =
  | { readonly text: string }
  | {
    readonly inlineData: { readonly data: string; readonly mimeType: string };
  };

export type GeminiThinkingLevel =
  | "auto"
  | "minimal"
  | "low"
  | "medium"
  | "high";

export type GeminiGenerateRequest = {
  readonly model: string;
  readonly contents: readonly GeminiContent[];
  readonly config: {
    readonly responseMimeType: "application/json";
    readonly responseJsonSchema: GeminiJsonSchema;
    readonly systemInstruction: string;
    readonly thinkingLevel?: "MINIMAL" | "LOW" | "MEDIUM" | "HIGH";
  };
};

export type GeminiGenerateResponse = {
  readonly text?: unknown;
};

export interface GeminiBrowserClient {
  readonly models: {
    list(
      request?: GeminiListRequest,
    ): GeminiListResult | Promise<GeminiListResult>;
    generateContent(
      request: GeminiGenerateRequest,
      options?: OperationOptions,
    ): GeminiGenerateResponse | Promise<GeminiGenerateResponse>;
  };
}

export type GeminiClientFactory = (apiKey: string) => GeminiBrowserClient;

export type GeminiAdapterOptions = {
  readonly secretStorage: SecretStoragePort;
  readonly createClient: GeminiClientFactory;
  readonly getThinkingLevel?: () => GeminiThinkingLevel | undefined;
  readonly isOnline?: () => boolean;
};

const SAFE_MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/;
const SAFE_LOCALE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringArray(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    return undefined;
  }
  return value;
}

function capabilityEvidence(
  raw: GeminiRawModel,
  capability: ReceiptAiCapability,
): boolean | undefined {
  if (isRecord(raw.capabilities)) {
    const value = raw.capabilities[capability];
    if (typeof value === "boolean") return value;
  }

  if (capability === "content-generation") {
    const methods = stringArray(raw.supportedActions);
    return methods === undefined
      ? undefined
      : methods.includes("generateContent");
  }
  if (capability === "image-input") {
    const modalities = stringArray(raw.inputModalities);
    return modalities === undefined
      ? undefined
      : modalities.some((value) => value.toLowerCase() === "image");
  }
  const formats = stringArray(raw.supportedResponseFormats);
  if (formats !== undefined) {
    return formats.some((value) =>
      value === "application/json" || value.toLowerCase() === "json-schema"
    );
  }
  const outputModalities = stringArray(raw.outputModalities);
  return outputModalities === undefined
    ? undefined
    : outputModalities.some((value) => value.toLowerCase() === "json");
}

function modelIdOf(raw: GeminiRawModel): string | undefined {
  const candidate = typeof raw.baseModelId === "string"
    ? raw.baseModelId
    : typeof raw.name === "string"
    ? raw.name.replace(/^models\//, "")
    : undefined;
  return candidate !== undefined && SAFE_MODEL_ID.test(candidate)
    ? candidate
    : undefined;
}

function modelLifecycle(raw: GeminiRawModel): ReceiptAiModel["lifecycle"] {
  return raw.lifecycle === "deprecated" || raw.lifecycle === "unavailable"
    ? raw.lifecycle
    : "active";
}

function toModel(raw: GeminiRawModel): ReceiptAiModel | undefined {
  const id = modelIdOf(raw);
  if (id === undefined) return undefined;
  return {
    id,
    displayName:
      typeof raw.displayName === "string" && raw.displayName.trim().length > 0
        ? raw.displayName.trim()
        : id,
    lifecycle: modelLifecycle(raw),
    capabilities: Object.freeze({
      "image-input": capabilityEvidence(raw, "image-input"),
      "content-generation": capabilityEvidence(raw, "content-generation"),
      "structured-output": capabilityEvidence(raw, "structured-output"),
    }),
  };
}

function explicitlyLacksGenerateContent(raw: GeminiRawModel): boolean {
  const methods = stringArray(raw.supportedActions);
  return methods !== undefined && !methods.includes("generateContent");
}

function numericStatus(error: unknown): number | undefined {
  if (!isRecord(error)) return undefined;
  const status = error.status ??
    (isRecord(error.response) ? error.response.status : undefined);
  return typeof status === "number" ? status : undefined;
}

function foreignCode(error: unknown): string {
  if (!isRecord(error)) return "";
  const code = error.code ?? error.statusText ?? error.name;
  return typeof code === "string" ? code.toUpperCase() : "";
}

/** Map provider failures to the existing redacted adapter taxonomy. */
export function mapGeminiError(
  error: unknown,
  operation: string,
): AdapterError {
  if (isAdapterError(error)) {
    return adapterError(error.code, error.operation, error.details);
  }
  if (isRecord(error) && error.name === "AbortError") {
    return adapterError("aborted", operation);
  }

  const code = foreignCode(error);
  const status = numericStatus(error);
  if (code.includes("API_KEY") || code.includes("UNAUTHENTICATED")) {
    return adapterError("unauthorized", operation);
  }
  if (code.includes("RESOURCE_EXHAUSTED") || code.includes("QUOTA")) {
    return adapterError("quota", operation);
  }
  if (code.includes("PERMISSION_DENIED")) {
    return adapterError("unauthorized", operation);
  }
  if (code.includes("INVALID_ARGUMENT")) {
    return adapterError("invalid-request", operation);
  }
  if (code.includes("UNAVAILABLE")) {
    return adapterError("unavailable", operation);
  }
  switch (status) {
    case 400:
      return adapterError("invalid-request", operation);
    case 401:
      return adapterError("unauthorized", operation);
    case 403:
      return adapterError("unauthorized", operation);
    case 404:
      return adapterError("not-found", operation);
    case 408:
    case 429:
      return adapterError("quota", operation);
    case 500:
    case 502:
    case 503:
    case 504:
      return adapterError("unavailable", operation);
    default:
      return adapterError("unknown", operation);
  }
}

function extractionImages(
  request: ReceiptExtractionRequest,
): readonly PreparedImage[] {
  return request.images && request.images.length > 0
    ? request.images
    : [request.image];
}

function validateRequest(request: ReceiptExtractionRequest): void {
  if (request.schemaVersion !== RECEIPT_SCHEMA_VERSION_NUMBER) {
    throw adapterError("invalid-request", "gemini.extract");
  }
  if (request.instructionVersion !== RECEIPT_INSTRUCTION_VERSION) {
    throw adapterError("invalid-request", "gemini.extract");
  }
  if (!SAFE_MODEL_ID.test(request.modelId)) {
    throw adapterError("invalid-request", "gemini.extract");
  }
  if (!SAFE_LOCALE.test(request.locale)) {
    throw adapterError("invalid-request", "gemini.extract");
  }
  const images = extractionImages(request);
  let totalBytes = 0;
  for (const image of images) {
    if (!image.metadataSanitized) {
      throw adapterError("invalid-request", "gemini.extract");
    }
    if (image.bytes.byteLength === 0) {
      throw adapterError("invalid-request", "gemini.extract");
    }
    totalBytes += image.bytes.byteLength;
  }
  if (totalBytes > 20_000_000) {
    throw adapterError("quota", "gemini.extract");
  }
  const ids = new Set<string>();
  for (const category of request.categories) {
    if (
      !StableIdSchema.safeParse(category.id).success ||
      category.name.trim().length === 0
    ) {
      throw adapterError("invalid-request", "gemini.extract");
    }
    if (ids.has(category.id)) {
      throw adapterError("invalid-request", "gemini.extract");
    }
    ids.add(category.id);
  }
}

function responseText(response: GeminiGenerateResponse): string {
  if (!isRecord(response) || typeof response.text !== "string") {
    throw new Error("Gemini response text is missing");
  }
  return response.text;
}

async function resolveListResult(
  result: GeminiListResult,
): Promise<GeminiListPage> {
  if (!("models" in result)) {
    const models: GeminiRawModel[] = [];
    for await (const model of result as AsyncIterable<GeminiRawModel>) {
      models.push(model);
    }
    return { models };
  }
  return result;
}

export class GeminiAdapter implements ReceiptAiPort {
  readonly #secretStorage: SecretStoragePort;
  readonly #createClient: GeminiClientFactory;
  readonly #getThinkingLevel:
    | (() => GeminiThinkingLevel | undefined)
    | undefined;
  readonly #isOnline: () => boolean;

  constructor(options: GeminiAdapterOptions) {
    this.#secretStorage = options.secretStorage;
    this.#createClient = options.createClient;
    this.#getThinkingLevel = options.getThinkingLevel;
    this.#isOnline = options.isOnline ??
      (() => typeof navigator === "undefined" || navigator.onLine !== false);
  }

  async getApiKey(
    options?: OperationOptions,
  ): Promise<SecretValue | undefined> {
    return await this.#secretStorage.get("gemini-api-key", options);
  }

  async setApiKey(value: string, options?: OperationOptions): Promise<void> {
    if (value.trim().length === 0) {
      throw adapterError("invalid-request", "gemini.key.set");
    }
    await this.#secretStorage.set(
      "gemini-api-key",
      SecretValue.from(value),
      options,
    );
  }

  async removeApiKey(options?: OperationOptions): Promise<void> {
    await this.#secretStorage.remove("gemini-api-key", options);
  }

  async listModels(
    query: ReceiptAiModelQuery,
    options?: OperationOptions,
  ): Promise<readonly ReceiptAiModel[]> {
    const client = await this.#client(options, "gemini.listModels");
    const rawModels = await this.#listRawModels(client, options);
    const models: ReceiptAiModel[] = [];
    for (const raw of rawModels) {
      if (explicitlyLacksGenerateContent(raw)) continue;
      const model = toModel(raw);
      if (model === undefined) continue;
      models.push(model);
    }
    // Capability query filtering remains the consumer's responsibility because
    // incomplete Gemini metadata must retain an unproven candidate.
    void query;
    return models;
  }

  async extractReceipt(
    request: ReceiptExtractionRequest,
    options?: OperationOptions,
  ): Promise<ReceiptExtractionDraft> {
    validateRequest(request);
    if (!this.#isOnline()) throw adapterError("offline", "gemini.extract");
    throwIfAborted(options?.signal);
    const prompt = buildReceiptPrompt(request);
    const images = extractionImages(request);
    // A saved level can outlive a model switch. Gemini versions before 3
    // reject thinkingLevel, so leave those models on their default behavior.
    const configuredThinking =
      /^(?:models\/)?gemini-[12](?:[.-]|$)/.test(request.modelId)
        ? undefined
        : this.#getThinkingLevel?.();
    const thinkingLevel = configuredThinking === "minimal"
      ? "MINIMAL" as const
      : configuredThinking === "low"
      ? "LOW" as const
      : configuredThinking === "medium"
      ? "MEDIUM" as const
      : configuredThinking === "high"
      ? "HIGH" as const
      : undefined;

    try {
      return await withEphemeralImages(
        images.map((image) => image.bytes),
        async () => {
          const client = await this.#client(options, "gemini.extract");
          throwIfAborted(options?.signal);
          const imageParts = [];
          for (const image of images) {
            imageParts.push({
              inlineData: {
                data: await encodeImageBase64(image.bytes, options?.signal),
                mimeType: image.mimeType,
              },
            });
          }
          throwIfAborted(options?.signal);
          const response = await client.models.generateContent({
            model: request.modelId,
            contents: [
              { text: prompt },
              ...imageParts,
            ],
            config: {
              responseMimeType: "application/json",
              responseJsonSchema: GEMINI_RECEIPT_JSON_SCHEMA,
              systemInstruction: prompt,
              ...(thinkingLevel === undefined ? {} : { thinkingLevel }),
            },
          }, options);
          let output;
          let text: string;
          try {
            text = responseText(response);
          } catch {
            throw adapterError("invalid-output", "gemini.extract.response");
          }
          try {
            output = parseReceiptOutput(text);
          } catch (error) {
            const phase = error instanceof ReceiptOutputError
              ? error.phase
              : "schema";
            const details = error instanceof ReceiptOutputError && error.details
              ? { reason: error.details }
              : {};
            throw adapterError(
              "invalid-output",
              `gemini.extract.output.${phase}`,
              details,
            );
          }
          try {
            return mapReceiptOutputToDraft(output, request);
          } catch {
            throw adapterError("invalid-output", "gemini.extract.mapping");
          }
        },
      );
    } catch (error) {
      throw mapGeminiError(error, "gemini.extract");
    }
  }

  async #client(
    options: OperationOptions | undefined,
    operation: string,
  ): Promise<GeminiBrowserClient> {
    if (!this.#isOnline()) throw adapterError("offline", operation);
    throwIfAborted(options?.signal);
    try {
      const stored = await this.#secretStorage.get("gemini-api-key", options);
      if (stored === undefined) throw adapterError("unauthorized", operation);
      return this.#createClient(stored.reveal());
    } catch (error) {
      throw mapGeminiError(error, operation);
    }
  }

  async #listRawModels(
    client: GeminiBrowserClient,
    options?: OperationOptions,
  ): Promise<readonly GeminiRawModel[]> {
    throwIfAborted(options?.signal);
    const models: GeminiRawModel[] = [];
    let pageToken: string | undefined;
    do {
      const page = await resolveListResult(
        await client.models.list({
          pageSize: 1_000,
          ...(pageToken === undefined ? {} : { pageToken }),
          ...(options?.signal === undefined ? {} : { signal: options.signal }),
        }),
      );
      models.push(...page.models);
      // Async iterable clients already yield every page and therefore do not
      // expose a token. Page-based clients are followed until exhausted.
      pageToken = page.nextPageToken;
    } while (pageToken !== undefined);
    return models;
  }
}

export function createGeminiAdapter(
  options: GeminiAdapterOptions,
): GeminiAdapter {
  return new GeminiAdapter(options);
}
