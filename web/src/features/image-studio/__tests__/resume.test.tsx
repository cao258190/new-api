/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.
*/
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useAuthStore } from '@/stores/auth-store'

import { getImageGroups, getImageModels, waitForImageTask } from '../api'
import { ImageStudio } from '../index'
import { ImageTaskPollError } from '../lib/image-task-error'
import {
  imageUrlToBlob,
  loadImageSessions,
  saveImageAsset,
  saveImageSession,
} from '../storage'
import type { ImageStudioParams, ImageStudioSession } from '../types'

vi.mock('../api', () => ({
  getImageGroups: vi.fn(),
  getImageModels: vi.fn(),
  requestImages: vi.fn(),
  waitForImageTask: vi.fn(),
}))

vi.mock('../storage', () => ({
  deleteImageAsset: vi.fn(),
  deleteImageSession: vi.fn(),
  deleteSessionAssets: vi.fn(),
  imageUrlToBlob: vi.fn(),
  loadImageAsset: vi.fn(),
  loadImageSessions: vi.fn(),
  saveImageAsset: vi.fn(),
  saveImageSession: vi.fn(),
}))

const params: ImageStudioParams = {
  model: 'gpt-image-1',
  group: 'default',
  prompt: 'A resumed kite',
  n: 1,
  size: '1024x1024',
  quality: 'auto',
  background: '',
  output_format: 'png',
  output_compression: '',
  moderation: '',
  input_fidelity: '',
  watermark: false,
}

const session: ImageStudioSession = {
  id: 'session-resume',
  title: 'Resume behavior',
  createdAt: 1,
  updatedAt: 1,
  messages: [],
  pendingTask: {
    taskId: 'task-resume',
    message: {
      id: 'resumed-attempt',
      prompt: params.prompt,
      mode: 'generate',
      params,
      createdAt: 2,
      status: 'complete',
      results: [],
    },
  },
}

function renderStudio(client: QueryClient) {
  render(
    <QueryClientProvider client={client}>
      <ImageStudio />
    </QueryClientProvider>
  )
}

describe('image studio task resume', () => {
  let client: QueryClient

  beforeEach(() => {
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    useAuthStore.getState().auth.setUser({
      id: 42,
      username: 'image-studio-user',
      role: 1,
    })
    vi.mocked(getImageGroups).mockResolvedValue([
      { label: 'default', value: 'default', ratio: 1 },
    ])
    vi.mocked(getImageModels).mockResolvedValue([
      { label: 'gpt-image-1', value: 'gpt-image-1' },
    ])
    vi.mocked(loadImageSessions).mockResolvedValue([session])
    vi.mocked(saveImageAsset).mockResolvedValue('saved-asset')
    vi.mocked(saveImageSession).mockResolvedValue('saved-session')
    vi.mocked(imageUrlToBlob).mockResolvedValue(
      new Blob(['generated image'], { type: 'image/png' })
    )
    vi.spyOn(URL, 'createObjectURL').mockImplementation(
      () => `blob:image-studio-${crypto.randomUUID()}`
    )
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
  })

  afterEach(() => {
    cleanup()
    client.clear()
    useAuthStore.setState(useAuthStore.getInitialState(), true)
    vi.restoreAllMocks()
  })

  it('shows a reloaded unfinished task as generating and blocks a new generation', async () => {
    vi.mocked(waitForImageTask).mockReturnValue(new Promise(() => undefined))

    renderStudio(client)

    expect(
      await screen.findByRole('button', { name: 'Generating...' })
    ).toBeDisabled()
    expect(waitForImageTask).toHaveBeenCalledOnce()
    expect(waitForImageTask).toHaveBeenCalledWith('task-resume', {
      signal: expect.any(AbortSignal),
    })
  })

  it('records the results of a reloaded task and clears it from the session', async () => {
    vi.mocked(waitForImageTask).mockResolvedValue({
      id: 'task-resume',
      status: 'completed',
      items: [
        { url: '/v1/images/tasks/task-resume/content/0', name: 'image-1.png' },
      ],
    })

    renderStudio(client)

    await waitFor(() => {
      const saved = vi
        .mocked(saveImageSession)
        .mock.calls.map((call) => call[1])
        .find((item) => item.messages.some((m) => m.id === 'resumed-attempt'))
      expect(saved?.pendingTask).toBeUndefined()
      expect(saved?.messages.at(-1)?.results).toHaveLength(1)
    })
    expect(
      await screen.findByRole('button', { name: 'Generate' })
    ).toBeEnabled()
    expect(waitForImageTask).toHaveBeenCalledOnce()
  })

  it('records a failed reloaded task as a retryable error', async () => {
    vi.mocked(waitForImageTask).mockRejectedValue(
      new Error('Upstream request failed')
    )

    renderStudio(client)

    expect(await screen.findByRole('button', { name: 'Retry' })).toBeVisible()
    const saved = vi
      .mocked(saveImageSession)
      .mock.calls.map((call) => call[1])
      .find((item) => item.messages.some((m) => m.id === 'resumed-attempt'))
    expect(saved?.pendingTask).toBeUndefined()
    expect(saved?.messages.at(-1)).toMatchObject({
      status: 'error',
      error: 'Upstream request failed',
    })
  })

  it('keeps a task whose status cannot be read and checks it again on request', async () => {
    vi.mocked(waitForImageTask)
      .mockRejectedValueOnce(
        new ImageTaskPollError('task-resume', new Error('Network Error'))
      )
      .mockResolvedValueOnce({
        id: 'task-resume',
        status: 'completed',
        items: [
          {
            url: '/v1/images/tasks/task-resume/content/0',
            name: 'image-1.png',
          },
        ],
      })
    const user = userEvent.setup()

    renderStudio(client)

    const checkAgain = await screen.findByRole('button', {
      name: 'Check again',
    })
    expect(screen.getByText('Status check failed')).toBeVisible()
    expect(
      screen.queryByRole('button', { name: 'Retry' })
    ).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Generating...' })).toBeDisabled()
    // The task stays in the session: nothing was recorded or cleared.
    expect(
      vi
        .mocked(saveImageSession)
        .mock.calls.some((call) =>
          call[1].messages.some((m) => m.id === 'resumed-attempt')
        )
    ).toBe(false)

    await user.click(checkAgain)

    await waitFor(() => {
      const saved = vi
        .mocked(saveImageSession)
        .mock.calls.map((call) => call[1])
        .find((item) => item.messages.some((m) => m.id === 'resumed-attempt'))
      expect(saved?.pendingTask).toBeUndefined()
      expect(saved?.messages.at(-1)?.results).toHaveLength(1)
    })
    expect(waitForImageTask).toHaveBeenCalledTimes(2)
  })
})
