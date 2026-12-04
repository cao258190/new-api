/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.
*/
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, test } from 'vitest'

import { useGroupNamesStore } from '@/stores/group-names-store'

import { usageLogSchema } from '../../data/schema'
import { DetailsDialog } from '../dialogs/details-dialog'
import { TaskDetailsDialog } from '../dialogs/task-details-dialog'

const client = new QueryClient({
  defaultOptions: { queries: { retry: false } },
})

afterEach(() => {
  cleanup()
  client.clear()
  useGroupNamesStore.setState({ names: {} })
})

test('shows a group name in the request decision flow', () => {
  useGroupNamesStore.getState().setNames({ g_image: '图片专用' })
  render(
    <QueryClientProvider client={client}>
      <DetailsDialog
        open
        isAdmin
        isRoot={false}
        onOpenChange={() => undefined}
        log={usageLogSchema.parse({
          id: 1,
          user_id: 1,
          created_at: 1,
          type: 2,
          content: '',
          other: JSON.stringify({
            admin_info: {
              request_policy: [
                {
                  attempt: 1,
                  elapsed_ms: 5,
                  group: 'g_image',
                  decision: {
                    action: 'success',
                    reason: 'success',
                    source: 'routing',
                  },
                },
              ],
            },
          }),
        })}
      />
    </QueryClientProvider>
  )
  expect(screen.getByLabelText('Request decision flow')).toHaveTextContent(
    '图片专用'
  )
  expect(screen.getByLabelText('Request decision flow')).not.toHaveTextContent(
    'g_image'
  )
})

test.each(['log', 'other', 'task'] as const)(
  'shows a named group in %s details and refreshes the label when metadata arrives',
  (source) => {
    const props = {
      open: true,
      onOpenChange: () => undefined,
      isAdmin: true,
      isRoot: false,
    }
    render(
      <QueryClientProvider client={client}>
        {source === 'task' ? (
          <TaskDetailsDialog
            {...props}
            log={{
              id: 1,
              user_id: 1,
              platform: 'image',
              task_id: 'task-1',
              action: 'GENERATE',
              channel_id: 1,
              group: 'g_image',
              quota: 0,
              submit_time: 1,
              status: 'QUEUED',
            }}
          />
        ) : (
          <DetailsDialog
            {...props}
            log={usageLogSchema.parse({
              id: 1,
              user_id: 1,
              created_at: 1,
              type: 2,
              content: '',
              group: source === 'log' ? 'g_image' : '',
              other:
                source === 'other' ? JSON.stringify({ group: 'g_image' }) : '',
            })}
          />
        )}
      </QueryClientProvider>
    )
    expect(screen.getByText('g_image')).toBeVisible()
    act(() => useGroupNamesStore.getState().setNames({ g_image: '图片专用' }))
    expect(screen.getByText('图片专用')).toBeVisible()
    expect(screen.queryByText('g_image')).not.toBeInTheDocument()
  }
)
