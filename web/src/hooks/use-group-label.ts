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
import { createContext, useCallback, useContext } from 'react'

import { useGroupNamesStore } from '@/stores/group-names-store'

/** Allow an editor to preview unsaved names without publishing them globally. */
export const GroupNamesContext = createContext<Record<string, string> | null>(
  null
)

/** Resolve a name without changing the ID used for forms, requests or colors. */
export function useGroupLabel(): (id: string) => string {
  const names = useGroupNamesStore((state) => state.names)
  const draft = useContext(GroupNamesContext)
  return useCallback(
    (id: string) => {
      const name = draft?.[id] ?? names[id]
      return typeof name === 'string' && name ? name : id
    },
    [names, draft]
  )
}
