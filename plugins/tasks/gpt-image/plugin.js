export const meta = {
  apiVersion: 1,
  key: "gpt-image",
  name: "GPT Image",
  version: "1.0.0",
  author: { name: "cao258190" },
  icon: "OpenAI",
  description: { en: "Run GPT Image requests as background tasks", zh: "在后台执行 GPT 生图任务" },
  baseUrl: "https://api.openai.com",
  channelTypes: [1],
  models: [
    "gpt-image-1",
    "gpt-image-1-mini",
    "gpt-image-1.5",
    "gpt-image-2",
    "gpt-image-2.5-flare",
    "gpt-image-2.5-sunburst",
    "gpt-image-2.6",
    "gpt-image-2.6-flare",
    "gpt-image-2.6-sunburst",
  ],
  fetchMode: "none",
  protocols: ["image_tasks"],
  usageSchema: {
    image_count: {
      type: "number",
      unit: "count",
      description: { en: "Image generation unit price", zh: "图片生成单价" },
    },
  },
};

const fields = [
  "prompt", "size", "quality", "background", "output_format",
  "output_compression", "moderation", "input_fidelity", "user",
];

/** Validates the count before it reaches the provider or the billing hook. */
function imageCount(value) {
  let n = value === undefined ? 1 : value;
  if (typeof n === "string" && /^[1-9][0-9]*$/.test(n)) n = Number(n);
  if (!Number.isInteger(n) || n < 1 || n > 128) {
    throw new Error("n must be an integer between 1 and 128");
  }
  return n;
}

/** Normalizes JSON generation or editing and multipart editing. */
function decodeRequest(ctx) {
  const form = ctx.body.kind === "multipart";
  const source = form
    ? Object.fromEntries(Object.entries(ctx.body.fields).map(([key, values]) => [key, values[0]]))
    : ctx.body.value;
  const action = source.action ?? (form ? "edit" : "generate");
  if (!["generate", "edit"].includes(action) || (form && action !== "edit")) {
    throw new Error("action must be generate or edit");
  }
  if (typeof source.prompt !== "string" || !source.prompt.trim()) {
    throw new Error("prompt is required");
  }
  if (source.stream !== undefined && source.stream !== false && source.stream !== "false") {
    throw new Error("image tasks do not stream");
  }
  if (form && (ctx.body.fields.n?.length ?? 0) > 1) {
    throw new Error("n must be provided once");
  }
  const request = { model: ctx.model, n: imageCount(source.n) };
  for (const field of fields) {
    if (source[field] !== undefined) request[field] = source[field];
  }
  if (form) {
    const files = ctx.body.files.filter((file) => ["image", "image[]", "mask"].includes(file.field));
    if (!files.some((file) => file.field === "image" || file.field === "image[]")) {
      throw new Error("an image file is required for editing");
    }
    request.files = files.map((file) => ({ name: file.field, fileRef: file.ref }));
  } else if (action === "edit") {
    if (!Array.isArray(source.images) || source.images.length === 0) {
      throw new Error("images is required for editing");
    }
    request.images = source.images;
    if (source.mask !== undefined) request.mask = source.mask;
  }
  return { kind: "submit", model: ctx.model, action, requestBody: request };
}

/** Builds the provider request from the same input used to estimate usage. */
export function buildSubmitRequest(ctx) {
  const { files, ...body } = ctx.requestBody;
  body.model = ctx.upstreamModel || ctx.model;
  const suffix = ctx.action === "edit" ? "edits" : "generations";
  const base = ctx.baseUrl.replace(/\/+$/, "").replace(/\/v1$/, "");
  const request = {
    url: base + "/v1/images/" + suffix,
    method: "POST",
    headers: { Authorization: `Bearer ${ctx.apiKey}` },
  };
  if (files) {
    const parts = Object.entries(body).map(([name, value]) => ({ name, value }));
    return { ...request, bodyType: "multipart", parts: [...parts, ...files] };
  }
  return { ...request, headers: { ...request.headers, "Content-Type": "application/json" }, body };
}

/**
 * Projects image payloads. Compatible APIs can split one image into a URL
 * entry and a Base64 entry. Pair them to yield the larger payload count.
 */
function imagesFrom(data) {
  const entries = Array.isArray(data) ? data : data ? [data] : [];
  const inline = [];
  const urls = [];
  const both = [];
  for (const row of entries) {
    if (!row || typeof row !== "object") continue;
    const url = typeof row.url === "string" ? row.url.trim() : "";
    const b64_json = typeof row.b64_json === "string" ? row.b64_json.trim() : "";
    const revised_prompt = typeof row.revised_prompt === "string" ? row.revised_prompt : undefined;
    if (url && b64_json) both.push({ url, b64_json, revised_prompt });
    if (b64_json) inline.push({ b64_json, revised_prompt });
    if (url) urls.push({ url, revised_prompt });
  }
  if (both.length === inline.length && both.length === urls.length) return both;
  return inline.length >= urls.length ? inline : urls;
}

/** GPT Image responds with a terminal image result. */
export function parseSubmitResponse(ctx, response) {
  const data = imagesFrom(response.body?.data);
  const status = data.length > 0 ? "SUCCESS" : "FAILURE";
  return { taskId: ctx.publicTaskId, taskData: { data }, immediate: { status } };
}

/** The requested number of images reserves the per-image charge. */
export function extractUsage(ctx) {
  return { image_count: imageCount(ctx.requestBody.n) };
}

/** Counts completed image payloads, leaving the reservation for invalid usage. */
export function extractUsageOnComplete(_task, _result, data) {
  const count = imagesFrom(data?.data).length;
  return count > 0 && count <= 128 ? { image_count: count } : null;
}

/** Legacy per-image configurations use the same completed quantity. */
export function extractUsageOnSubmit(_ctx, data) {
  return extractUsageOnComplete(null, null, data);
}

export const protocols = {
  image_tasks: {
    decodeRequest,
    /** Projects the payloads the gateway will copy to task content storage. */
    render(_ctx, task) {
      return { data: task.data?.data ?? [] };
    },
  },
};
