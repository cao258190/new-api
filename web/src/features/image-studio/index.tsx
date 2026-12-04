/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.
*/
import { Images } from 'lucide-react'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import {
  Conversation,
  ConversationContent,
  ConversationScrollButton,
} from '@/components/ai-elements/conversation'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { EmptyState } from '@/components/empty-state'
import { cn } from '@/lib/utils'
import { useAuthStore } from '@/stores/auth-store'

import { ExamplePrompts } from './components/example-prompts'
import { GenerationPanel } from './components/generation-panel'
import { ImageHistory } from './components/image-history'
import { ImageStudioSessionMenu } from './components/session-menu'
import { DEFAULT_IMAGE_PARAMS } from './constants'
import { useImageAttachments } from './hooks/use-image-attachments'
import { useImageGeneration } from './hooks/use-image-generation'
import { useImageOptions } from './hooks/use-image-options'
import { useImageSessions } from './hooks/use-image-sessions'
import { imageUrlToBlob, loadImageAsset } from './storage'
import type { ImageStudioMessage, ImageStudioParams } from './types'

const STUDIO_LANE =
  'mx-auto w-[calc(100%-1.5rem)] max-w-[58rem] md:w-[calc(100%-3.5rem)]'

/** Render the local multi-session GPT Image workspace. */
export function ImageStudio() {
  const { t } = useTranslation()
  const userId = useAuthStore((state) => state.auth.user?.id)
  const [params, setParams] = useState<ImageStudioParams>(DEFAULT_IMAGE_PARAMS)
  const [deleteTarget, setDeleteTarget] = useState<string>()
  const sessionMenuTrigger = useRef<HTMLButtonElement>(null)
  // Hook order keeps the effect order: sessions, options, attachments, tasks.
  const sessions = useImageSessions({ userId, setParams })
  const options = useImageOptions({ userId, params, setParams })
  const attachments = useImageAttachments({
    userId,
    selectedId: sessions.selectedId,
    selectedSession: sessions.selectedSession,
    params,
    setParams,
    setSessions: sessions.setSessions,
  })
  const generation = useImageGeneration({
    userId,
    params,
    sessions: sessions.sessions,
    selectedSession: sessions.selectedSession,
    sessionsRef: sessions.sessionsRef,
    replaceSession: sessions.replaceSession,
    persistSession: sessions.persistSession,
    attachments,
  })
  const selectedSession = sessions.selectedSession

  const updateParams = <K extends keyof ImageStudioParams>(
    key: K,
    value: ImageStudioParams[K]
  ) => {
    setParams((previous) => ({ ...previous, [key]: value }))
  }

  const handleNewSession = () => {
    attachments.clearSessionImages()
    sessions.createAndSelectSession()
    setParams((previous) => ({
      ...DEFAULT_IMAGE_PARAMS,
      group: previous.group,
      model: previous.model,
    }))
  }

  const handleDelete = async () => {
    if (!deleteTarget) return
    const deletingSelected = deleteTarget === sessions.selectedId
    if (!(await sessions.deleteSession(deleteTarget))) return
    if (deletingSelected) attachments.clearSessionImages()
    setDeleteTarget(undefined)
  }

  const download = async (url: string, name: string) => {
    try {
      const blob = await imageUrlToBlob(url)
      const objectUrl = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = objectUrl
      anchor.download = name
      anchor.click()
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000)
    } catch {
      window.open(url, '_blank', 'noopener,noreferrer')
    }
  }

  /** Make a generated image the reference of the next request. */
  const applyAsReference = async (url: string, name: string) => {
    try {
      const blob = await imageUrlToBlob(url)
      const file = new File([blob], name, { type: blob.type || 'image/png' })
      await attachments.setUploadedFile(file, 'input')
    } catch {
      toast.error(t('This image could not be used as a reference'))
    }
  }

  /** Copy a batch's prompt, parameters, and reference image into the draft. */
  const reuseSettings = async (message: ImageStudioMessage) => {
    setParams(message.params)
    if (!message.inputAssetId) {
      if (attachments.inputPreview) attachments.removeUploadedFile('input')
      return
    }
    if (!userId) return
    try {
      const asset = await loadImageAsset(userId, message.inputAssetId)
      if (!asset?.blob) throw new Error('missing reference image')
      const file = new File([asset.blob], asset.name, { type: asset.mimeType })
      await attachments.setUploadedFile(file, 'input')
    } catch {
      toast.warning(t('Some local images could not be restored'))
    }
  }

  if (!userId) {
    return <EmptyState title={t('Please sign in to use Image Studio')} />
  }

  return (
    <section
      aria-label={t('Image Studio')}
      className='flex min-h-0 min-w-0 flex-1 flex-col'
    >
      <header className='shrink-0 border-b'>
        <div className={cn(STUDIO_LANE, 'flex min-h-12 items-center')}>
          <ImageStudioSessionMenu
            disabled={
              generation.isGenerating ||
              attachments.isSavingAttachment ||
              !selectedSession
            }
            onCreate={handleNewSession}
            onDelete={setDeleteTarget}
            onRename={sessions.renameSession}
            onSelect={(session) => {
              if (session.id === sessions.selectedId) return
              attachments.clearSessionImages()
              sessions.setSelectedId(session.id)
            }}
            selectedId={sessions.selectedId}
            sessions={sessions.sessions}
            triggerRef={sessionMenuTrigger}
          />
        </div>
      </header>
      {selectedSession?.messages.length || generation.shownPending ? (
        <Conversation key={sessions.selectedId}>
          <ConversationContent className={cn(STUDIO_LANE, 'px-0 py-4 md:py-5')}>
            <ImageHistory
              assetUrls={attachments.assetUrls}
              isGenerating={generation.isBusy}
              messages={selectedSession?.messages ?? []}
              pendingMessage={generation.shownPending}
              onDownload={(url, name) => void download(url, name)}
              onCheckAgain={generation.checkAgain}
              onRetry={generation.retry}
              onReuse={(message) => void reuseSettings(message)}
              onUseAsReference={(url, name) => void applyAsReference(url, name)}
            />
          </ConversationContent>
          <ConversationScrollButton aria-label={t('Scroll to bottom')} />
        </Conversation>
      ) : (
        <div className='flex min-h-0 flex-1 items-center justify-center'>
          <EmptyState
            action={
              <ExamplePrompts
                disabled={!selectedSession || generation.isBusy}
                onSelect={(prompt) => updateParams('prompt', prompt)}
              />
            }
            className='min-h-0 border-0'
            description={t(
              'Describe an image, or drop a reference image onto the prompt to edit it'
            )}
            icon={Images}
            title={t('Start a new image')}
          />
        </div>
      )}
      <div className={cn(STUDIO_LANE, 'shrink-0 pt-2 pb-3 md:pb-5')}>
        <GenerationPanel
          groups={options.groups}
          inputPreview={attachments.inputPreview}
          isGenerating={generation.isBusy}
          isOptionsLoading={options.isLoading}
          isSessionReady={
            Boolean(selectedSession) &&
            !attachments.isRestoringAttachments &&
            !attachments.isSavingAttachment
          }
          maskPreview={attachments.maskPreview}
          models={options.models}
          onGenerate={() => void generation.handleGenerate()}
          onInputImageChange={(file) =>
            attachments.setUploadedFile(file, 'input')
          }
          onMaskChange={(file) => attachments.setUploadedFile(file, 'mask')}
          onParamChange={updateParams}
          onRemoveInput={() => attachments.removeUploadedFile('input')}
          onRemoveMask={() => attachments.removeUploadedFile('mask')}
          params={params}
        />
      </div>
      <ConfirmDialog
        confirmText={t('Delete')}
        destructive
        desc={t('Delete this local session and its history?')}
        finalFocus={sessionMenuTrigger}
        handleConfirm={() => void handleDelete()}
        onOpenChange={(open) => !open && setDeleteTarget(undefined)}
        open={Boolean(deleteTarget)}
        title={t('Delete session')}
      />
    </section>
  )
}
