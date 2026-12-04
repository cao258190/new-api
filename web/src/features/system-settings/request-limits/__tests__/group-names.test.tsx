/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.
*/
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'

import { useGroupNamesStore } from '@/stores/group-names-store'

import { RateLimitVisualEditor } from '../rate-limit-visual-editor'

afterEach(() => {
  cleanup()
  useGroupNamesStore.setState({ names: {} })
})

test('adds a limit by choosing a group name and stores its ID', async () => {
  useGroupNamesStore.getState().setNames({ g_image: '图片专用' })
  const onChange = vi.fn()
  const user = userEvent.setup()
  render(<RateLimitVisualEditor value='{}' onChange={onChange} />)
  await user.click(screen.getByRole('button', { name: 'Add group' }))
  await user.click(screen.getByRole('combobox', { name: 'Group Name' }))
  await user.click(screen.getByRole('option', { name: '图片专用' }))
  await user.click(screen.getByRole('button', { name: 'Add' }))
  expect(JSON.parse(onChange.mock.calls[0][0])).toEqual({ g_image: [0, 1] })
})

test('searches a limit by group name and keeps the ID when saving an edit', async () => {
  useGroupNamesStore.getState().setNames({ g_image: '图片专用' })
  const onChange = vi.fn()
  const user = userEvent.setup()
  render(
    <RateLimitVisualEditor value='{"g_image":[10,5]}' onChange={onChange} />
  )
  expect(screen.getByText('图片专用')).toBeVisible()
  await user.type(screen.getByPlaceholderText('Search group names...'), '图片')
  expect(screen.getByText('图片专用')).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Edit' }))
  expect(screen.getByLabelText('Group Name')).toHaveValue('图片专用')
  await user.click(screen.getByRole('button', { name: 'Update' }))
  expect(JSON.parse(onChange.mock.calls[0][0])).toEqual({ g_image: [10, 5] })
})
