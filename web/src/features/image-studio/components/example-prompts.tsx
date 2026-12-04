/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.
*/
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'

type ExamplePromptsProps = {
  disabled?: boolean
  onSelect: (prompt: string) => void
}

/** Offer a few starting prompts in an empty session. */
export function ExamplePrompts(props: ExamplePromptsProps) {
  const { t } = useTranslation()
  // Literal t() calls keep these strings visible to the i18n key scan.
  const examples = [
    {
      title: t('Product photo'),
      prompt: t(
        'White wireless earbuds on a marble counter, soft top light, minimal composition'
      ),
    },
    {
      title: t('Illustrated avatar'),
      prompt: t(
        'A watercolor orange cat portrait, warm tones, plenty of white space'
      ),
    },
    {
      title: t('Concept scene'),
      prompt: t(
        'An ancient library floating above a sea of clouds at dusk, epic scale'
      ),
    },
    {
      title: t('App icon'),
      prompt: t('A flat weather app icon, blue gradient, rounded square'),
    },
  ]

  return (
    <div
      aria-label={t('Example prompts')}
      className='grid w-full max-w-xl gap-2 sm:grid-cols-2'
      role='group'
    >
      {examples.map((example) => (
        <Button
          className='h-auto flex-col items-start gap-0.5 px-3 py-2 text-start whitespace-normal'
          disabled={props.disabled}
          key={example.title}
          onClick={() => props.onSelect(example.prompt)}
          type='button'
          variant='outline'
        >
          <span className='text-sm font-medium'>{example.title}</span>
          <span className='text-muted-foreground text-xs font-normal'>
            {example.prompt}
          </span>
        </Button>
      ))}
    </div>
  )
}
