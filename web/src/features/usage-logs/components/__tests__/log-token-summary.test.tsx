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
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import i18n from 'i18next'
import { afterEach, expect, test } from 'vitest'

import zh from '@/i18n/locales/zh.json'

import { usageLogSchema } from '../../data/schema'
import { getLogTokenUsage } from '../../lib/token-usage'
import type { LogOtherData } from '../../types'
import { LogTokenSummary } from '../log-token-summary'

const log = usageLogSchema.parse({
  id: 1,
  user_id: 1,
  created_at: 1720000000,
  type: 2,
  content: '',
  prompt_tokens: 4000,
  completion_tokens: 600,
})

afterEach(async () => {
  if (i18n.language !== 'en') await i18n.changeLanguage('en')
  i18n.removeResourceBundle('zhCN', 'translation')
})

test('shows full settled counts, short labels and an integer rate', () => {
  render(
    <LogTokenSummary
      log={{ ...log, completion_tokens: 14210 }}
      other={{
        cache_tokens: 1,
        cache_usage: {
          input_tokens: 1984530,
          cache_read_tokens: 1801330,
          cache_write_tokens: 165536,
        },
      }}
    />
  )
  const summary = screen.getByRole('group', {
    name: 'Input 1,984,530, Output 14,210, Cache Read 1,801,330 (91%), Cache Write 165,536',
  })
  expect(summary).toHaveTextContent(
    'In1,984,530Out14,210Read1,801,33091%Write165,536'
  )
})

test.each([true, false])(
  'reserves an empty line and distinguishes whether upstream reported zeros (%s)',
  async (reported) => {
    const user = userEvent.setup()
    const { container } = render(
      <LogTokenSummary
        log={log}
        other={{
          cache_tokens: 0,
          cache_usage: reported
            ? {
                input_tokens: 4000,
                cache_read_tokens: 0,
                cache_write_tokens: 0,
              }
            : null,
        }}
      />
    )
    const secondLine = container.querySelector(
      '[data-slot=log-token-cache-line]'
    )
    expect(secondLine).toBeEmptyDOMElement()
    expect(secondLine).toHaveAttribute('aria-hidden', 'true')
    expect(secondLine).toHaveClass('h-[18px]')

    await user.tab()
    const detail = await screen.findByRole('tooltip')
    if (reported) {
      expect(within(detail).getByText('Uncached')).toBeVisible()
      expect(within(detail).queryByText('Not reported by upstream')).toBeNull()
    } else {
      expect(within(detail).getByText('Not reported by upstream')).toBeVisible()
      expect(within(detail).queryByText('Uncached')).toBeNull()
    }
  }
)

test('shows a write-only summary and just the recorded lifetime in keyboard details', async () => {
  const user = userEvent.setup()
  render(
    <div data-testid='scroll-container'>
      <LogTokenSummary
        log={log}
        other={{
          cache_creation_tokens_5m: 500,
          cache_usage: {
            input_tokens: 4000,
            cache_read_tokens: 0,
            cache_write_tokens: 500,
          },
        }}
      />
    </div>
  )

  const summary = screen.getByRole('group', {
    name: 'Input 4,000, Output 600, Cache Write 500',
  })
  expect(summary).toHaveTextContent('Write500')
  expect(summary).not.toHaveTextContent(/Read|%/)
  await user.tab()
  const detail = await screen.findByRole('tooltip')
  expect(within(detail).getByText('5 minutes')).toBeVisible()
  expect(within(detail).queryByText('1 hour')).toBeNull()

  fireEvent.scroll(screen.getByTestId('scroll-container'))
  await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull())
})

test('updates the visible and accessible labels when the interface language changes', async () => {
  i18n.addResourceBundle('zhCN', 'translation', zh.translation)
  render(
    <LogTokenSummary
      log={log}
      other={{
        cache_usage: {
          input_tokens: 4000,
          cache_read_tokens: 3000,
          cache_write_tokens: 0,
        },
      }}
    />
  )

  expect(screen.getByText('Read')).toBeVisible()
  await act(() => i18n.changeLanguage('zhCN'))
  expect(screen.getByText('读')).toBeVisible()
  expect(
    screen.getByRole('group', {
      name: '输入 4,000, 输出 600, 缓存读取 3,000 (75%)',
    })
  ).toBeVisible()
})

test('only shows the failure message in details for an error log with recorded counts', async () => {
  const user = userEvent.setup()
  render(
    <LogTokenSummary log={{ ...log, type: 5 }} other={{ cache_tokens: 3000 }} />
  )
  expect(screen.getByText('—')).toBeVisible()
  expect(screen.queryByText('Read')).toBeNull()
  await user.tab()
  expect(await screen.findByRole('tooltip')).toHaveTextContent(
    /^Request failed, no usage data$/
  )
})

test.each([true, false])(
  'gates plugin audit percentages on the admin view (%s)',
  async (isAdmin) => {
    const user = userEvent.setup()
    render(
      <LogTokenSummary
        log={log}
        isAdmin={isAdmin}
        other={{
          cache_usage: {
            input_tokens: 4000,
            cache_read_tokens: 3776,
            cache_write_tokens: 0,
          },
          admin_info: {
            response_usage: {
              before: { inputTokens: 4000, cacheReadTokens: 3221 },
              after: { inputTokens: 4000, cacheReadTokens: 3776 },
            },
          },
        }}
      />
    )
    await user.tab()
    const detail = within(await screen.findByRole('tooltip'))
    const before = detail.queryByText('Cache hit rate before plugins')
    const after = detail.queryByText('Cache hit rate after plugins')
    if (isAdmin) {
      expect(before?.nextElementSibling).toHaveTextContent(/^81%$/)
      expect(after?.nextElementSibling).toHaveTextContent(/^94%$/)
    } else {
      expect(before).toBeNull()
      expect(after).toBeNull()
    }
  }
)

test('hides plugin cache-hit rates when the reported read count is zero', async () => {
  const user = userEvent.setup()
  render(
    <LogTokenSummary
      log={log}
      isAdmin
      other={{
        cache_usage: {
          input_tokens: 4000,
          cache_read_tokens: 0,
          cache_write_tokens: 0,
        },
        admin_info: {
          response_usage: {
            before: { inputTokens: 4000, cacheReadTokens: 0 },
            after: { inputTokens: 4000, cacheReadTokens: 0 },
          },
        },
      }}
    />
  )

  await user.tab()
  const detail = await screen.findByRole('tooltip')
  expect(within(detail).queryByText('Cache hit rate before plugins')).toBeNull()
  expect(within(detail).queryByText('Cache hit rate after plugins')).toBeNull()
})

test.each([
  [
    'Claude ordinary input',
    500,
    {
      usage_semantic: 'anthropic',
      cache_tokens: 3000,
      cache_creation_tokens_1h: 500,
    },
    4000,
    500,
  ],
  [
    'OpenAI total input',
    4000,
    { cache_tokens: 3000, cache_creation_tokens: 500 },
    4000,
    500,
  ],
  [
    'OpenAI overlapping reads and writes',
    3100,
    { cache_tokens: 3000, cache_creation_tokens: 500 },
    3100,
    0,
  ],
] satisfies [string, number, LogOtherData, number, number][])(
  'normalizes %s in older logs',
  (_case, promptTokens, other, input, uncached) => {
    expect(
      getLogTokenUsage({ ...log, prompt_tokens: promptTokens }, other)
    ).toMatchObject({
      input,
      read: 3000,
      write: 500,
      cacheReported: true,
      uncached,
    })
  }
)
