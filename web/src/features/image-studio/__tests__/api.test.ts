/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.
*/
import { AxiosError, AxiosHeaders } from 'axios'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { api } from '@/lib/api'
import { useGroupNamesStore } from '@/stores/group-names-store'

import {
  getImageGroups,
  getImageModels,
  parseImageTask,
  requestImages,
  submitImageTask,
  waitForImageTask,
} from '../api'
import { ImageTaskPollError } from '../lib/image-task-error'
import type { ImageStudioParams } from '../types'

const params: ImageStudioParams = {
  model: 'gpt-image-1',
  group: 'default',
  prompt: 'A small red kite',
  n: 2,
  size: '1024x1024',
  quality: 'high',
  background: 'transparent',
  output_format: 'png',
  output_compression: '',
  moderation: 'auto',
  input_fidelity: 'high',
  watermark: false,
}

const contentUrl = '/v1/images/tasks/task-1/content/0?access=signed'

function httpError(
  status: number,
  error: Record<string, string> = { message: 'Image task not found' }
): AxiosError {
  const config = { headers: new AxiosHeaders() }
  return new AxiosError('Request failed', 'ERR_BAD_RESPONSE', config, null, {
    status,
    statusText: '',
    data: { error },
    headers: {},
    config,
  })
}

afterEach(() => {
  vi.restoreAllMocks()
  useGroupNamesStore.setState({ names: {} })
})

describe('image studio API', () => {
  test('shows group names while keeping IDs for selection and generation requests', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({
      data: {
        success: true,
        data: {
          g_image: { name: '图片专用', desc: 'Image models', ratio: 2 },
          legacy: { desc: '', ratio: 1 },
        },
      },
    })
    const groups = await getImageGroups()
    expect(groups).toEqual([
      { label: '图片专用', value: 'g_image', desc: 'Image models', ratio: 2 },
      { label: 'legacy', value: 'legacy', desc: '', ratio: 1 },
    ])
    expect(useGroupNamesStore.getState().names.g_image).toBe('图片专用')

    const post = vi
      .spyOn(api, 'post')
      .mockResolvedValue({ data: { id: 'task-1' } })
    await submitImageTask({ ...params, group: groups[0].value }, 'generate')
    expect(post.mock.calls[0]?.[2]).toMatchObject({
      params: { group: 'g_image' },
    })
  })

  test('filters group models to GPT Image names', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({
      data: { success: true, data: ['gpt-image-1', 'dall-e-3', 'gpt-4o'] },
    } as never)

    await expect(getImageModels('premium')).resolves.toEqual([
      { label: 'gpt-image-1', value: 'gpt-image-1' },
    ])
    expect(api.get).toHaveBeenCalledWith('/api/user/models', {
      params: { group: 'premium' },
    })
  })

  test('queues a JSON generation task with an idempotency key and the count limit', async () => {
    const post = vi
      .spyOn(api, 'post')
      .mockResolvedValue({ data: { id: 'task-1', status: 'queued' } } as never)

    await expect(
      submitImageTask(
        { ...params, n: 129 },
        'generate',
        undefined,
        undefined,
        'key-1'
      )
    ).resolves.toBe('task-1')

    expect(post).toHaveBeenCalledWith(
      '/pg/images/tasks',
      expect.objectContaining({
        model: 'gpt-image-1',
        n: 128,
        watermark: false,
      }),
      expect.objectContaining({
        params: { group: 'default' },
        headers: { 'Idempotency-Key': 'key-1' },
        skipErrorHandler: true,
      })
    )
  })

  test('queues an edit task as multipart fields and files', async () => {
    const post = vi
      .spyOn(api, 'post')
      .mockResolvedValue({ data: { id: 'task-2' } } as never)
    const image = new File(['image'], 'reference.png', { type: 'image/png' })
    const mask = new File(['mask'], 'mask.png', { type: 'image/png' })

    await submitImageTask(params, 'edit', image, mask)

    const body = post.mock.calls[0]?.[1]
    expect(post.mock.calls[0]?.[0]).toBe('/pg/images/tasks')
    expect(body).toBeInstanceOf(FormData)
    expect((body as FormData).get('model')).toBe('gpt-image-1')
    expect((body as FormData).has('group')).toBe(false)
    expect((body as FormData).get('image')).toMatchObject({
      name: 'reference.png',
    })
    expect((body as FormData).get('mask')).toMatchObject({ name: 'mask.png' })
  })

  test('rejects a submission response without a task ID', async () => {
    vi.spyOn(api, 'post').mockResolvedValue({ data: {} } as never)

    await expect(submitImageTask(params, 'generate')).rejects.toThrow(
      'The image service returned no task ID'
    )
  })

  test('names completed images by media type and drops unsafe or empty entries', () => {
    expect(
      parseImageTask({
        id: 'task-1',
        status: 'completed',
        data: [
          {
            url: contentUrl,
            media_type: 'image/jpeg',
            revised_prompt: 'A kite',
          },
          { url: 'javascript:alert(1)', media_type: 'image/png' },
          { media_type: 'image/png' },
        ],
      })
    ).toEqual({
      id: 'task-1',
      status: 'completed',
      items: [
        { url: contentUrl, name: 'image-1.jpg', revisedPrompt: 'A kite' },
      ],
      revisedPrompt: 'A kite',
      error: undefined,
    })
  })

  test('keeps polling an unknown status and returns the completed task', async () => {
    const get = vi
      .spyOn(api, 'get')
      .mockResolvedValueOnce({
        data: { id: 'task-1', status: 'queued' },
      } as never)
      .mockResolvedValueOnce({
        data: { id: 'task-1', status: 'unknown' },
      } as never)
      .mockResolvedValueOnce({
        data: {
          id: 'task-1',
          status: 'completed',
          data: [{ url: contentUrl }],
        },
      } as never)

    const task = await waitForImageTask('task-1', { intervalMs: 0 })

    expect(task.items).toHaveLength(1)
    expect(get).toHaveBeenCalledTimes(3)
    expect(get).toHaveBeenCalledWith('/pg/images/tasks/task-1', {
      skipErrorHandler: true,
    })
  })

  test('rejects with the failure reason of a failed task', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({
      data: {
        id: 'task-1',
        status: 'failed',
        error: {
          code: 'image_task_failed',
          message: 'Upstream request failed',
        },
      },
    } as never)

    await expect(waitForImageTask('task-1', { intervalMs: 0 })).rejects.toThrow(
      'Upstream request failed'
    )
  })

  test('rejects an expired task instead of waiting for it', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({
      data: { id: 'task-1', status: 'expired' },
    } as never)

    await expect(waitForImageTask('task-1', { intervalMs: 0 })).rejects.toThrow(
      'Image task result has expired'
    )
  })

  test('retries a server error but stops at a missing task', async () => {
    const missing = httpError(404)
    const get = vi
      .spyOn(api, 'get')
      .mockRejectedValueOnce(httpError(503))
      .mockRejectedValueOnce(missing)

    await expect(waitForImageTask('task-1', { intervalMs: 0 })).rejects.toBe(
      missing
    )
    expect(get).toHaveBeenCalledTimes(2)
  })

  test('stops polling when the wait is aborted', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({
      data: { id: 'task-1', status: 'in_progress' },
    } as never)
    const controller = new AbortController()
    const waiting = waitForImageTask('task-1', {
      intervalMs: 60_000,
      signal: controller.signal,
    })

    controller.abort(new Error('Session changed'))

    await expect(waiting).rejects.toThrow('Session changed')
  })

  test('keeps gateway content URLs under an HTTP public address', () => {
    const httpUrl =
      'http://gateway.internal:3000/v1/images/tasks/task-1/content/0?access=signed'
    const httpsUrl =
      'https://img.example.com/base/v1/images/tasks/task-1/content/1?access=signed'

    const task = parseImageTask({
      id: 'task-1',
      status: 'completed',
      data: [
        { url: httpUrl, media_type: 'image/png' },
        { url: httpsUrl, media_type: 'image/png' },
        { url: 'https://img.example.com/other.png' },
        { url: 'ftp://gateway.internal/v1/images/tasks/task-1/content/2' },
      ],
    })

    expect(task.items.map((item) => item.url)).toEqual([httpUrl, httpsUrl])
  })

  test('keeps the task ID when its status cannot be read', async () => {
    vi.spyOn(api, 'get').mockRejectedValue(httpError(503))

    const waiting = waitForImageTask('task-1', { intervalMs: 0 })

    await expect(waiting).rejects.toBeInstanceOf(ImageTaskPollError)
    await expect(waiting).rejects.toMatchObject({ taskId: 'task-1' })
    expect(api.get).toHaveBeenCalledTimes(5)
  })

  test('uses the plain image API when no task plugin serves the model', async () => {
    const post = vi
      .spyOn(api, 'post')
      .mockRejectedValueOnce(
        httpError(400, {
          code: 'image_task_model_unsupported',
          message: 'No image task plugin supports this model',
        })
      )
      .mockResolvedValueOnce({
        data: { data: [{ b64_json: 'aW1hZ2U=', revised_prompt: 'A kite' }] },
      } as never)
    const onSubmitted = vi.fn()

    const result = await requestImages(
      params,
      'generate',
      undefined,
      undefined,
      {
        onSubmitted,
      }
    )

    expect(post.mock.calls.map((call) => call[0])).toEqual([
      '/pg/images/tasks',
      '/pg/images/generations',
    ])
    expect(post.mock.calls[1]?.[1]).toMatchObject({
      model: 'gpt-image-1',
      n: 2,
    })
    expect(onSubmitted).not.toHaveBeenCalled()
    expect(result).toEqual({
      items: [
        {
          url: 'data:image/png;base64,aW1hZ2U=',
          name: 'image-1.png',
          revisedPrompt: 'A kite',
        },
      ],
      revisedPrompt: 'A kite',
    })
  })

  test('does not fall back when the task API rejects for another reason', async () => {
    const quota = httpError(403, {
      code: 'insufficient_user_quota',
      message: 'insufficient quota to start the image task',
    })
    const post = vi.spyOn(api, 'post').mockRejectedValue(quota)

    await expect(requestImages(params, 'generate')).rejects.toBe(quota)
    expect(post).toHaveBeenCalledOnce()
  })
})
