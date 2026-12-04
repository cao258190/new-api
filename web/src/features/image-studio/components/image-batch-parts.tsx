/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.
*/
import { useTranslation } from 'react-i18next'

import { Skeleton } from '@/components/ui/skeleton'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { cn } from '@/lib/utils'

import type { ImageStudioParams } from '../types'

const QUALITY_LABELS: Record<string, string> = {
  auto: 'Auto',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
}
/** Placeholders shown for a pending batch; larger batches show this many. */
const MAX_PLACEHOLDERS = 4

/** Return a CSS aspect ratio for a size such as `1536x1024` or `3:2`. */
function aspectRatioOf(size?: string): string {
  const match = /^(\d+)\s*[x:]\s*(\d+)$/i.exec(size ?? '')
  if (!match || Number(match[1]) <= 0 || Number(match[2]) <= 0) return '1 / 1'
  return `${match[1]} / ${match[2]}`
}

type ImageBatchMetaProps = { params: ImageStudioParams }

/** Show the model, size, quality, and count a batch was requested with. */
export function ImageBatchMeta(props: ImageBatchMetaProps) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const quality = QUALITY_LABELS[props.params.quality]
  const parts = [
    props.params.model,
    props.params.size.replace('x', '×'),
    quality ? t(quality) : props.params.quality,
    `×${formatNumber(props.params.n, locale)}`,
  ].filter(Boolean)

  return (
    <span className='text-muted-foreground min-w-0 truncate text-xs'>
      {parts.join(' · ')}
    </span>
  )
}

type ImageBatchPlaceholdersProps = { count?: number; size?: string }

/** Reserve the space of the requested images so results do not shift the page. */
export function ImageBatchPlaceholders(props: ImageBatchPlaceholdersProps) {
  const count = Math.min(MAX_PLACEHOLDERS, Math.max(1, props.count ?? 1))
  const aspectRatio = aspectRatioOf(props.size)

  return (
    <div
      aria-hidden='true'
      className={cn(
        'grid gap-2.5',
        count === 1 ? 'max-w-[min(100%,22rem)]' : 'max-w-[32rem] grid-cols-2'
      )}
    >
      {Array.from({ length: count }, (_, index) => (
        <Skeleton
          className='w-full rounded-lg'
          data-testid='image-placeholder'
          key={index}
          style={{ aspectRatio }}
        />
      ))}
    </div>
  )
}
