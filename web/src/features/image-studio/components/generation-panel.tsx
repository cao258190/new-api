/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.
*/
import { ImagePlus, Loader2, Sparkles } from 'lucide-react'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ModelGroupSelector } from '@/components/model-group-selector'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Kbd } from '@/components/ui/kbd'
import { Textarea } from '@/components/ui/textarea'

import type {
  ImageStudioGroupOption,
  ImageStudioModelOption,
  ImageStudioParams,
} from '../types'
import { ImageUpload } from './generation-panel-controls'
import { ImageSettingsDialog } from './image-settings-dialog'
import { QuickImageOptions } from './quick-image-options'

type GenerationPanelProps = {
  params: ImageStudioParams
  groups: ImageStudioGroupOption[]
  models: ImageStudioModelOption[]
  isOptionsLoading: boolean
  isGenerating: boolean
  isSessionReady?: boolean
  inputPreview: string
  maskPreview: string
  onParamChange: <K extends keyof ImageStudioParams>(
    key: K,
    value: ImageStudioParams[K]
  ) => void
  onInputImageChange: (file?: File) => void
  onMaskChange: (file?: File) => void
  onRemoveInput: () => void
  onRemoveMask: () => void
  onGenerate: () => void
}

/** Return the first image among dropped or pasted files. */
function firstImageFile(
  files: Iterable<File> | null | undefined
): File | undefined {
  return [...(files ?? [])].find((file) => file.type.startsWith('image/'))
}

/** Render the model controls, prompt, image inputs, and generation options. */
export function GenerationPanel(props: GenerationPanelProps) {
  const { t } = useTranslation()
  const isSessionReady = props.isSessionReady ?? true
  const [isDragging, setIsDragging] = useState(false)
  // Nested elements fire enter/leave pairs; count them to know when it ends.
  const dragDepth = useRef(0)
  const inputsLocked = !isSessionReady || props.isGenerating
  const canGenerate =
    !inputsLocked && !props.isOptionsLoading && Boolean(props.params.model)

  return (
    <Card
      className='border-border focus-within:ring-ring relative gap-0 border py-1 shadow-none'
      onDragEnter={(event) => {
        if (inputsLocked) return
        if (!event.dataTransfer.types.includes('Files')) return
        event.preventDefault()
        dragDepth.current += 1
        setIsDragging(true)
      }}
      onDragLeave={() => {
        if (!isDragging) return
        dragDepth.current = Math.max(0, dragDepth.current - 1)
        if (dragDepth.current === 0) setIsDragging(false)
      }}
      onDragOver={(event) => {
        if (isDragging) event.preventDefault()
      }}
      onDrop={(event) => {
        if (!isDragging) return
        event.preventDefault()
        dragDepth.current = 0
        setIsDragging(false)
        const file = firstImageFile(event.dataTransfer.files)
        if (file) props.onInputImageChange(file)
      }}
    >
      {isDragging && (
        <div
          aria-hidden='true'
          className='border-primary bg-accent/90 text-primary pointer-events-none absolute inset-0 z-10 grid place-items-center rounded-[inherit] border-2 border-dashed text-sm font-medium'
        >
          <span className='flex items-center gap-2'>
            <ImagePlus className='size-4' />
            {t('Drop an image to use it as a reference')}
          </span>
        </div>
      )}
      <CardContent className='@container p-2.5 md:p-3'>
        <fieldset className='min-w-0 space-y-2' disabled={inputsLocked}>
          {props.inputPreview && (
            <Badge variant='secondary'>{t('Image to image')}</Badge>
          )}
          <Textarea
            aria-keyshortcuts='Control+Enter Meta+Enter'
            aria-label={t('Prompt')}
            className='bg-muted/30 dark:bg-muted/30 max-h-[24svh] min-h-14 resize-y border-0 px-2 py-2 shadow-none focus-visible:ring-0'
            onChange={(event) =>
              props.onParamChange('prompt', event.target.value)
            }
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
              if (!event.ctrlKey && !event.metaKey) return
              event.preventDefault()
              if (canGenerate) props.onGenerate()
            }}
            onPaste={(event) => {
              const file = firstImageFile(event.clipboardData?.files)
              if (!file) return
              event.preventDefault()
              props.onInputImageChange(file)
            }}
            placeholder={t('Describe the image you want to create...')}
            value={props.params.prompt}
          />
          <div className='flex flex-wrap items-center justify-between gap-2 border-t pt-2'>
            <div className='flex min-w-0 flex-wrap items-center gap-2'>
              <ImageUpload
                accept='image/png,image/jpeg,image/webp'
                label={t('Upload reference image')}
                preview={props.inputPreview}
                onChange={props.onInputImageChange}
                onRemove={props.onRemoveInput}
                previewAlt={t('Reference image')}
                removeLabel={t('Remove reference image')}
              />
              <ImageUpload
                accept='image/png'
                disabledHint={
                  props.inputPreview
                    ? undefined
                    : t('Add a reference image first to use a mask')
                }
                label={t('Upload mask')}
                preview={props.maskPreview}
                onChange={props.onMaskChange}
                onRemove={props.onRemoveMask}
                previewAlt={t('Mask image')}
                removeLabel={t('Remove mask')}
              />
              <QuickImageOptions
                className='hidden @2xl:flex'
                onParamChange={props.onParamChange}
                params={props.params}
              />
              <ImageSettingsDialog
                disabled={inputsLocked}
                params={props.params}
                onParamChange={props.onParamChange}
              />
            </div>
            <div className='ms-auto flex max-w-full min-w-0 flex-wrap items-center justify-end gap-2'>
              <ModelGroupSelector
                disabled={props.isOptionsLoading || !isSessionReady}
                groups={props.groups}
                models={props.models}
                onGroupChange={(value) => props.onParamChange('group', value)}
                onModelChange={(value) => props.onParamChange('model', value)}
                selectedGroup={props.params.group}
                selectedModel={props.params.model}
              />
              <Button
                aria-keyshortcuts='Control+Enter Meta+Enter'
                disabled={!canGenerate}
                onClick={props.onGenerate}
                size='lg'
              >
                {props.isGenerating ? (
                  <>
                    <Loader2 aria-hidden='true' className='animate-spin' />
                    {t('Generating...')}
                  </>
                ) : (
                  <>
                    <Sparkles aria-hidden='true' />
                    {t('Generate')}
                    <Kbd
                      aria-hidden='true'
                      className='bg-primary-foreground/20 text-primary-foreground hidden @lg:inline-flex'
                    >
                      Ctrl ↵
                    </Kbd>
                  </>
                )}
              </Button>
            </div>
          </div>
          {!props.isOptionsLoading && props.models.length === 0 && (
            <p className='text-muted-foreground text-sm'>
              {t('No GPT Image models are available for this group')}
            </p>
          )}
        </fieldset>
      </CardContent>
    </Card>
  )
}
