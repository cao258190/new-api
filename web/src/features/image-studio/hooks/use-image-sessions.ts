/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.
*/
import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { DEFAULT_IMAGE_PARAMS } from '../constants'
import {
  deleteImageSession,
  loadImageSessions,
  saveImageSession,
} from '../storage'
import type { ImageStudioParams, ImageStudioSession } from '../types'

const EMPTY_SESSIONS: ImageStudioSession[] = []

function createSession(): ImageStudioSession {
  const now = Date.now()
  return {
    id: crypto.randomUUID(),
    title: 'Untitled',
    createdAt: now,
    updatedAt: now,
    messages: [],
  }
}

type ImageSessionsArgs = {
  userId?: number
  setParams: Dispatch<SetStateAction<ImageStudioParams>>
}

/** Load, select, and persist the signed-in user's local image sessions. */
export function useImageSessions(args: ImageSessionsArgs) {
  const { t } = useTranslation()
  const translateRef = useRef(t)
  translateRef.current = t
  const userId = args.userId
  const setParams = args.setParams
  const [sessions, setSessions] = useState<ImageStudioSession[]>([])
  const [sessionsOwnerId, setSessionsOwnerId] = useState<number>()
  const [selectedId, setSelectedId] = useState('')
  // Latest sessions for async task callbacks, updated before React re-renders.
  const sessionsRef = useRef(sessions)
  sessionsRef.current = sessions

  useEffect(() => {
    setSessions([])
    setSelectedId('')
    setParams(DEFAULT_IMAGE_PARAMS)
    setSessionsOwnerId(undefined)
    if (!userId) return
    let cancelled = false
    loadImageSessions(userId)
      .then((loaded) => {
        if (cancelled) return
        const next = loaded.sort((a, b) => b.updatedAt - a.updatedAt)
        const sessionsToUse = next.length ? next : [createSession()]
        const firstSession = sessionsToUse[0]
        if (!firstSession) return
        setSessions(sessionsToUse)
        setSessionsOwnerId(userId)
        setSelectedId(firstSession.id)
        if (!next.length) {
          void saveImageSession(userId, firstSession).catch(() =>
            toast.error(
              translateRef.current('Image history could not be saved locally')
            )
          )
        }
      })
      .catch(() => {
        if (cancelled) return
        const next = createSession()
        setSessions([next])
        setSessionsOwnerId(userId)
        setSelectedId(next.id)
      })
    return () => {
      cancelled = true
    }
  }, [setParams, userId])

  const visibleSessions = sessionsOwnerId === userId ? sessions : EMPTY_SESSIONS
  const selectedSession = visibleSessions.find(
    (session) => session.id === selectedId
  )

  const replaceSession = (updated: ImageStudioSession) => {
    sessionsRef.current = sessionsRef.current.map((item) =>
      item.id === updated.id ? updated : item
    )
    setSessions((previous) =>
      previous.map((item) => (item.id === updated.id ? updated : item))
    )
  }

  const persistSession = async (session: ImageStudioSession) => {
    if (!userId) return
    try {
      await saveImageSession(userId, session)
    } catch {
      toast.error(t('Image history could not be saved locally'))
    }
  }

  const createAndSelectSession = () => {
    const next = createSession()
    setSessions((previous) => [next, ...previous])
    void persistSession(next)
    setSelectedId(next.id)
  }

  const renameSession = (id: string, title: string) => {
    const session = sessions.find((item) => item.id === id)
    if (!session) return
    const updated = { ...session, title, updatedAt: Date.now() }
    setSessions((previous) =>
      previous.map((item) => (item.id === session.id ? updated : item))
    )
    void persistSession(updated)
  }

  /** Delete a session and its stored images; report whether it was deleted. */
  const deleteSession = async (id: string): Promise<boolean> => {
    if (!userId) return false
    try {
      await deleteImageSession(userId, id)
    } catch {
      toast.error(t('Image history could not be deleted locally'))
      return false
    }
    const remaining = sessions.filter((session) => session.id !== id)
    const next = remaining.length ? remaining : [createSession()]
    setSessions(next)
    setSelectedId((current) => (current === id ? (next[0]?.id ?? '') : current))
    return true
  }

  return {
    sessions: visibleSessions,
    setSessions,
    sessionsRef,
    selectedId,
    setSelectedId,
    selectedSession,
    replaceSession,
    persistSession,
    createAndSelectSession,
    renameSession,
    deleteSession,
  }
}
