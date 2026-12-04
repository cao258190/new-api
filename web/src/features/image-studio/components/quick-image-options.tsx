/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.
*/
import { useTranslation } from 'react-i18next'

import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { cn } from '@/lib/utils'

import {
  computeImageSize,
  inferImageAspectRatio,
  inferImageResolution,
} from '../lib/image-size'
import type { ImageStudioParams } from '../types'

/** The ratios and counts offered without opening the settings dialog. */
const QUICK_RATIOS = [
  { value: '1:1', width: 10, height: 10 },
  { value: '3:2', width: 12, height: 8 },
  { value: '2:3', width: 8, height: 12 },
] as const
const QUICK_COUNTS = [1, 2, 4] as const
const QUALITY_OPTIONS = [
  { value: 'auto', label: 'Auto' },
  { value: 'high', label: 'High' },
  { value: 'medium', label: 'Medium' },
  { value: 'low', label: 'Low' },
] as const

type QuickImageOptionsProps = {
  params: ImageStudioParams
  className?: string
  onParamChange: <K extends keyof ImageStudioParams>(
    key: K,
    value: ImageStudioParams[K]
  ) => void
}

/** Show the common ratio, count, and quality choices beside the prompt. */
export function QuickImageOptions(props: QuickImageOptionsProps) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const ratio = inferImageAspectRatio(props.params.size)
  const resolution = inferImageResolution(props.params.size)

  return (
    <div className={cn('flex items-center gap-1.5', props.className)}>
      <ToggleGroup
        aria-label={t('Aspect ratio')}
        onValueChange={(values) => {
          const next = values.find((value) => value !== ratio)
          const option = QUICK_RATIOS.find((item) => item.value === next)
          if (option) {
            props.onParamChange(
              'size',
              computeImageSize(resolution, option.value)
            )
          }
        }}
        size='sm'
        value={[ratio]}
        variant='outline'
      >
        {QUICK_RATIOS.map((option) => (
          <ToggleGroupItem
            key={option.value}
            className='aria-pressed:bg-primary/15 aria-pressed:text-foreground aria-pressed:inset-ring-primary aria-pressed:hover:bg-primary/25 aria-pressed:font-semibold aria-pressed:inset-ring-1'
            value={option.value}
          >
            <span
              aria-hidden='true'
              className='inline-block rounded-[2px] border-[1.5px] border-current'
              style={{ width: option.width, height: option.height }}
            />
            {option.value}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <ToggleGroup
        aria-label={t('Images')}
        onValueChange={(values) => {
          const next = Number(
            values.find((value) => value !== String(props.params.n))
          )
          if (Number.isInteger(next) && next > 0) props.onParamChange('n', next)
        }}
        size='sm'
        value={[String(props.params.n)]}
        variant='outline'
      >
        {QUICK_COUNTS.map((count) => (
          <ToggleGroupItem
            key={count}
            className='aria-pressed:bg-primary/15 aria-pressed:text-foreground aria-pressed:inset-ring-primary aria-pressed:hover:bg-primary/25 aria-pressed:font-semibold aria-pressed:inset-ring-1'
            value={String(count)}
          >
            ×{formatNumber(count, locale)}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <NativeSelect
        aria-label={t('Quality')}
        onChange={(event) => props.onParamChange('quality', event.target.value)}
        size='sm'
        value={props.params.quality}
      >
        {QUALITY_OPTIONS.map((option) => (
          <NativeSelectOption key={option.value} value={option.value}>
            {t(option.label)}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </div>
  )
}
