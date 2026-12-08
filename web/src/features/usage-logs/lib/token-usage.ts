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
import { LOG_TYPE_ENUM } from '../constants'
import type { UsageLog } from '../data/schema'
import type { LogOtherData } from '../types'

/** Accepts nonnegative integer token counts, preserving the distinction between missing and zero. */
function tokenCount(value: number | undefined): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : null
}

/** Formats a share of total input to the nearest whole percent for request logs. */
export function formatLogTokenPercent(
  count: number | undefined,
  input: number | undefined,
  locale: string | undefined
): string | null {
  const numerator = tokenCount(count)
  const denominator = tokenCount(input)
  if (numerator === null || !denominator) return null

  return new Intl.NumberFormat(locale, {
    style: 'percent',
    maximumFractionDigits: 0,
  }).format(numerator / denominator)
}

/** Resolves displayed token counts from settled usage, with fallbacks for older logs. */
export function getLogTokenUsage(
  log: Pick<UsageLog, 'type' | 'prompt_tokens' | 'completion_tokens'>,
  other: LogOtherData | null
) {
  const settledInput = tokenCount(other?.cache_usage?.input_tokens)
  const settledRead = tokenCount(other?.cache_usage?.cache_read_tokens)
  const settledWrite = tokenCount(other?.cache_usage?.cache_write_tokens)
  const hasSettledCache =
    settledInput !== null && settledRead !== null && settledWrite !== null

  const write5m = tokenCount(other?.cache_creation_tokens_5m) ?? 0
  const write1h = tokenCount(other?.cache_creation_tokens_1h) ?? 0
  const write12h = tokenCount(other?.cache_creation_tokens_12h) ?? 0
  // OpenAI stores the combined 30-minute and 12-hour count in the legacy total.
  const legacyWrite = tokenCount(other?.cache_creation_tokens) ?? 0
  const write30m = write12h > 0 ? Math.max(0, legacyWrite - write12h) : 0
  const read = hasSettledCache
    ? settledRead
    : (tokenCount(other?.cache_tokens) ?? 0)
  const write = hasSettledCache
    ? settledWrite
    : Math.max(
        tokenCount(other?.cache_write_tokens) ?? 0,
        legacyWrite,
        write5m + write1h + write12h
      )

  const prompt = tokenCount(log.prompt_tokens) ?? 0
  const anthropic = other?.usage_semantic
    ? other.usage_semantic === 'anthropic'
    : other?.claude === true
  const input = hasSettledCache
    ? settledInput
    : (tokenCount(other?.input_tokens_total) ??
      (anthropic ? prompt + read + write : prompt))
  const output = tokenCount(log.completion_tokens) ?? 0
  let status: 'failed' | 'empty' | 'available' = 'available'
  if (log.type === LOG_TYPE_ENUM.ERROR) {
    status = 'failed'
  } else if (input === 0 && output === 0) {
    status = 'empty'
  }
  return {
    status,
    input,
    output,
    read,
    write,
    uncached: Math.max(0, input - read - write),
    total: input + output,
    // Older logs often stored a default zero even if the upstream omitted cache usage.
    cacheReported: hasSettledCache || read > 0 || write > 0,
    write5m,
    write1h,
    write30m,
    write12h,
  }
}
