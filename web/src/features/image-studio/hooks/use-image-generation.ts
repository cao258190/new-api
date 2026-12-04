/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.
*/
import { useEffect, useRef, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { handleServerError } from '@/lib/handle-server-error'
import {
  getServerErrorMessage,
  translateServerText,
} from '@/lib/server-error-message'

import { requestImages, waitForImageTask, type ImageTaskItem } from '../api'
import { ImageTaskPollError } from '../lib/image-task-error'
import { getImageSessionTitle } from '../lib/session-title'
import { imageUrlToBlob, loadImageAsset, saveImageAsset } from '../storage'
import type {
  ImageStudioMessage,
  ImageStudioMode,
  ImageStudioParams,
  ImageStudioPendingMessage,
  ImageStudioPendingTask,
  ImageStudioSession,
} from '../types'
import type { ImageAttachments } from './use-image-attachments'

type ImageTaskOutcome =
  | { items: ImageTaskItem[]; revisedPrompt?: string }
  | { error: unknown }

type ImageGenerationArgs = {
  userId?: number
  params: ImageStudioParams
  sessions: ImageStudioSession[]
  selectedSession?: ImageStudioSession
  sessionsRef: RefObject<ImageStudioSession[]>
  replaceSession: (session: ImageStudioSession) => void
  persistSession: (session: ImageStudioSession) => Promise<void>
  attachments: ImageAttachments
}

/**
 * Queue image tasks, record their results in the session, and keep polling
 * tasks that a previous page load submitted.
 */
export function useImageGeneration(args: ImageGenerationArgs) {
  const { t } = useTranslation()
  const userId = args.userId
  const sessions = args.sessions
  const selectedSession = args.selectedSession
  const sessionsRef = args.sessionsRef
  const replaceSession = args.replaceSession
  const persistSession = args.persistSession
  const attachments = args.attachments
  const [isGenerating, setIsGenerating] = useState(false)
  const [pendingMessage, setPendingMessage] =
    useState<ImageStudioPendingMessage>()
  // Task IDs already being polled, so a resume never polls a task twice.
  const pollingTasks = useRef(new Set<string>())
  const resumeControllers = useRef(new Map<string, AbortController>())
  // Accepted tasks whose status could not be read. They stay in the session
  // and are polled again when the user checks again or the page reloads.
  const [stalledTasks, setStalledTasks] = useState<ReadonlySet<string>>(
    () => new Set()
  )

  /** Keep an accepted task whose status could not be read, for a later check. */
  const stallTask = (taskId: string) => {
    setStalledTasks((previous) => new Set(previous).add(taskId))
    toast.warning(t('Status check failed'), {
      description: t(
        'The task was accepted and may still finish. Check again to get its result.'
      ),
    })
  }

  /** Record a finished task in its session and clear the pending task. */
  const settleAttempt = async (
    sessionId: string,
    pendingTask: ImageStudioPendingTask,
    outcome: ImageTaskOutcome,
    draft?: ImageStudioSession['draft']
  ) => {
    if (!userId) return
    let finished: ImageStudioMessage
    if ('error' in outcome) {
      finished = {
        ...pendingTask.message,
        status: 'error',
        error: getServerErrorMessage(outcome.error, 'Generation failed'),
      }
    } else {
      const results: ImageStudioMessage['results'] = []
      for (const item of outcome.items) {
        const assetId = crypto.randomUUID()
        try {
          const blob = await imageUrlToBlob(item.url)
          await saveImageAsset(userId, {
            id: assetId,
            name: item.name,
            mimeType: blob.type,
            blob,
          })
          const objectUrl = URL.createObjectURL(blob)
          attachments.setAssetUrls((previous) => ({
            ...previous,
            [assetId]: objectUrl,
          }))
          results.push({ assetId, url: item.url, name: item.name })
        } catch {
          results.push({ url: item.url, name: item.name })
          toast.warning(t('This image could not be saved for offline use'))
        }
      }
      finished = {
        ...pendingTask.message,
        revisedPrompt: outcome.revisedPrompt,
        results,
      }
    }
    const latest = sessionsRef.current.find((item) => item.id === sessionId)
    // A deleted session or an attempt already recorded needs nothing more.
    if (!latest || latest.messages.some((item) => item.id === finished.id)) {
      return
    }
    const updated: ImageStudioSession = {
      ...latest,
      updatedAt: Date.now(),
      draft: draft ?? latest.draft,
      pendingTask:
        latest.pendingTask?.taskId === pendingTask.taskId
          ? undefined
          : latest.pendingTask,
      messages: [...latest.messages, finished],
    }
    replaceSession(updated)
    await persistSession(updated)
    if ('error' in outcome) {
      handleServerError(outcome.error, t('Generation failed'), {
        title: translateServerText(t, finished.error ?? 'Generation failed'),
      })
    }
  }

  const handleGenerate = async (
    retryMessage?: ImageStudioMessage,
    retryInput?: File,
    retryMask?: File
  ) => {
    if (!userId || !selectedSession) return
    const requestParams = retryMessage?.params ?? args.params
    const requestInput = retryMessage ? retryInput : attachments.inputImage
    const requestMode: ImageStudioMode = requestInput ? 'edit' : 'generate'
    let requestMask: File | undefined
    if (requestInput) requestMask = retryMessage ? retryMask : attachments.mask
    const prompt = requestParams.prompt.trim()
    if (!requestParams.model) {
      toast.error(t('No GPT Image models are available for this group'))
      return
    }
    if (!prompt) {
      toast.error(t('Enter a prompt before generating'))
      return
    }
    const requiresInputImage = retryMessage
      ? retryMessage.mode === 'edit'
      : Boolean(attachments.inputAssetId || attachments.inputPreview)
    if (requiresInputImage && !requestInput) {
      toast.error(t('Some local images could not be restored'))
      return
    }
    setIsGenerating(true)
    const pending: ImageStudioPendingMessage = {
      id: crypto.randomUUID(),
      prompt,
      createdAt: Date.now(),
      n: requestParams.n,
      size: requestParams.size,
    }
    if (requestInput) {
      pending.inputPreview = retryMessage?.inputAssetId
        ? attachments.assetUrls[retryMessage.inputAssetId]
        : attachments.inputPreview
    }
    if (requestMask) {
      pending.maskPreview = retryMessage?.maskAssetId
        ? attachments.assetUrls[retryMessage.maskAssetId]
        : attachments.maskPreview
    }
    setPendingMessage(pending)
    const startedSession: ImageStudioSession = {
      ...selectedSession,
      title:
        selectedSession.messages.length === 0 &&
        selectedSession.title === 'Untitled'
          ? getImageSessionTitle(prompt)
          : selectedSession.title,
      updatedAt: Date.now(),
    }
    replaceSession(startedSession)
    const baseMessage: ImageStudioMessage = {
      id: pending.id,
      prompt,
      mode: requestMode,
      params: requestParams,
      createdAt: pending.createdAt,
      status: 'complete',
      inputAssetId: retryMessage
        ? retryMessage.inputAssetId
        : attachments.inputAssetId,
      maskAssetId: retryMessage
        ? retryMessage.maskAssetId
        : attachments.maskAssetId,
      results: [],
    }
    const draft: ImageStudioSession['draft'] = {
      mode: requestMode,
      params: requestParams,
      inputAssetId: baseMessage.inputAssetId,
      maskAssetId: baseMessage.maskAssetId,
    }
    let submittedTaskId = ''
    try {
      const response = await requestImages(
        requestParams,
        requestMode,
        requestInput,
        requestMask,
        {
          // Save the task ID first so a reload can keep polling it.
          onSubmitted: (taskId) => {
            submittedTaskId = taskId
            pollingTasks.current.add(taskId)
            const latest =
              sessionsRef.current.find(
                (item) => item.id === startedSession.id
              ) ?? startedSession
            const updated: ImageStudioSession = {
              ...latest,
              pendingTask: { taskId, message: baseMessage },
            }
            replaceSession(updated)
            void persistSession(updated)
          },
        }
      )
      if (!response.items.length) {
        throw new Error(t('The image service returned no images'))
      }
      await settleAttempt(
        startedSession.id,
        { taskId: submittedTaskId, message: baseMessage },
        { items: response.items, revisedPrompt: response.revisedPrompt },
        draft
      )
    } catch (error) {
      // The task is saved in the session already; recording a failure would
      // drop it and invite a second, separately charged task.
      if (error instanceof ImageTaskPollError) {
        stallTask(error.taskId)
        return
      }
      await settleAttempt(
        startedSession.id,
        { taskId: submittedTaskId, message: baseMessage },
        { error },
        draft
      )
    } finally {
      if (submittedTaskId) pollingTasks.current.delete(submittedTaskId)
      setPendingMessage(undefined)
      setIsGenerating(false)
    }
  }

  const retry = async (message: ImageStudioMessage) => {
    if (!userId) return
    try {
      const input = message.inputAssetId
        ? await loadImageAsset(userId, message.inputAssetId)
        : undefined
      const maskAsset = message.maskAssetId
        ? await loadImageAsset(userId, message.maskAssetId)
        : undefined
      if (message.mode === 'edit' && !input?.blob) {
        toast.error(t('Upload a reference image for image-to-image mode'))
        return
      }
      if (message.maskAssetId && !maskAsset?.blob) {
        toast.error(t('Some local images could not be restored'))
        return
      }
      const inputFile = input?.blob
        ? new File([input.blob], input.name, { type: input.mimeType })
        : undefined
      const maskFile = maskAsset?.blob
        ? new File([maskAsset.blob], maskAsset.name, {
            type: maskAsset.mimeType,
          })
        : undefined
      await handleGenerate(message, inputFile, maskFile)
    } catch {
      toast.error(t('Some local images could not be restored'))
    }
  }

  const settleRef = useRef(settleAttempt)
  settleRef.current = settleAttempt
  const stallRef = useRef(stallTask)
  stallRef.current = stallTask

  // Keep polling tasks a previous page load submitted, in every session.
  useEffect(() => {
    if (!userId) return
    for (const session of sessions) {
      const pendingTask = session.pendingTask
      if (
        !pendingTask ||
        pollingTasks.current.has(pendingTask.taskId) ||
        stalledTasks.has(pendingTask.taskId)
      ) {
        continue
      }
      const taskId = pendingTask.taskId
      const controller = new AbortController()
      pollingTasks.current.add(taskId)
      resumeControllers.current.set(taskId, controller)
      void waitForImageTask(taskId, { signal: controller.signal })
        .then((task) =>
          settleRef.current(session.id, pendingTask, {
            items: task.items,
            revisedPrompt: task.revisedPrompt,
          })
        )
        .catch((error: unknown) => {
          if (controller.signal.aborted) return
          if (error instanceof ImageTaskPollError) {
            stallRef.current(taskId)
            return
          }
          return settleRef.current(session.id, pendingTask, { error })
        })
        .finally(() => {
          if (resumeControllers.current.get(taskId) !== controller) return
          resumeControllers.current.delete(taskId)
          pollingTasks.current.delete(taskId)
        })
    }
  }, [userId, sessions, stalledTasks])

  useEffect(() => {
    const controllers = resumeControllers.current
    const polling = pollingTasks.current
    return () => {
      controllers.forEach((controller, taskId) => {
        controller.abort()
        polling.delete(taskId)
      })
      controllers.clear()
    }
  }, [userId])

  const selectedTaskId = selectedSession?.pendingTask?.taskId
  const resumedTask = selectedSession?.pendingTask?.message
  let shownPending = pendingMessage
  if (!shownPending && resumedTask) {
    shownPending = {
      pollFailed: Boolean(selectedTaskId && stalledTasks.has(selectedTaskId)),
      id: resumedTask.id,
      prompt: resumedTask.prompt,
      createdAt: resumedTask.createdAt,
      n: resumedTask.params.n,
      size: resumedTask.params.size,
      inputPreview: resumedTask.inputAssetId
        ? attachments.assetUrls[resumedTask.inputAssetId]
        : undefined,
      maskPreview: resumedTask.maskAssetId
        ? attachments.assetUrls[resumedTask.maskAssetId]
        : undefined,
    }
  }

  return {
    isGenerating,
    isBusy: isGenerating || Boolean(selectedSession?.pendingTask),
    shownPending,
    handleGenerate,
    retry,
    /** Poll the selected session's stalled task again. */
    checkAgain: () => {
      if (!selectedTaskId) return
      setStalledTasks((previous) => {
        const next = new Set(previous)
        next.delete(selectedTaskId)
        return next
      })
    },
  }
}
