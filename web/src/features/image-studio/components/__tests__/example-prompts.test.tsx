/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.
*/
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, test, vi } from 'vitest'

import { ExamplePrompts } from '../example-prompts'

describe('image studio example prompts', () => {
  test('choosing an example passes its full prompt to the caller', async () => {
    const user = userEvent.setup()
    const onSelect = vi.fn()
    render(<ExamplePrompts onSelect={onSelect} />)

    const group = within(screen.getByRole('group', { name: 'Example prompts' }))
    expect(group.getAllByRole('button')).toHaveLength(4)
    await user.click(group.getByRole('button', { name: /App icon/ }))

    expect(onSelect).toHaveBeenCalledWith(
      'A flat weather app icon, blue gradient, rounded square'
    )
  })

  test('examples cannot be chosen while the session is not ready', async () => {
    const user = userEvent.setup()
    const onSelect = vi.fn()
    render(<ExamplePrompts disabled onSelect={onSelect} />)

    const button = screen.getByRole('button', { name: /Product photo/ })
    expect(button).toBeDisabled()
    await user.click(button)
    expect(onSelect).not.toHaveBeenCalled()
  })
})
