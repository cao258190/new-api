/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.
*/
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import i18next from 'i18next'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import zh from '@/i18n/locales/zh.json'
import { useAuthStore } from '@/stores/auth-store'

import { getImageGroups, getImageModels, requestImages } from '../api'
import { ImageStudio } from '../index'
import {
  imageUrlToBlob,
  loadImageAsset,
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

const currentParams: ImageStudioParams = {
  model: 'gpt-image-1',
  group: 'default',
  prompt: 'Current draft prompt',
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

const retryParams: ImageStudioParams = {
  ...currentParams,
  prompt: 'Previous failed prompt',
}

const currentAsset: Blob = new Blob(['current image'], { type: 'image/png' })
const retryAsset: Blob = new Blob(['previous image'], { type: 'image/png' })
const currentAssetId = 'current-draft-image'
const retryAssetId = 'previous-attempt-image'

const session: ImageStudioSession = {
  id: 'session-1',
  title: 'Retry behavior',
  createdAt: 1,
  updatedAt: 1,
  draft: {
    mode: 'edit',
    params: currentParams,
    inputAssetId: currentAssetId,
  },
  messages: [
    {
      id: 'failed-attempt',
      prompt: retryParams.prompt,
      mode: 'edit',
      params: retryParams,
      createdAt: 2,
      status: 'error',
      error: 'The previous request failed',
      inputAssetId: retryAssetId,
      results: [],
    },
  ],
}

describe('image studio retry', () => {
  let client: QueryClient

  beforeEach(() => {
    client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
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
    vi.mocked(loadImageAsset).mockImplementation(async (_userId, id) => {
      const blob = id === currentAssetId ? currentAsset : retryAsset
      return {
        id,
        name: id === currentAssetId ? 'current.png' : 'retry.png',
        mimeType: 'image/png',
        blob,
      }
    })
    vi.mocked(saveImageAsset).mockResolvedValue('saved-asset')
    vi.mocked(saveImageSession).mockResolvedValue('saved-session')
    vi.mocked(imageUrlToBlob).mockResolvedValue(
      new Blob(['generated image'], { type: 'image/png' })
    )
    vi.mocked(requestImages)
      .mockRejectedValueOnce(new Error('Retry failed'))
      .mockResolvedValueOnce({
        taskId: 'retry-task',
        revisedPrompt: undefined,
        items: [
          {
            url: 'https://example.test/generated.png',
            name: 'generated.png',
            revisedPrompt: undefined,
          },
        ],
      })
    vi.spyOn(URL, 'createObjectURL').mockImplementation(
      () => `blob:image-studio-${crypto.randomUUID()}`
    )
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
  })

  afterEach(async () => {
    cleanup()
    client.clear()
    useAuthStore.setState(useAuthStore.getInitialState(), true)
    vi.restoreAllMocks()
    await i18next.changeLanguage('en')
    i18next.removeResourceBundle('zhCN', 'translation')
  })

  it('opens the conversation without a workspace heading or introductory text', async () => {
    render(
      <QueryClientProvider client={client}>
        <ImageStudio />
      </QueryClientProvider>
    )

    expect(
      await screen.findByRole('button', { name: 'Generate' })
    ).toBeVisible()
    expect(
      screen.queryByRole('heading', { level: 1, name: 'Image Studio' })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByText('Create and edit images with GPT Image models')
    ).not.toBeInTheDocument()
  })

  it('shows a quota rejection in Chinese while keeping the original error in local history', async () => {
    const original =
      'Daily free image quota is insufficient (request id: studio-quota-test)'
    const translated = '今日免费生图额度不足 (请求 ID: studio-quota-test)'
    const notify = vi.spyOn(toast, 'error').mockReturnValue('quota-error')
    vi.mocked(requestImages)
      .mockReset()
      .mockRejectedValueOnce(new Error(original))
    i18next.addResourceBundle('zhCN', 'translation', zh.translation, true, true)
    await i18next.changeLanguage('zhCN')
    const user = userEvent.setup()
    render(
      <QueryClientProvider client={client}>
        <ImageStudio />
      </QueryClientProvider>
    )

    await user.click(
      await screen.findByRole('button', { name: i18next.t('Generate') })
    )

    expect(await screen.findByText(translated)).toBeVisible()
    expect(notify).toHaveBeenCalledWith(translated)
    expect(
      vi.mocked(saveImageSession).mock.calls.at(-1)?.[1].messages.at(-1)?.error
    ).toBe(original)
  })

  it('keeps the current draft image for a new edit after retrying a historical message', async () => {
    const user = userEvent.setup()
    render(
      <QueryClientProvider client={client}>
        <ImageStudio />
      </QueryClientProvider>
    )

    const uploadButton = await screen.findByRole('button', {
      name: 'Upload reference image',
    })
    const uploadArea = uploadButton.parentElement
    if (!uploadArea) {
      throw new Error('Reference image upload area was not rendered')
    }
    const referenceImage = await within(uploadArea).findByRole('img', {
      name: 'Reference image',
    })
    const currentPreview = referenceImage.getAttribute('src')
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(requestImages).toHaveBeenCalledTimes(1))
    expect(requestImages).toHaveBeenNthCalledWith(
      1,
      retryParams,
      'edit',
      expect.objectContaining({ name: 'retry.png' }),
      undefined,
      expect.objectContaining({ onSubmitted: expect.any(Function) })
    )

    await user.click(await screen.findByRole('button', { name: 'Generate' }))
    await waitFor(() => expect(requestImages).toHaveBeenCalledTimes(2))
    expect(requestImages).toHaveBeenNthCalledWith(
      2,
      currentParams,
      'edit',
      expect.objectContaining({ name: 'current.png' }),
      undefined,
      expect.objectContaining({ onSubmitted: expect.any(Function) })
    )
    expect(
      within(uploadArea).getByRole('img', { name: 'Reference image' })
    ).toHaveAttribute('src', currentPreview)
  })

  it('keeps an explicitly cleared draft image removed after session restore', async () => {
    const user = userEvent.setup()
    const sessionWithoutDraftImage: ImageStudioSession = {
      ...session,
      draft: {
        mode: 'edit',
        params: currentParams,
        inputAssetId: undefined,
      },
    }
    vi.mocked(loadImageSessions).mockResolvedValue([sessionWithoutDraftImage])

    render(
      <QueryClientProvider client={client}>
        <ImageStudio />
      </QueryClientProvider>
    )

    const uploadButton = await screen.findByRole('button', {
      name: 'Upload reference image',
    })
    const uploadArea = uploadButton.parentElement
    if (!uploadArea) {
      throw new Error('Reference image upload area was not rendered')
    }
    await waitFor(() =>
      expect(
        within(uploadArea).queryByRole('img', { name: 'Reference image' })
      ).not.toBeInTheDocument()
    )

    await user.click(screen.getByRole('button', { name: 'Generate' }))

    await waitFor(() => expect(requestImages).toHaveBeenCalledOnce())
    expect(requestImages).toHaveBeenCalledWith(
      currentParams,
      'generate',
      undefined,
      undefined,
      expect.objectContaining({ onSubmitted: expect.any(Function) })
    )
  })
})
