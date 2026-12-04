/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.
*/
import { api, getUserGroups } from '@/lib/api'
import {
  getServerErrorSources,
  getServerErrorStatus,
  requireServerSuccess,
} from '@/lib/server-error-message'

import { ImageTaskPollError } from './lib/image-task-error'
import {
  IMAGE_STUDIO_MAX_IMAGES,
  type ImageStudioGroupOption,
  type ImageStudioModelOption,
  type ImageStudioParams,
} from './types'

/** Public states reported by the gateway image task API. */
export type ImageTaskStatus =
  | 'queued'
  | 'in_progress'
  | 'completed'
  | 'failed'
  | 'expired'

/** One image a finished request offers for download. */
export type ImageTaskItem = {
  url: string
  name: string
  revisedPrompt?: string
}

/** The current state of one queued image task. */
export type ImageTaskResult = {
  id: string
  status: ImageTaskStatus
  items: ImageTaskItem[]
  revisedPrompt?: string
  error?: string
}

/** Images returned by either the task queue or the plain image API. */
export type ImageRequestResult = {
  /** Absent when the plain image API answered without a task. */
  taskId?: string
  items: ImageTaskItem[]
  revisedPrompt?: string
}

type WaitOptions = { signal?: AbortSignal; intervalMs?: number }

const IMAGE_TASK_STATUSES: readonly ImageTaskStatus[] = [
  'queued',
  'in_progress',
  'completed',
  'failed',
  'expired',
]
/** Path of every task content URL, with or without TaskPublicAddress. */
const IMAGE_TASK_CONTENT_PATH = '/v1/images/tasks/'
/** Returned before any task is created when no task plugin serves the model. */
const IMAGE_TASK_UNSUPPORTED = 'image_task_model_unsupported'
/** Network blips are retried; a run of failures ends the wait. */
const MAX_POLL_FAILURES = 5
const POLL_INTERVAL_MS = 2000

/** Return the models available in a group, limited to GPT Image models. */
export async function getImageModels(
  group: string
): Promise<ImageStudioModelOption[]> {
  const response = await api.get('/api/user/models', { params: { group } })
  requireServerSuccess(response.data)
  const models: unknown[] = Array.isArray(response.data?.data)
    ? response.data.data
    : []
  return models
    .filter((model): model is string => typeof model === 'string')
    .filter((model) => /^gpt-image(?:-|$)/i.test(model))
    .map((model) => ({ label: model, value: model }))
}

/** Load the group list used by the shared group selector. */
export async function getImageGroups(): Promise<ImageStudioGroupOption[]> {
  const response = await getUserGroups()
  requireServerSuccess(response)
  const data = response.data
  if (!data || typeof data !== 'object' || Array.isArray(data)) return []

  return Object.entries(
    data as Record<
      string,
      { name?: string; desc?: string; ratio?: number | string }
    >
  ).map(([value, info]) => ({
    label: info?.name || value,
    value,
    ratio: info?.ratio ?? 1,
    desc: info?.desc,
  }))
}

/** Build the JSON (generate) or multipart (edit) body both image APIs accept. */
function buildImageRequestBody(
  params: ImageStudioParams,
  mode: 'generate' | 'edit',
  inputImage?: File,
  mask?: File
): FormData | Record<string, unknown> {
  const boundedCount = Number.isInteger(params.n)
    ? Math.min(IMAGE_STUDIO_MAX_IMAGES, Math.max(1, params.n))
    : 1
  const fields = Object.fromEntries(
    Object.entries({
      model: params.model,
      prompt: params.prompt,
      n: boundedCount,
      size: params.size,
      quality: params.quality,
      background: params.background,
      output_format: params.output_format,
      output_compression: params.output_compression
        ? Number(params.output_compression)
        : undefined,
      moderation: params.moderation,
      input_fidelity: params.input_fidelity,
      watermark: params.watermark,
    }).filter(([, value]) => value !== undefined && value !== '')
  )
  if (mode !== 'edit') return fields
  const form = new FormData()
  Object.entries(fields).forEach(([key, value]) =>
    form.append(key, String(value))
  )
  if (inputImage) form.append('image', inputImage, inputImage.name)
  if (mask) form.append('mask', mask, mask.name)
  return form
}

/**
 * Queue a generation or edit task and return its ID.
 *
 * The idempotency key lets a resent submission return the same task instead
 * of charging twice.
 */
export async function submitImageTask(
  params: ImageStudioParams,
  mode: 'generate' | 'edit',
  inputImage?: File,
  mask?: File,
  idempotencyKey: string = crypto.randomUUID()
): Promise<string> {
  const response = await api.post(
    '/pg/images/tasks',
    buildImageRequestBody(params, mode, inputImage, mask),
    {
      params: { group: params.group },
      headers: { 'Idempotency-Key': idempotencyKey },
      skipErrorHandler: true,
    }
  )
  const id: unknown = response.data?.id
  if (typeof id !== 'string' || !id) {
    throw new Error('The image service returned no task ID')
  }
  return id
}

/**
 * Parse OpenAI image response data, accepting URL and base64 payloads.
 *
 * @param data The response `data` field, which may be an object or array.
 */
export function parseImageResponseData(
  data: unknown,
  outputFormat = 'png'
): ImageTaskItem[] {
  const entries = Array.isArray(data) ? data : [data]
  const mimeType =
    outputFormat === 'jpeg' ? 'image/jpeg' : `image/${outputFormat}`
  const extension = outputFormat === 'jpeg' ? 'jpg' : outputFormat
  const urlEntries = entries.flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return []
    const value = entry as Record<string, unknown>
    const url = typeof value.url === 'string' ? value.url : ''
    return url ? [{ url, revisedPrompt: value.revised_prompt }] : []
  })
  const base64Entries = entries.flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return []
    const value = entry as Record<string, unknown>
    const base64 = typeof value.b64_json === 'string' ? value.b64_json : ''
    return base64
      ? [
          {
            url: `data:${mimeType};base64,${base64}`,
            revisedPrompt: value.revised_prompt,
          },
        ]
      : []
  })
  // One image may arrive as both a URL entry and a base64 entry.
  const imageCount = Math.max(urlEntries.length, base64Entries.length)
  return Array.from({ length: imageCount }, (_, index) => {
    const item = base64Entries[index] ?? urlEntries[index]
    return {
      url: item.url,
      name: `image-${index + 1}.${extension}`,
      revisedPrompt:
        typeof item.revisedPrompt === 'string' ? item.revisedPrompt : undefined,
    }
  })
}

/** Send a request through the plain image API, which answers with the images. */
export async function requestImagesDirectly(
  params: ImageStudioParams,
  mode: 'generate' | 'edit',
  inputImage?: File,
  mask?: File
): Promise<ImageRequestResult> {
  const path = mode === 'edit' ? '/pg/images/edits' : '/pg/images/generations'
  const response = await api.post(
    path,
    buildImageRequestBody(params, mode, inputImage, mask),
    { params: { group: params.group }, skipErrorHandler: true }
  )
  requireServerSuccess(response.data)
  const body = response.data as { data?: unknown; revised_prompt?: unknown }
  const items = parseImageResponseData(body.data, params.output_format || 'png')
  return {
    items,
    revisedPrompt:
      typeof body.revised_prompt === 'string'
        ? body.revised_prompt
        : items[0]?.revisedPrompt,
  }
}

/**
 * Read a task body, keeping only content URLs the gateway issues: its own
 * path, either relative or under the configured HTTP(S) public address.
 */
export function parseImageTask(body: unknown): ImageTaskResult {
  const value =
    body && typeof body === 'object' ? (body as Record<string, unknown>) : {}
  const status = IMAGE_TASK_STATUSES.find((item) => item === value.status)
  const entries: unknown[] = Array.isArray(value.data) ? value.data : []
  const items = entries.flatMap((entry, index): ImageTaskItem[] => {
    if (!entry || typeof entry !== 'object') return []
    const image = entry as Record<string, unknown>
    const url = typeof image.url === 'string' ? image.url : ''
    let issuedByGateway = url.startsWith(IMAGE_TASK_CONTENT_PATH)
    if (!issuedByGateway && URL.canParse(url)) {
      const parsed = new URL(url)
      issuedByGateway =
        (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
        parsed.pathname.includes(IMAGE_TASK_CONTENT_PATH)
    }
    if (!issuedByGateway) return []
    const subtype =
      typeof image.media_type === 'string'
        ? image.media_type.replace(/^image\//, '')
        : ''
    let extension = /^[a-z0-9]{1,8}$/.test(subtype) ? subtype : 'png'
    if (extension === 'jpeg') extension = 'jpg'
    return [
      {
        url,
        name: `image-${index + 1}.${extension}`,
        revisedPrompt:
          typeof image.revised_prompt === 'string'
            ? image.revised_prompt
            : undefined,
      },
    ]
  })
  const error =
    value.error && typeof value.error === 'object'
      ? (value.error as Record<string, unknown>).message
      : undefined
  return {
    id: typeof value.id === 'string' ? value.id : '',
    // The gateway reports "unknown" for states it cannot map; keep polling.
    status: status ?? 'in_progress',
    items,
    revisedPrompt: items.find((item) => item.revisedPrompt)?.revisedPrompt,
    error: typeof error === 'string' ? error : undefined,
  }
}

/** Load the current state of one image task. */
export async function getImageTask(taskId: string): Promise<ImageTaskResult> {
  const response = await api.get(
    `/pg/images/tasks/${encodeURIComponent(taskId)}`,
    { skipErrorHandler: true }
  )
  return parseImageTask(response.data)
}

/**
 * Poll a task until it completes, fails, or expires.
 *
 * Only the task's own final state or a missing task rejects with an ordinary
 * error. When the status cannot be read, the task may still run and be
 * charged, so the wait ends with an {@link ImageTaskPollError} that keeps the
 * task ID; transient network and server errors are retried first.
 */
export async function waitForImageTask(
  taskId: string,
  options: WaitOptions = {}
): Promise<ImageTaskResult> {
  const intervalMs = options.intervalMs ?? POLL_INTERVAL_MS
  let failures = 0
  for (;;) {
    options.signal?.throwIfAborted()
    let task: ImageTaskResult | undefined
    try {
      task = await getImageTask(taskId)
      failures = 0
    } catch (error) {
      const status = getServerErrorStatus(error)
      if (status === 404) throw error
      const retryable = status === undefined || status >= 500 || status === 429
      failures += 1
      if (!retryable || failures >= MAX_POLL_FAILURES) {
        throw new ImageTaskPollError(taskId, error)
      }
    }
    if (task?.status === 'completed') {
      if (!task.items.length) {
        throw new Error('The image service returned no images')
      }
      return task
    }
    if (task?.status === 'failed') {
      throw new Error(task.error || 'Generation failed')
    }
    if (task?.status === 'expired') {
      throw new Error('Image task result has expired')
    }
    await new Promise<void>((resolve, reject) => {
      const signal = options.signal
      // An abort during the status request fires no event for this listener.
      if (signal?.aborted) {
        reject(signal.reason)
        return
      }
      const timer = window.setTimeout(() => {
        signal?.removeEventListener('abort', abort)
        resolve()
      }, intervalMs)
      const abort = () => {
        window.clearTimeout(timer)
        reject(signal?.reason)
      }
      signal?.addEventListener('abort', abort, { once: true })
    })
  }
}

type RequestImagesOptions = {
  /** Called once the gateway has accepted the task, before polling starts. */
  onSubmitted?: (taskId: string) => void
}

/**
 * Queue an image task and wait for its results, or use the plain image API
 * when no task plugin serves the model.
 */
export async function requestImages(
  params: ImageStudioParams,
  mode: 'generate' | 'edit',
  inputImage?: File,
  mask?: File,
  options: RequestImagesOptions = {}
): Promise<ImageRequestResult> {
  let taskId: string
  try {
    taskId = await submitImageTask(params, mode, inputImage, mask)
  } catch (error) {
    const unsupported = getServerErrorSources(error).some(
      (source) => source.code === IMAGE_TASK_UNSUPPORTED
    )
    if (!unsupported) throw error
    // The rejection comes before any task or charge exists.
    return requestImagesDirectly(params, mode, inputImage, mask)
  }
  options.onSubmitted?.(taskId)
  const task = await waitForImageTask(taskId)
  return { taskId, items: task.items, revisedPrompt: task.revisedPrompt }
}
