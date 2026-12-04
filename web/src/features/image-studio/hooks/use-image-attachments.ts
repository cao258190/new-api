/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.
*/
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { DEFAULT_IMAGE_PARAMS } from '../constants'
import {
  deleteImageAsset,
  loadImageAsset,
  saveImageAsset,
  saveImageSession,
} from '../storage'
import type {
  ImageStudioMode,
  ImageStudioParams,
  ImageStudioSession,
} from '../types'

type ImageAttachmentsArgs = {
  userId?: number
  selectedId: string
  selectedSession?: ImageStudioSession
  params: ImageStudioParams
  setParams: Dispatch<SetStateAction<ImageStudioParams>>
  setSessions: Dispatch<SetStateAction<ImageStudioSession[]>>
}

/** The reference image, mask, and stored images of the selected session. */
export type ImageAttachments = ReturnType<typeof useImageAttachments>

/**
 * Restore the selected session's reference image, mask, and stored images,
 * keep its draft saved, and manage newly uploaded inputs.
 */
export function useImageAttachments(args: ImageAttachmentsArgs) {
  const { t } = useTranslation()
  const translateRef = useRef(t)
  translateRef.current = t
  const userId = args.userId
  const selectedId = args.selectedId
  const selectedSession = args.selectedSession
  const params = args.params
  const setParams = args.setParams
  const setSessions = args.setSessions
  const [inputImage, setInputImage] = useState<File>()
  const [mask, setMask] = useState<File>()
  const [inputAssetId, setInputAssetId] = useState<string>()
  const [maskAssetId, setMaskAssetId] = useState<string>()
  const [inputPreview, setInputPreview] = useState('')
  const [maskPreview, setMaskPreview] = useState('')
  const [isSavingAttachment, setIsSavingAttachment] = useState(false)
  const [assetUrls, setAssetUrls] = useState<Record<string, string>>({})
  const draftTimer = useRef<number | null>(null)
  const inputPreviewRef = useRef(inputPreview)
  const maskPreviewRef = useRef(maskPreview)
  const assetUrlsRef = useRef(assetUrls)
  const selectedSessionRef = useRef(selectedSession)
  inputPreviewRef.current = inputPreview
  maskPreviewRef.current = maskPreview
  assetUrlsRef.current = assetUrls
  selectedSessionRef.current = selectedSession

  /** Release browser object URLs and input files before changing local sessions. */
  const clearSessionImages = useCallback(() => {
    if (inputPreviewRef.current) URL.revokeObjectURL(inputPreviewRef.current)
    if (maskPreviewRef.current) URL.revokeObjectURL(maskPreviewRef.current)
    Object.values(assetUrlsRef.current).forEach((url) =>
      URL.revokeObjectURL(url)
    )
    inputPreviewRef.current = ''
    maskPreviewRef.current = ''
    assetUrlsRef.current = {}
    setInputImage(undefined)
    setMask(undefined)
    setInputAssetId(undefined)
    setMaskAssetId(undefined)
    setInputPreview('')
    setMaskPreview('')
    setAssetUrls({})
    setIsSavingAttachment(false)
  }, [])

  const mode: ImageStudioMode =
    inputImage || inputAssetId || inputPreview ? 'edit' : 'generate'
  const expectedInputAssetId = selectedSession?.draft
    ? selectedSession.draft.inputAssetId
    : selectedSession?.messages.at(-1)?.inputAssetId
  const expectedMaskAssetId = selectedSession?.draft
    ? selectedSession.draft.maskAssetId
    : selectedSession?.messages.at(-1)?.maskAssetId
  const isRestoringAttachments =
    Boolean(
      expectedInputAssetId &&
      (!inputImage || inputAssetId !== expectedInputAssetId)
    ) ||
    Boolean(
      expectedMaskAssetId && (!mask || maskAssetId !== expectedMaskAssetId)
    )

  // A different user never sees the previous user's images.
  useEffect(() => {
    clearSessionImages()
  }, [clearSessionImages, userId])

  useEffect(() => {
    if (!userId) return
    let cancelled = false
    const createdUrls: string[] = []
    const sessionToRestore = selectedSessionRef.current
    if (!sessionToRestore) return
    clearSessionImages()
    const assetIds = new Set(
      sessionToRestore.messages.flatMap((message) => [
        ...message.results.flatMap((result) =>
          result.assetId ? [result.assetId] : []
        ),
        ...(message.inputAssetId ? [message.inputAssetId] : []),
        ...(message.maskAssetId ? [message.maskAssetId] : []),
      ])
    )
    Promise.all(
      Array.from(assetIds, async (assetId) => {
        const asset = await loadImageAsset(userId, assetId)
        if (!asset?.blob) return null
        const url = URL.createObjectURL(asset.blob)
        createdUrls.push(url)
        return [assetId, url] as const
      })
    )
      .then((entries) => {
        if (cancelled) {
          createdUrls.forEach((url) => URL.revokeObjectURL(url))
          return
        }
        setAssetUrls((previous) => {
          const next = { ...previous }
          entries.forEach((entry) => {
            if (entry) next[entry[0]] = entry[1]
          })
          return next
        })
      })
      .catch(() =>
        toast.warning(
          translateRef.current('Some local images could not be restored')
        )
      )

    const latestMessage = sessionToRestore.messages.at(-1)
    const draft = sessionToRestore.draft
    const restoredParams = draft?.params ?? latestMessage?.params
    const restoredInputId = draft
      ? draft.inputAssetId
      : latestMessage?.inputAssetId
    const restoredMaskId = draft
      ? draft.maskAssetId
      : latestMessage?.maskAssetId
    if (restoredParams) {
      setParams(restoredParams)
      setInputAssetId(restoredInputId)
      setMaskAssetId(restoredMaskId)
      setInputImage(undefined)
      setMask(undefined)
      setInputPreview('')
      setMaskPreview('')
      const restoreInput = async (
        assetId: string | undefined,
        setFile: (file?: File) => void,
        setPreview: (preview: string) => void
      ): Promise<boolean> => {
        if (!assetId) return true
        const asset = await loadImageAsset(userId, assetId)
        if (cancelled || !asset?.blob) return false
        const url = URL.createObjectURL(asset.blob)
        createdUrls.push(url)
        setFile(new File([asset.blob], asset.name, { type: asset.mimeType }))
        setPreview(url)
        return true
      }
      void Promise.all([
        restoreInput(restoredInputId, setInputImage, setInputPreview).catch(
          () => false
        ),
        restoreInput(restoredMaskId, setMask, setMaskPreview).catch(
          () => false
        ),
      ]).then(([inputRestored, maskRestored]) => {
        if (cancelled) return
        const usableMaskRestored = inputRestored && maskRestored
        if (!inputRestored) setInputAssetId(undefined)
        if (!usableMaskRestored) {
          setMask(undefined)
          setMaskAssetId(undefined)
          setMaskPreview('')
        }
        if (!inputRestored || !maskRestored) {
          const updatedSession: ImageStudioSession = {
            ...sessionToRestore,
            draft: {
              mode: inputRestored ? 'edit' : 'generate',
              params: restoredParams,
              inputAssetId: inputRestored ? restoredInputId : undefined,
              maskAssetId: usableMaskRestored ? restoredMaskId : undefined,
            },
          }
          setSessions((previous) =>
            previous.map((session) =>
              session.id === updatedSession.id ? updatedSession : session
            )
          )
          void saveImageSession(userId, updatedSession).catch(() =>
            toast.error(
              translateRef.current('Image history could not be saved locally')
            )
          )
          toast.warning(
            translateRef.current('Some local images could not be restored')
          )
        }
      })
    } else {
      setParams((previous) => ({
        ...DEFAULT_IMAGE_PARAMS,
        group: previous.group,
        model: previous.model,
      }))
      setInputImage(undefined)
      setMask(undefined)
      setInputAssetId(undefined)
      setMaskAssetId(undefined)
      setInputPreview('')
      setMaskPreview('')
    }

    return () => {
      cancelled = true
      createdUrls.forEach((url) => URL.revokeObjectURL(url))
    }
  }, [clearSessionImages, selectedId, setParams, setSessions, userId])

  useEffect(
    () => () => {
      if (inputPreviewRef.current) URL.revokeObjectURL(inputPreviewRef.current)
      if (maskPreviewRef.current) URL.revokeObjectURL(maskPreviewRef.current)
      Object.values(assetUrlsRef.current).forEach((url) =>
        URL.revokeObjectURL(url)
      )
    },
    []
  )

  useEffect(() => {
    if (!userId || !selectedSession) return
    if (draftTimer.current !== null) window.clearTimeout(draftTimer.current)
    const updated = {
      ...selectedSession,
      draft: { mode, params, inputAssetId, maskAssetId },
    }
    const draftIsCurrent =
      selectedSession.draft?.mode === mode &&
      selectedSession.draft.params === params &&
      selectedSession.draft.inputAssetId === inputAssetId &&
      selectedSession.draft.maskAssetId === maskAssetId
    if (!draftIsCurrent) {
      setSessions((previous) =>
        previous.map((session) =>
          session.id === updated.id ? updated : session
        )
      )
    }
    draftTimer.current = window.setTimeout(() => {
      draftTimer.current = null
      void saveImageSession(userId, updated).catch(() =>
        toast.error(t('Image history could not be saved locally'))
      )
    }, 300)
    return () => {
      if (draftTimer.current !== null) {
        window.clearTimeout(draftTimer.current)
        draftTimer.current = null
      }
    }
  }, [
    inputAssetId,
    maskAssetId,
    mode,
    params,
    selectedId,
    selectedSession,
    setSessions,
    t,
    userId,
  ])

  const setUploadedFile = async (
    file: File | undefined,
    kind: 'input' | 'mask'
  ) => {
    if (!file) return
    if (!userId || !selectedSession) return
    if (file.size > 50 * 1024 * 1024) {
      toast.error(t('Images must be smaller than 50 MB'))
      return
    }
    if (
      !['image/png', 'image/jpeg', 'image/webp'].includes(file.type) ||
      (kind === 'mask' && file.type !== 'image/png')
    ) {
      toast.error(
        kind === 'mask'
          ? t('Mask images must be PNG files')
          : t('Images must be PNG, JPEG, or WebP files')
      )
      return
    }
    setIsSavingAttachment(true)
    const preview = URL.createObjectURL(file)
    const previousAssetIds =
      kind === 'input' ? [inputAssetId, maskAssetId] : [maskAssetId]
    const assetId = crypto.randomUUID()
    if (kind === 'input') {
      const previousImageUsedInHistory = Boolean(
        inputAssetId &&
        selectedSession.messages.some(
          (message) =>
            message.inputAssetId === inputAssetId ||
            message.maskAssetId === inputAssetId
        )
      )
      const previousMaskUsedInHistory = Boolean(
        maskAssetId &&
        selectedSession.messages.some(
          (message) =>
            message.inputAssetId === maskAssetId ||
            message.maskAssetId === maskAssetId
        )
      )
      if (inputPreviewRef.current && !previousImageUsedInHistory) {
        URL.revokeObjectURL(inputPreviewRef.current)
      }
      if (maskPreviewRef.current && !previousMaskUsedInHistory) {
        URL.revokeObjectURL(maskPreviewRef.current)
      }
      inputPreviewRef.current = preview
      maskPreviewRef.current = ''
      setInputImage(file)
      setMask(undefined)
      setInputPreview(preview)
      setMaskPreview('')
      setInputAssetId(assetId)
      setMaskAssetId(undefined)
    } else {
      const previousMaskUsedInHistory = Boolean(
        maskAssetId &&
        selectedSession.messages.some(
          (message) =>
            message.inputAssetId === maskAssetId ||
            message.maskAssetId === maskAssetId
        )
      )
      if (maskPreviewRef.current && !previousMaskUsedInHistory) {
        URL.revokeObjectURL(maskPreviewRef.current)
      }
      maskPreviewRef.current = preview
      setMask(file)
      setMaskPreview(preview)
      setMaskAssetId(assetId)
    }
    try {
      await saveImageAsset(userId, {
        id: assetId,
        name: file.name,
        mimeType: file.type,
        blob: file,
      })
    } catch {
      toast.warning(t('This image could not be saved for offline use'))
      URL.revokeObjectURL(preview)
      if (kind === 'input') {
        inputPreviewRef.current = ''
        setInputImage(undefined)
        setInputPreview('')
        setInputAssetId(undefined)
      } else {
        maskPreviewRef.current = ''
        setMask(undefined)
        setMaskPreview('')
        setMaskAssetId(undefined)
      }
      setIsSavingAttachment(false)
      return
    }
    setAssetUrls((previous) => ({ ...previous, [assetId]: preview }))
    const updated: ImageStudioSession = {
      ...selectedSession,
      draft: {
        mode: kind === 'input' ? 'edit' : mode,
        params,
        inputAssetId: kind === 'input' ? assetId : inputAssetId,
        maskAssetId: kind === 'input' ? undefined : assetId,
      },
    }
    setSessions((previous) =>
      previous.map((session) => (session.id === updated.id ? updated : session))
    )
    try {
      await saveImageSession(userId, updated)
    } catch {
      toast.error(t('Image history could not be saved locally'))
      setIsSavingAttachment(false)
      return
    }
    for (const previousAssetId of previousAssetIds) {
      if (!previousAssetId) continue
      const isUsedByHistory = selectedSession.messages.some(
        (message) =>
          message.inputAssetId === previousAssetId ||
          message.maskAssetId === previousAssetId
      )
      if (!isUsedByHistory) {
        await deleteImageAsset(userId, previousAssetId).catch(() => undefined)
        const previousUrl = assetUrlsRef.current[previousAssetId]
        if (previousUrl) URL.revokeObjectURL(previousUrl)
        setAssetUrls((previous) => {
          const next = { ...previous }
          delete next[previousAssetId]
          return next
        })
      }
    }
    setIsSavingAttachment(false)
  }

  const removeUploadedFile = (kind: 'input' | 'mask') => {
    if (!selectedSession || !userId) return
    const removedAssetIds =
      kind === 'input' ? [inputAssetId, maskAssetId] : [maskAssetId]
    if (kind === 'input') {
      inputPreviewRef.current = ''
      maskPreviewRef.current = ''
      setInputImage(undefined)
      setMask(undefined)
      setInputPreview('')
      setMaskPreview('')
      setInputAssetId(undefined)
      setMaskAssetId(undefined)
    } else {
      maskPreviewRef.current = ''
      setMask(undefined)
      setMaskPreview('')
      setMaskAssetId(undefined)
    }
    const nextInputAssetId = kind === 'input' ? undefined : inputAssetId
    const nextMaskAssetId: string | undefined = undefined
    const updated: ImageStudioSession = {
      ...selectedSession,
      draft: {
        mode: nextInputAssetId ? 'edit' : 'generate',
        params,
        inputAssetId: nextInputAssetId,
        maskAssetId: nextMaskAssetId,
      },
    }
    setSessions((previous) =>
      previous.map((session) => (session.id === updated.id ? updated : session))
    )
    void saveImageSession(userId, updated)
      .then(async () => {
        for (const assetId of removedAssetIds) {
          if (!assetId) continue
          const usedByHistory = selectedSession.messages.some(
            (message) =>
              message.inputAssetId === assetId ||
              message.maskAssetId === assetId
          )
          if (!usedByHistory) {
            await deleteImageAsset(userId, assetId)
            const url = assetUrlsRef.current[assetId]
            if (url) URL.revokeObjectURL(url)
            setAssetUrls((previous) => {
              const next = { ...previous }
              delete next[assetId]
              return next
            })
          }
        }
      })
      .catch(() => toast.error(t('Image history could not be saved locally')))
  }

  return {
    inputImage,
    mask,
    inputAssetId,
    maskAssetId,
    inputPreview,
    maskPreview,
    assetUrls,
    setAssetUrls,
    mode,
    isSavingAttachment,
    isRestoringAttachments,
    clearSessionImages,
    setUploadedFile,
    removeUploadedFile,
  }
}
