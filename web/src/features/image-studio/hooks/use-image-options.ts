/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.
*/
import { useQuery } from '@tanstack/react-query'
import { useEffect, type Dispatch, type SetStateAction } from 'react'

import { getImageGroups, getImageModels } from '../api'
import type {
  ImageStudioGroupOption,
  ImageStudioModelOption,
  ImageStudioParams,
} from '../types'

const EMPTY_MODELS: ImageStudioModelOption[] = []
const EMPTY_GROUPS: ImageStudioGroupOption[] = []

type ImageOptionsArgs = {
  userId?: number
  params: ImageStudioParams
  setParams: Dispatch<SetStateAction<ImageStudioParams>>
}

/** Load the user's groups and GPT Image models and keep the selection valid. */
export function useImageOptions(args: ImageOptionsArgs) {
  const userId = args.userId
  const group = args.params.group
  const model = args.params.model
  const setParams = args.setParams
  const groupsQuery = useQuery({
    queryKey: ['image-studio-groups', userId],
    queryFn: getImageGroups,
    enabled: Boolean(userId),
  })
  const modelsQuery = useQuery({
    queryKey: ['image-studio-models', userId, group],
    queryFn: () => getImageModels(group),
    enabled: Boolean(userId && group),
  })
  const models = modelsQuery.data ?? EMPTY_MODELS
  const groups = groupsQuery.data ?? EMPTY_GROUPS

  useEffect(() => {
    const preferred =
      models.find((item) => item.value === 'gpt-image-1') ?? models[0]
    if (preferred && !models.some((item) => item.value === model)) {
      setParams((previous) => ({ ...previous, model: preferred.value }))
    }
  }, [models, model, setParams])

  useEffect(() => {
    if (!groups.length || groups.some((item) => item.value === group)) {
      return
    }
    const fallback =
      groups.find((item) => item.value === 'default')?.value ??
      groups[0]?.value ??
      ''
    setParams((previous) => ({ ...previous, group: fallback }))
  }, [groups, group, setParams])

  return {
    groups,
    models,
    isLoading: modelsQuery.isLoading || groupsQuery.isLoading,
  }
}
