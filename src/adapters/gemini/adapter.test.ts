import { test } from "vitest";
import {
  createGeminiAdapter,
  type GeminiBrowserClient,
  type GeminiGenerateRequest,
  type GeminiGenerateResponse,
  type GeminiRawModel,
  REQUIRED_RECEIPT_AI_CAPABILITIES,
} from "./adapter.ts";
import {
  createEphemeralObjectUrl,
  createImagePreparationPort,
  DEFAULT_BROWSER_DOCUMENT_MIME_TYPES,
  IMAGE_LIMITS,
  type ImagePreparationOperations,
  prepareImage,
  stripImageMetadata,
  stripJpegMetadata,
  stripPdfMetadata,
  withEphemeralImage,
} from "./image.ts";
import {
  buildReceiptPrompt,
  parseReceiptOutput,
  RECEIPT_INSTRUCTION_VERSION,
  RECEIPT_JSON_SCHEMA,
  RECEIPT_SCHEMA_VERSION,
  RECEIPT_SCHEMA_VERSION_NUMBER,
  ReceiptOutputError,
} from "./schema.ts";
import {
  createLocalStorageSecretStorage,
  GEMINI_API_KEY_STORAGE_KEY,
  OPENROUTER_API_KEY_STORAGE_KEY,
} from "./secrets.ts";
import {
  isAdapterError,
  type ReceiptExtractionRequest,
  SecretValue,
} from "../ports/index.ts";
import { moneyAdd } from "../../domain/money/index.ts";
import {
  assertRejects,
  createMemoryStorage as memoryStorage,
  type MemoryStorage,
} from "../../test-support/index.ts";

function assert(
  condition: unknown,
  message = "Expected condition",
): asserts condition {
  if (!condition) throw new Error(message);
}

function assertEquals<T>(actual: T, expected: T): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
  }
}

const JPEG_WITH_EXIF = Uint8Array.from([
  0xff,
  0xd8,
  0xff,
  0xe1,
  0x00,
  0x0a,
  0x45,
  0x78,
  0x69,
  0x66,
  0x00,
  0x00,
  0x73,
  0x79,
  0xff,
  0xda,
  0x00,
  0x02,
  0x33,
  0xff,
  0xd9,
]);

const PNG_WITH_TEXT_METADATA = Uint8Array.from([
  0x89,
  0x50,
  0x4e,
  0x47,
  0x0d,
  0x0a,
  0x1a,
  0x0a,
  0,
  0,
  0,
  0,
  0x49,
  0x48,
  0x44,
  0x52,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0x74,
  0x45,
  0x58,
  0x74,
  0,
  0,
  0,
  3,
  0x67,
  0x70,
  0x73,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0x49,
  0x45,
  0x4e,
  0x44,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
]);

const VALID_PNG_WITH_TEXT_METADATA = Uint8Array.from([
  ...PNG_WITH_TEXT_METADATA.slice(0, 8),
  0,
  0,
  0,
  0,
  0x49,
  0x48,
  0x44,
  0x52,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  3,
  0x74,
  0x45,
  0x58,
  0x74,
  0x67,
  0x70,
  0x73,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0x49,
  0x45,
  0x4e,
  0x44,
  0,
  0,
  0,
  0,
]);

const WEBP_WITH_EXIF = Uint8Array.from([
  0x52,
  0x49,
  0x46,
  0x46,
  0,
  0,
  0,
  0,
  0x57,
  0x45,
  0x42,
  0x50,
  0x56,
  0x50,
  0x38,
  0x20,
  4,
  0,
  0,
  0,
  1,
  2,
  3,
  4,
  0x45,
  0x58,
  0x49,
  0x46,
  3,
  0,
  0,
  0,
  0x67,
  0x70,
  0x73,
  0,
]);

const RECEIPT_OUTPUT = JSON.stringify({
  currency: "SEK",
  date: "2026-08-24",
  lines: [{
    amount: "10",
    categoryId: "category-groceries",
    description: "Synthetic item",
    direction: "outflow",
    kind: "purchase",
    rationale: "Synthetic product row; classified as a purchase outflow.",
    selected: true,
  }],
  merchant: "Synthetic shop",
  mismatch: null,
  printedTotal: "10",
  schemaVersion: RECEIPT_SCHEMA_VERSION,
  uncertainty: [],
});

const RECEIPT_DISCOUNT_OUTPUT = JSON.stringify({
  currency: "SEK",
  date: "2026-08-29",
  lines: [{
    amount: "341.54",
    categoryId: "category-groceries",
    description: "Receipt purchases",
    direction: "outflow",
    kind: "purchase",
    rationale: "Product rows sum to the printed pre-discount amount.",
    selected: true,
  }, {
    amount: "-15.76",
    categoryId: "category-groceries",
    description: "Discount",
    direction: "inflow",
    kind: "adjustment",
    rationale:
      "The RABATTER section shows a discount reducing the amount owed.",
    selected: true,
  }],
  merchant: "Coop",
  mismatch: null,
  printedTotal: "325.78",
  schemaVersion: RECEIPT_SCHEMA_VERSION,
  uncertainty: [],
});

const RECEIPT_QUANTITY_OUTPUT = JSON.stringify({
  currency: "SEK",
  date: "2026-08-29",
  lines: [{
    amount: "33.98",
    categoryId: "category-groceries",
    description: "Broccoli",
    direction: "outflow",
    kind: "purchase",
    rationale: "The receipt shows two broccoli units at 16.99 each.",
    selected: true,
    quantity: "2",
    unitPrice: "16.99",
  }],
  merchant: "Coop",
  mismatch: null,
  printedTotal: "33.98",
  schemaVersion: RECEIPT_SCHEMA_VERSION,
  uncertainty: [],
});

const MODEL_WITH_UNKNOWN_METADATA: GeminiRawModel = {
  baseModelId: "gemini-actions-available",
  displayName: "Actions metadata model",
  name: "models/gemini-actions-available",
  supportedActions: ["generateContent"],
};

const MODEL_TEXT_ONLY: GeminiRawModel = {
  baseModelId: "gemini-text-only",
  displayName: "Text only model",
  name: "models/gemini-text-only",
  supportedActions: ["countTokens"],
};

function createStorageAndAdapter(
  clientFactory: (requests: GeminiGenerateRequest[]) => GeminiBrowserClient,
  options: {
    readonly online?: boolean;
    readonly getThinkingLevel?: () =>
      | "auto"
      | "minimal"
      | "low"
      | "medium"
      | "high"
      | undefined;
  } = {},
): {
  adapter: ReturnType<typeof createGeminiAdapter>;
  requests: GeminiGenerateRequest[];
  storage: MemoryStorage;
} {
  const storage = memoryStorage();
  const requests: GeminiGenerateRequest[] = [];
  const secretStorage = createLocalStorageSecretStorage(storage.storage);
  const adapter = createGeminiAdapter({
    createClient: () => clientFactory(requests),
    isOnline: () => options.online ?? true,
    secretStorage,
    getThinkingLevel: options.getThinkingLevel,
  });
  return { adapter, requests, storage };
}

function clientWithModels(
  models: readonly GeminiRawModel[],
  response: GeminiGenerateResponse = { text: RECEIPT_OUTPUT },
  onGenerate?: (request: GeminiGenerateRequest) => void,
): GeminiBrowserClient {
  return {
    models: {
      list: (request) => {
        const pageToken = request?.pageToken;
        return pageToken === undefined
          ? {
            models: models.slice(0, 1),
            nextPageToken: models.length > 1 ? "next" : undefined,
          }
          : { models: models.slice(1) };
      },
      generateContent: (request) => {
        onGenerate?.(request);
        return response;
      },
    },
  };
}

function extractionRequest(
  bytes = JPEG_WITH_EXIF.slice(),
): ReceiptExtractionRequest {
  return {
    categories: [{ id: "category-groceries", name: "Groceries" }],
    currency: "SEK",
    image: {
      bytes,
      height: 1,
      metadataSanitized: true,
      mimeType: "image/jpeg",
      preparationApplied: false,
      width: 1,
    },
    instructionVersion: RECEIPT_INSTRUCTION_VERSION,
    locale: "sv-SE",
    modelId: "gemini-actions-available",
    schemaVersion: RECEIPT_SCHEMA_VERSION_NUMBER,
  };
}

async function errorCode(operation: Promise<unknown>): Promise<string> {
  const error = await assertRejects(() => operation);
  assert(isAdapterError(error));
  return error.code;
}

test("gemini adapter: key storage is namespaced, removable, and opaque", async () => {
  const memory = memoryStorage();
  const storage = createLocalStorageSecretStorage(memory.storage);
  const secret = "AIza.synthetic-do-not-log";
  await storage.set("gemini-api-key", SecretValue.from(secret));
  assertEquals(memory.values.get(GEMINI_API_KEY_STORAGE_KEY), secret);
  const loaded = await storage.get("gemini-api-key");
  assert(loaded !== undefined);
  assertEquals(String(loaded), "[REDACTED]");
  assert(
    !JSON.stringify({ loaded, memory: [...memory.values.keys()] }).includes(
      secret,
    ),
  );
  await storage.remove("gemini-api-key");
  assertEquals(memory.values.has(GEMINI_API_KEY_STORAGE_KEY), false);

  const openRouterSecret = "sk-or-v1.synthetic-do-not-log";
  await storage.set("openrouter-api-key", SecretValue.from(openRouterSecret));
  assertEquals(
    memory.values.get(OPENROUTER_API_KEY_STORAGE_KEY),
    openRouterSecret,
  );
  const loadedOpenRouter = await storage.get("openrouter-api-key");
  assert(loadedOpenRouter !== undefined);
  assertEquals(String(loadedOpenRouter), "[REDACTED]");
  assert(
    !JSON.stringify({ loadedOpenRouter, memory: [...memory.values.keys()] })
      .includes(openRouterSecret),
  );
  await storage.remove("openrouter-api-key");
  assertEquals(memory.values.has(OPENROUTER_API_KEY_STORAGE_KEY), false);
});

test("gemini adapter: Gemini model refresh filters only explicit unsupported actions", async () => {
  let generateCalls = 0;
  const modelWithoutActions: GeminiRawModel = {
    baseModelId: "gemini-metadata-unknown",
    displayName: "Metadata incomplete model",
    name: "models/gemini-metadata-unknown",
  };
  const { adapter } = createStorageAndAdapter(() =>
    clientWithModels(
      [MODEL_WITH_UNKNOWN_METADATA, MODEL_TEXT_ONLY, modelWithoutActions],
      { text: RECEIPT_OUTPUT },
      () => generateCalls++,
    )
  );
  await adapter.setApiKey("AIza.synthetic-model-list");
  const models = await adapter.listModels({
    requiredCapabilities: REQUIRED_RECEIPT_AI_CAPABILITIES,
  });
  assertEquals(
    models.map((model) => model.id),
    ["gemini-actions-available", "gemini-metadata-unknown"],
  );
  assertEquals(
    models[1]?.capabilities["content-generation"],
    undefined,
  );
  assertEquals(models[1]?.capabilities["image-input"], undefined);
  assertEquals(models[1]?.capabilities["structured-output"], undefined);
  assertEquals(generateCalls, 0);
});

test("gemini adapter: extraction sends only permitted context, maps validated output, and clears bytes", async () => {
  const { adapter, requests } = createStorageAndAdapter((captured) =>
    clientWithModels(
      [MODEL_WITH_UNKNOWN_METADATA],
      { text: RECEIPT_OUTPUT },
      (request) => captured.push(request),
    )
  );
  await adapter.setApiKey("AIza.synthetic-request-test");
  const bytes = JPEG_WITH_EXIF.slice();
  const draft = await adapter.extractReceipt(extractionRequest(bytes));
  assertEquals(draft.date, "2026-08-24");
  assertEquals(draft.lines[0].categoryId, "category-groceries");
  assertEquals(draft.lines[0].amount, "10");
  assertEquals(draft.lines[0].kind, "purchase");
  assertEquals(draft.lines[0].direction, "outflow");
  assertEquals(
    draft.lines[0].rationale,
    "Synthetic product row; classified as a purchase outflow.",
  );
  assertEquals(draft.lines[0].selected, true);
  assertEquals(draft.uncertainty, []);
  assertEquals(bytes.every((byte) => byte === 0), true);
  assertEquals(requests.length, 1);
  const requestText = JSON.stringify(requests[0]);
  assert(requestText.includes("category-groceries"));
  assert(requestText.includes("sv-SE"));
  assert(requestText.includes("SEK"));
  assert(!requestText.includes("expense history"));
  assert(!requestText.includes("Drive"));
  assert(!requestText.includes("AIza.synthetic-request-test"));
  assert(
    requests[0].config.systemInstruction.includes(
      "copy each numeric amount exactly as printed",
    ),
  );
  assert(
    requests[0].config.systemInstruction.includes(
      "omit a leading asterisk only when the receipt uses it as a retailer marker",
    ),
  );
  assert(
    requests[0].config.systemInstruction.includes(
      "never remove asterisks mechanically",
    ),
  );
  assert(
    requests[0].config.systemInstruction.includes(
      "Discounts, refunds, cashback, and explicit bottle-deposit returns",
    ),
  );
  assert(
    requests[0].config.systemInstruction.includes(
      "A positive PANT BURK/PANT bottle-deposit line",
    ),
  );
  assert(
    requests[0].config.systemInstruction.includes(
      "provide a concise rationale",
    ),
  );
  assert(
    requests[0].config.systemInstruction.includes(
      "payment/tender amounts, subtotals, tax summaries, receipt totals",
    ),
  );
  assertEquals(
    requests[0].config.systemInstruction,
    buildReceiptPrompt(extractionRequest()),
  );
  assertEquals(requests[0].contents[0], {
    text: buildReceiptPrompt(extractionRequest()),
  });
  assertEquals(requests[0].config.responseMimeType, "application/json");
  assertEquals(requests[0].config.responseJsonSchema, RECEIPT_JSON_SCHEMA);
});

test("gemini adapter: extraction preserves explicit quantity and unit price", async () => {
  const { adapter, requests } = createStorageAndAdapter((captured) =>
    clientWithModels(
      [MODEL_WITH_UNKNOWN_METADATA],
      { text: RECEIPT_QUANTITY_OUTPUT },
      (request) => captured.push(request),
    )
  );
  await adapter.setApiKey("AIza.synthetic-quantity-test");
  const draft = await adapter.extractReceipt(extractionRequest());
  assertEquals(
    draft.lines[0]?.kind === "purchase" ? draft.lines[0].quantity : undefined,
    "2",
  );
  assertEquals(
    draft.lines[0]?.kind === "purchase" ? draft.lines[0].unitPrice : undefined,
    "16.99",
  );
  assert(
    requests[0]?.config.systemInstruction.includes(
      "quantity and unitPrice",
    ),
  );
});

test("gemini adapter: output rejects quantity fields on adjustment lines", async () => {
  const source = JSON.parse(RECEIPT_QUANTITY_OUTPUT) as {
    readonly [key: string]: unknown;
    readonly lines: readonly Record<string, unknown>[];
  };
  const invalidOutput = {
    ...source,
    lines: [{ ...source.lines[0], kind: "adjustment" }],
  };
  const error = await assertRejects(() =>
    Promise.resolve(parseReceiptOutput(JSON.stringify(invalidOutput)))
  );
  assert(error instanceof ReceiptOutputError);
});

test("gemini adapter: signed receipt fixture reconciles a discount adjustment", async () => {
  const { adapter } = createStorageAndAdapter(() =>
    clientWithModels([MODEL_WITH_UNKNOWN_METADATA], {
      text: RECEIPT_DISCOUNT_OUTPUT,
    })
  );
  await adapter.setApiKey("AIza.synthetic-discount-test");
  const draft = await adapter.extractReceipt(extractionRequest());
  assertEquals(draft.printedTotal, "325.78");
  assertEquals(draft.lines[0]?.amount, "341.54");
  assertEquals(draft.lines[0]?.kind, "purchase");
  assertEquals(draft.lines[0]?.direction, "outflow");
  assertEquals(draft.lines[1]?.amount, "-15.76");
  assertEquals(draft.lines[1]?.kind, "adjustment");
  assertEquals(draft.lines[1]?.direction, "inflow");
  assertEquals(
    draft.lines[1]?.rationale,
    "The RABATTER section shows a discount reducing the amount owed.",
  );
  assertEquals(
    draft.lines.reduce((total, line) => moneyAdd(total, line.amount), "0"),
    "325.78",
  );
});

test("gemini adapter: localized receipt decimals are canonicalized before validation", async () => {
  const localized = JSON.stringify({
    currency: "SEK",
    date: "2026-08-29",
    lines: [{
      amount: "341,54",
      categoryId: "category-groceries",
      description: "Receipt purchases",
      direction: "outflow",
      kind: "purchase",
      rationale: "Product rows are listed in the receipt body.",
      selected: true,
    }, {
      amount: "-15,76",
      categoryId: "category-groceries",
      description: "Discount",
      direction: "inflow",
      kind: "adjustment",
      rationale: "The discount is shown in the receipt discount section.",
      selected: true,
    }],
    merchant: "Coop",
    mismatch: null,
    printedTotal: "325,78",
    schemaVersion: RECEIPT_SCHEMA_VERSION,
    uncertainty: [],
  });
  const { adapter } = createStorageAndAdapter(() =>
    clientWithModels([MODEL_WITH_UNKNOWN_METADATA], { text: localized })
  );
  await adapter.setApiKey("AIza.synthetic-localized-decimals");
  const draft = await adapter.extractReceipt(extractionRequest());
  assertEquals(draft.printedTotal, "325.78");
  assertEquals(draft.lines[0]?.amount, "341.54");
  assertEquals(draft.lines[1]?.amount, "-15.76");
});

test("gemini adapter: unavailable model categories remain reviewable", async () => {
  const unknownCategory = RECEIPT_OUTPUT.replace(
    "category-groceries",
    "category-not-in-catalogue",
  );
  const { adapter } = createStorageAndAdapter(() =>
    clientWithModels([MODEL_WITH_UNKNOWN_METADATA], { text: unknownCategory })
  );
  await adapter.setApiKey("AIza.synthetic-unknown-category");
  const draft = await adapter.extractReceipt(extractionRequest());
  assertEquals(draft.lines[0]?.categoryId, "category-not-in-catalogue");
  assert(
    draft.lines[0]?.uncertainty?.includes(
      "The suggested category is unavailable",
    ),
  );
});

test("gemini adapter: fenced JSON output is accepted only after strict parsing", async () => {
  const { adapter } = createStorageAndAdapter(() =>
    clientWithModels([MODEL_WITH_UNKNOWN_METADATA], {
      text: `Here is the receipt:\n\`\`\`json\n${RECEIPT_OUTPUT}\n\`\`\``,
    })
  );
  await adapter.setApiKey("AIza.synthetic-fenced-output");
  const draft = await adapter.extractReceipt(extractionRequest());
  assertEquals(draft.lines[0]?.amount, "10");
});

test("gemini adapter: malformed decimal grouping remains rejected", async () => {
  const { adapter } = createStorageAndAdapter(() =>
    clientWithModels([MODEL_WITH_UNKNOWN_METADATA], {
      text: RECEIPT_OUTPUT.replace("\"10\"", "\"1 2\""),
    })
  );
  await adapter.setApiKey("AIza.synthetic-invalid-grouping");
  assertEquals(
    await errorCode(adapter.extractReceipt(extractionRequest())),
    "invalid-output",
  );
});

test("gemini adapter: malformed or hostile model output is rejected and redacted", async () => {
  const hostile = "<script>credential=AIza.hostile-output</script>";
  const { adapter } = createStorageAndAdapter(() =>
    clientWithModels([MODEL_WITH_UNKNOWN_METADATA], {
      text: JSON.stringify({
        currency: "SEK",
        date: "2026-08-24",
        lines: [],
        merchant: "Shop",
        mismatch: null,
        printedTotal: "0",
        schemaVersion: RECEIPT_SCHEMA_VERSION,
        uncertainty: [],
        hostile,
      }),
    })
  );
  await adapter.setApiKey("AIza.synthetic-output-test");
  const error = await assertRejects(() =>
    adapter.extractReceipt(extractionRequest())
  );
  assert(isAdapterError(error));
  assertEquals(error.code, "invalid-output");
  assertEquals(error.operation, "gemini.extract.output.schema");
  assert(typeof error.details.reason === "string");
  assert(!error.message.includes(hostile));
  assert(!JSON.stringify(error).includes(hostile));
});

test("gemini adapter: a saved thinking level does not break earlier models", async () => {
  const { adapter, requests } = createStorageAndAdapter(
    (captured) =>
      clientWithModels(
        [],
        { text: RECEIPT_OUTPUT },
        (request) => captured.push(request),
      ),
    { getThinkingLevel: () => "high" },
  );
  await adapter.setApiKey("AIza.synthetic-model-switch");
  for (
    const modelId of [
      "gemini-2.5-flash",
      "models/gemini-2.0-flash",
      "gemini-3.7-flash",
    ]
  ) {
    await adapter.extractReceipt({ ...extractionRequest(), modelId });
  }
  assertEquals(requests.map((request) => request.config.thinkingLevel), [
    undefined,
    undefined,
    "HIGH",
  ]);
});

test("gemini adapter: accepts stable category IDs containing a tilde", async () => {
  const { adapter, requests } = createStorageAndAdapter(
    (captured) =>
      clientWithModels(
        [],
        { text: RECEIPT_OUTPUT },
        (request) => captured.push(request),
      ),
  );
  await adapter.setApiKey("AIza.synthetic-category");
  await adapter.extractReceipt({
    ...extractionRequest(),
    categories: [{ id: "food~groceries", name: "Groceries" }],
  });
  assert(requests[0].config.systemInstruction.includes("food~groceries"));
});

test("gemini adapter: forwards thinking level to generateContent config", async () => {
  const { adapter, requests } = createStorageAndAdapter(
    (captured) =>
      clientWithModels(
        [MODEL_WITH_UNKNOWN_METADATA],
        { text: RECEIPT_OUTPUT },
        (request) => captured.push(request),
      ),
    { getThinkingLevel: () => "high" },
  );
  await adapter.setApiKey("AIza.synthetic-thinking-test");
  await adapter.extractReceipt(extractionRequest());
  assertEquals(requests.length, 1);
  assertEquals(requests[0].config.thinkingLevel, "HIGH");
});

test("gemini adapter: malformed provider JSON reports the response parsing phase", async () => {
  const { adapter } = createStorageAndAdapter(() =>
    clientWithModels([MODEL_WITH_UNKNOWN_METADATA], { text: "not-json" })
  );
  await adapter.setApiKey("AIza.synthetic-malformed-json");
  const error = await assertRejects(() =>
    adapter.extractReceipt(extractionRequest())
  );
  assert(isAdapterError(error));
  assertEquals(error.code, "invalid-output");
  assertEquals(error.operation, "gemini.extract.output.json");
  assert(typeof error.details.reason === "string");
});

test("gemini adapter: maps invalid, quota, offline, and abort failures to typed redacted errors", async () => {
  const scenarios: Array<[string, unknown, string]> = [
    ["invalid", { status: 400, message: "AIza.invalid" }, "invalid-request"],
    ["quota", { status: 429, message: "secret quota detail" }, "quota"],
  ];
  for (const [name, failure, expected] of scenarios) {
    const { adapter } = createStorageAndAdapter(() => ({
      models: {
        list: () => ({ models: [MODEL_WITH_UNKNOWN_METADATA] }),
        generateContent: () => Promise.reject(failure),
      },
    }));
    await adapter.setApiKey(`AIza.synthetic-${name}`);
    assertEquals(
      await errorCode(adapter.extractReceipt(extractionRequest())),
      expected,
    );
  }

  const offline = createStorageAndAdapter(
    () => clientWithModels([MODEL_WITH_UNKNOWN_METADATA]),
    {
      online: false,
    },
  ).adapter;
  await offline.setApiKey("AIza.synthetic-offline");
  assertEquals(
    await errorCode(offline.extractReceipt(extractionRequest())),
    "offline",
  );

  const bytes = JPEG_WITH_EXIF.slice();
  const controller = new AbortController();
  const abortingClient: GeminiBrowserClient = {
    models: {
      list: () => ({ models: [MODEL_WITH_UNKNOWN_METADATA] }),
      generateContent: (_request, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener(
            "abort",
            () => reject({ name: "AbortError" }),
            { once: true },
          );
        }),
    },
  };
  const aborted = createStorageAndAdapter(() => abortingClient).adapter;
  await aborted.setApiKey("AIza.synthetic-abort");
  const pending = aborted.extractReceipt(extractionRequest(bytes), {
    signal: controller.signal,
  });
  controller.abort();
  assertEquals(await errorCode(pending), "aborted");
  assertEquals(bytes.every((byte) => byte === 0), true);
});

test("gemini adapter: schema source rejects hostile extra fields and preserves schema equivalence", () => {
  const output = parseReceiptOutput(RECEIPT_OUTPUT);
  assertEquals(output.schemaVersion, RECEIPT_SCHEMA_VERSION);
  const schema = RECEIPT_JSON_SCHEMA as {
    readonly required?: readonly string[];
    readonly additionalProperties?: boolean;
    readonly properties?: Readonly<Record<string, Record<string, unknown>>>;
  };
  assertEquals(schema.additionalProperties, false);
  assert(schema.required?.includes("lines"));
  const properties = schema.properties;
  assert(properties !== undefined);
  assertEquals(properties.schemaVersion.enum, [RECEIPT_SCHEMA_VERSION]);
  assertEquals(properties.mismatch.type, ["object", "null"]);
  const lineItems = properties.lines.items as {
    readonly required?: readonly string[];
  };
  assert(lineItems.required?.includes("direction"));
  assert(lineItems.required?.includes("rationale"));

  const supportedKeywords = new Set([
    "type",
    "properties",
    "required",
    "additionalProperties",
    "enum",
    "format",
    "items",
    "prefixItems",
    "minItems",
    "maxItems",
    "minimum",
    "maximum",
    "title",
    "description",
  ]);
  const assertSupportedSchema = (value: unknown): void => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return;
    }
    for (const [key, entry] of Object.entries(value)) {
      assert(supportedKeywords.has(key), `Unsupported schema keyword: ${key}`);
      if (key === "properties") {
        for (const child of Object.values(entry as Record<string, unknown>)) {
          assertSupportedSchema(child);
        }
      } else if (key === "items" || key === "additionalProperties") {
        assertSupportedSchema(entry);
      } else if (key === "prefixItems" && Array.isArray(entry)) {
        entry.forEach(assertSupportedSchema);
      }
    }
  };
  assertSupportedSchema(schema);
  assertRejects(() =>
    Promise.resolve(
      parseReceiptOutput(`${RECEIPT_OUTPUT.slice(0, -1)},"hostile":"x"}`),
    )
  );
});

const fakeOperations: ImagePreparationOperations = {
  stripMetadata: stripImageMetadata,
  resize: (input, maxDimension) => ({
    ...input,
    height: Math.min(input.height, maxDimension),
    width: Math.min(input.width, maxDimension),
  }),
  compress: (input) => ({ ...input, bytes: input.bytes.slice(0, 3) }),
};

test("gemini adapter: always strips metadata while preparation off preserves dimensions", async () => {
  const input = {
    bytes: JPEG_WITH_EXIF,
    height: 3_500,
    mimeType: "image/jpeg",
    width: 5_200,
  } as const;
  const off = await prepareImage(input, { enabled: false }, fakeOperations);
  assertEquals(off.width, 5_200);
  assertEquals(off.height, 3_500);
  assertEquals(off.preparationApplied, false);
  assertEquals(new TextDecoder().decode(off.bytes).includes("Exif"), false);
  const on = await prepareImage(input, { enabled: true }, fakeOperations);
  assertEquals(on.preparationApplied, true);
  assertEquals(on.bytes.length, 3);
  assertEquals(stripJpegMetadata(JPEG_WITH_EXIF), stripJpegMetadata(off.bytes));
  assertEquals(
    new TextDecoder().decode(
      stripImageMetadata({
        bytes: VALID_PNG_WITH_TEXT_METADATA,
        height: 1,
        mimeType: "image/png",
        width: 1,
      }).bytes,
    ).includes("gps"),
    false,
  );
  assertEquals(
    new TextDecoder().decode(
      stripImageMetadata({
        bytes: WEBP_WITH_EXIF,
        height: 1,
        mimeType: "image/webp",
        width: 1,
      }).bytes,
    ).includes("gps"),
    false,
  );
  assertEquals(IMAGE_LIMITS.localPreparedMaxDimension, 4_096);
});

test("gemini adapter: image port maps invalid preparation and cancellation to typed errors", async () => {
  const port = createImagePreparationPort({
    ...fakeOperations,
    stripMetadata: () => {
      throw new Error("hostile image data");
    },
  });
  assertEquals(
    await errorCode(
      port.prepare(
        { bytes: JPEG_WITH_EXIF, height: 1, mimeType: "image/jpeg", width: 1 },
        { enabled: false },
      ),
    ),
    "invalid-request",
  );
  const controller = new AbortController();
  controller.abort();
  assertEquals(
    await errorCode(
      port.prepare(
        { bytes: JPEG_WITH_EXIF, height: 1, mimeType: "image/jpeg", width: 1 },
        { enabled: false, signal: controller.signal },
      ),
    ),
    "aborted",
  );
});

test("gemini adapter: object URL and byte cleanup run once after success, failure, and cancel", async () => {
  const revoked: string[] = [];
  const resource = createEphemeralObjectUrl(new Blob(["synthetic"]), {
    createObjectURL: () => "blob:synthetic",
    revokeObjectURL: (url) => revoked.push(url),
  });
  resource.release();
  resource.release();
  assertEquals(revoked, ["blob:synthetic"]);

  for (const result of ["success", "failure", "cancel"]) {
    const bytes = Uint8Array.from([1, 2, 3]);
    await withEphemeralImage(bytes, () =>
      Promise.resolve().then(() => {
        if (result === "failure") throw new Error("synthetic failure");
        if (result === "cancel") throw { name: "AbortError" };
        return result;
      })).catch(() => undefined);
    assertEquals([...bytes], [0, 0, 0]);
  }
});

test("gemini adapter: PDF metadata stripping sanitizes Info, Metadata, and XMP while preserving length", async () => {
  const samplePdf = `%PDF-1.4
1 0 obj
<< /Type /Catalog /Pages 2 0 R /Metadata 5 0 R >>
endobj
5 0 obj
<< /Type /Metadata /Length 50 >>
stream
<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta>Secret XMP</x:xmpmeta><?xpacket end="w"?>
endstream
endobj
6 0 obj
<< /Author (Alice Smith) /Title (Secret Receipt) /CreationDate (D:20260912120000) /CustomKey (Private) >>
endobj
trailer
<< /Root 1 0 R /Info 6 0 R >>
%%EOF`;

  const inputBytes = new TextEncoder().encode(samplePdf);
  const stripped = stripPdfMetadata(inputBytes);
  const text = new TextDecoder().decode(stripped);

  assertEquals(stripped.length, inputBytes.length);
  assertEquals(text.startsWith("%PDF-1.4"), true);
  assertEquals(text.endsWith("%%EOF"), true);
  assertEquals(text.includes("Alice Smith"), false);
  assertEquals(text.includes("Secret Receipt"), false);
  assertEquals(text.includes("Secret XMP"), false);
  assertEquals(text.includes("/Info 6 0 R"), false);
  assertEquals(text.includes("/Metadata 5 0 R"), false);
  assertEquals(text.includes("/Type /Metadata"), false);

  await assertRejects(
    () => {
      stripPdfMetadata(new Uint8Array([1, 2, 3, 4, 5]));
    },
    "image bytes are not a PDF",
  );
});

test("gemini adapter: prepareImage sanitizes PDF metadata without raster resize", async () => {
  assert(DEFAULT_BROWSER_DOCUMENT_MIME_TYPES.includes("application/pdf"));

  const samplePdf = `%PDF-1.4
1 0 obj
<< /Type /Catalog /Pages 2 0 R >>
endobj
trailer
<< /Root 1 0 R /Info << /Author (Bob) >> >>
%%EOF`;
  const pdfBytes = new TextEncoder().encode(samplePdf);

  const prepared = await prepareImage(
    { bytes: pdfBytes, height: 1, mimeType: "application/pdf", width: 1 },
    { enabled: true },
  );

  assertEquals(prepared.mimeType, "application/pdf");
  assertEquals(prepared.metadataSanitized, true);
  assertEquals(prepared.preparationApplied, false);
  assertEquals(prepared.bytes.length, pdfBytes.length);
  const text = new TextDecoder().decode(prepared.bytes);
  assertEquals(text.includes("Bob"), false);

  // Over-quota PDF is rejected
  const hugePdf = new Uint8Array(IMAGE_LIMITS.inlineRequestBytes + 1);
  hugePdf.set(new TextEncoder().encode("%PDF-"));
  await assertRejects(
    () =>
      prepareImage(
        { bytes: hugePdf, height: 1, mimeType: "application/pdf", width: 1 },
        { enabled: false },
      ),
    "quota",
  );
});

test("gemini adapter: JPEG metadata stripping preserves the scan bytes verbatim", () => {
  const scan = [
    0xff,
    0xda,
    0x00,
    0x02,
    0x12,
    0xff,
    0x00,
    0xe1,
    0xff,
    0xd0,
    0x34,
    0xff,
    0xd9,
  ];
  const structuralSegment = [0xff, 0xdb, 0x00, 0x03, 0x44];
  const bytes = Uint8Array.from([
    0xff,
    0xd8,
    0xff,
    0xe1,
    0x00,
    0x04,
    0x45,
    0x58,
    ...structuralSegment,
    0xff,
    0xfe,
    0x00,
    0x03,
    0x21,
    ...scan,
  ]);
  const stripped = stripJpegMetadata(bytes);
  assertEquals(
    stripped,
    Uint8Array.from([
      0xff,
      0xd8,
      ...structuralSegment,
      ...scan,
    ]),
  );
  assert(stripped.buffer !== bytes.buffer);
});
