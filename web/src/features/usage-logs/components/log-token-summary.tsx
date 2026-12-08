import { ChevronRight } from 'lucide-react'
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
import { useEffect, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
  DrawerTrigger,
} from '@/components/ui/drawer'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { cn } from '@/lib/utils'

import type { UsageLog } from '../data/schema'
import { formatLogTokenPercent, getLogTokenUsage } from '../lib/token-usage'
import { isDisplayableLogType } from '../lib/utils'
import type { LogOtherData } from '../types'
import { TokenUsageDetail } from './token-usage-detail'

const tokenLabelColors = {
  neutral: 'bg-muted-foreground/16 text-muted-foreground',
  read: 'bg-cyan-500/18 text-cyan-700 dark:text-cyan-300',
  write: 'bg-amber-500/18 text-amber-800 dark:text-amber-300',
}

/** Pairs a compact type label with its full, localized token count. */
function TokenAmount({
  tone = 'neutral',
  label,
  count,
  rate,
}: {
  tone?: keyof typeof tokenLabelColors
  label: string
  count: string
  rate?: string | null
}) {
  return (
    <span className='inline-flex items-center gap-1 [font-size:inherit]!'>
      <Badge
        variant='secondary'
        className={cn(
          'h-[17px] min-w-[17px] rounded-[4px] border-0 px-[3px] py-0 text-[11px]! leading-none',
          tokenLabelColors[tone]
        )}
      >
        {label}
      </Badge>
      <span className='[font-size:inherit]!'>{count}</span>
      {rate !== null && rate !== undefined && (
        <span className='text-muted-foreground [font-size:inherit]!'>
          {rate}
        </span>
      )}
    </span>
  )
}

/** Renders two token lines and opens their breakdown in the appropriate overlay. */
export function LogTokenSummary(props: {
  log: UsageLog
  other: LogOtherData | null
  mobile?: boolean
  isAdmin?: boolean
}) {
  const { t, i18n } = useTranslation()
  const detailId = useId()
  const [tooltipOpen, setTooltipOpen] = useState(false)
  const { log, other, mobile, isAdmin } = props

  useEffect(() => {
    if (!tooltipOpen) return
    const close = () => setTooltipOpen(false)
    // Capture scroll from the table's own scroll container as well as the page.
    window.addEventListener('scroll', close, { capture: true, passive: true })
    return () => window.removeEventListener('scroll', close, true)
  }, [tooltipOpen])

  if (!isDisplayableLogType(log.type)) return null

  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const usage = getLogTokenUsage(log, other)
  const available = usage.status === 'available'
  const showRead = available && usage.read > 0
  const showWrite = available && usage.write > 0
  const input = available ? formatNumber(usage.input, locale) : ''
  const output = available ? formatNumber(usage.output, locale) : ''
  const read = showRead ? formatNumber(usage.read, locale) : ''
  const write = showWrite ? formatNumber(usage.write, locale) : ''
  const rate = showRead
    ? formatLogTokenPercent(usage.read, usage.input, locale)
    : null
  let label: string
  if (available) {
    label = [
      `${t('Input')} ${input}`,
      `${t('Output')} ${output}`,
      showRead && `${t('Cache Read')} ${read}${rate ? ` (${rate})` : ''}`,
      showWrite && `${t('Cache Write')} ${write}`,
    ]
      .filter(Boolean)
      .join(', ')
  } else {
    label =
      usage.status === 'failed'
        ? t('Request failed, no usage data')
        : t('No usage data')
  }

  const summary = (
    <span
      aria-hidden='true'
      className={cn(
        'text-foreground inline-flex flex-col items-start gap-1 whitespace-nowrap tabular-nums',
        mobile && 'min-w-0 overflow-x-auto [scrollbar-width:none]'
      )}
    >
      <span className='flex h-5 items-center gap-2.5 text-sm!'>
        {available ? (
          <>
            <TokenAmount
              label={t('In', { context: 'token usage' })}
              count={input}
            />
            <TokenAmount
              label={t('Out', { context: 'token usage' })}
              count={output}
            />
          </>
        ) : (
          <span className='text-muted-foreground [font-size:inherit]!'>—</span>
        )}
      </span>
      <span
        data-slot='log-token-cache-line'
        aria-hidden={showRead || showWrite ? undefined : true}
        className='flex h-[18px] items-center gap-2.5 text-xs!'
      >
        {showRead && (
          <TokenAmount
            tone='read'
            label={t('Read', { context: 'token usage' })}
            count={read}
            rate={rate}
          />
        )}
        {showWrite && (
          <TokenAmount
            tone='write'
            label={t('Write', { context: 'token usage' })}
            count={write}
          />
        )}
      </span>
    </span>
  )

  const detail = (
    <TokenUsageDetail
      usage={usage}
      audit={isAdmin ? other?.admin_info?.response_usage : undefined}
    />
  )

  if (mobile) {
    return (
      <Drawer>
        <DrawerTrigger asChild>
          <Button
            type='button'
            variant='ghost'
            aria-label={label}
            aria-description={t('Tap to view details')}
            className='bg-muted/60 h-auto w-full min-w-0 justify-between gap-1 rounded-md px-2 py-1.5 text-left font-normal'
          >
            {summary}
            <ChevronRight
              aria-hidden='true'
              className='text-muted-foreground'
            />
          </Button>
        </DrawerTrigger>
        <DrawerContent aria-describedby={undefined}>
          <DrawerHeader className='text-start!'>
            <DrawerTitle className='break-words'>
              {log.model_name
                ? t('Token details · {{model}}', { model: log.model_name })
                : t('Token details')}
            </DrawerTitle>
          </DrawerHeader>
          <div className='overflow-y-auto px-4 pb-[max(1.25rem,env(safe-area-inset-bottom))]'>
            {detail}
          </div>
        </DrawerContent>
      </Drawer>
    )
  }

  return (
    <Tooltip open={tooltipOpen} onOpenChange={setTooltipOpen}>
      <TooltipTrigger
        render={<span role='group' tabIndex={0} />}
        aria-label={label}
        aria-describedby={tooltipOpen ? detailId : undefined}
        className='focus-visible:ring-ring inline-flex rounded-sm align-middle outline-none focus-visible:ring-2'
      >
        {summary}
      </TooltipTrigger>
      <TooltipContent
        id={detailId}
        role='tooltip'
        side='bottom'
        align='start'
        sideOffset={6}
        className='bg-popover text-popover-foreground ring-border w-80 max-w-[calc(100vw-1rem)] p-3 shadow-md ring-1 [&>[data-side]]:hidden'
      >
        {detail}
      </TooltipContent>
    </Tooltip>
  )
}
