/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
import { useTranslation } from 'react-i18next'

import { Separator } from '@/components/ui/separator'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { cn } from '@/lib/utils'

import {
  formatLogTokenPercent,
  type getLogTokenUsage,
} from '../lib/token-usage'
import type { LogOtherData } from '../types'

/** Shows the same token breakdown in the desktop tooltip and the mobile drawer. */
export function TokenUsageDetail({
  usage,
  audit,
}: {
  usage: ReturnType<typeof getLogTokenUsage>
  audit?: NonNullable<LogOtherData['admin_info']>['response_usage']
}) {
  const { t, i18n } = useTranslation()
  if (usage.status === 'failed') {
    return <p>{t('Request failed, no usage data')}</p>
  }
  if (usage.status === 'empty') {
    return <p>{t('No usage data')}</p>
  }

  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const { input, output, read, write, uncached, total } = usage
  const before =
    audit?.before && audit.before.cacheReadTokens > 0
      ? formatLogTokenPercent(
          audit.before.cacheReadTokens,
          audit.before.inputTokens,
          locale
        )
      : null
  const after =
    audit?.after && audit.after.cacheReadTokens > 0
      ? formatLogTokenPercent(
          audit.after.cacheReadTokens,
          audit.after.inputTokens,
          locale
        )
      : null

  const rows: {
    label: string
    value: number | string
    percent?: string | null
    dot?: string
    depth?: 1 | 2
  }[] = [{ label: t('Input'), value: input }]

  if (usage.cacheReported) {
    rows.push({
      label: t('Cache Read'),
      value: read,
      percent: read > 0 ? formatLogTokenPercent(read, input, locale) : null,
      dot: 'bg-cyan-500 dark:bg-cyan-400',
      depth: 1,
    })
    if (write > 0) {
      rows.push({
        label: t('Cache Write'),
        value: write,
        percent: formatLogTokenPercent(write, input, locale),
        dot: 'bg-amber-500 dark:bg-amber-400',
        depth: 1,
      })
      const lifetimes = [
        { label: t('5 minutes'), count: usage.write5m },
        { label: t('30 minutes'), count: usage.write30m },
        { label: t('1 hour'), count: usage.write1h },
        { label: t('12 hours'), count: usage.write12h },
      ]
      for (const { label, count } of lifetimes) {
        if (count > 0) rows.push({ label, value: count, depth: 2 })
      }
    }
    rows.push({
      label: t('Uncached'),
      value: uncached,
      percent: formatLogTokenPercent(uncached, input, locale),
      dot: 'bg-muted-foreground/50',
      depth: 1,
    })
  } else {
    rows.push({
      label: t('Cache'),
      value: t('Not reported by upstream'),
      depth: 1,
    })
  }
  rows.push({ label: t('Output'), value: output })

  return (
    <div className='w-full space-y-2.5 text-left tabular-nums'>
      <dl className='grid grid-cols-[minmax(0,1fr)_auto_auto] items-baseline gap-x-2 gap-y-1.5'>
        {rows.map(({ label, value, percent, dot, depth }) => (
          <div
            key={label}
            className='col-span-full grid grid-cols-subgrid items-baseline'
          >
            <dt
              className={cn(
                'flex items-baseline gap-1.5',
                depth === 1 && 'pl-3',
                depth === 2 && 'text-muted-foreground pl-6'
              )}
            >
              {dot && (
                <span
                  aria-hidden='true'
                  className={cn('size-2 shrink-0 rounded-[2px]', dot)}
                />
              )}
              {label}
            </dt>
            {typeof value === 'number' ? (
              <>
                <dd className='text-right'>{formatNumber(value, locale)}</dd>
                <dd className='text-muted-foreground text-right'>{percent}</dd>
              </>
            ) : (
              <dd className='text-muted-foreground col-span-2 text-right'>
                {value}
              </dd>
            )}
          </div>
        ))}
        <div className='col-span-full grid grid-cols-subgrid border-t pt-1.5 font-semibold'>
          <dt>{t('Total')}</dt>
          <dd className='text-right'>{formatNumber(total, locale)}</dd>
        </div>
      </dl>
      {(before !== null || after !== null) && (
        <>
          <Separator className='h-0! border-t border-dashed bg-transparent!' />
          <dl className='grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 gap-y-1.5'>
            <dt className='text-muted-foreground'>
              {t('Cache hit rate before plugins')}
            </dt>
            <dd className='text-right'>{before ?? '—'}</dd>
            <dt className='text-muted-foreground'>
              {t('Cache hit rate after plugins')}
            </dt>
            <dd className='text-right'>{after ?? '—'}</dd>
          </dl>
        </>
      )}
    </div>
  )
}
