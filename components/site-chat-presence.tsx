'use client'

import { useEffect } from 'react'

/**
 * The widget script adds its button and panel to the page body and they stay
 * there when the visitor moves to another page without a full load, such as
 * going Back from the docs to the home page. This marks the document while the
 * visitor is away from the docs so globals.css can hide them, and clears the
 * mark when they return.
 */
export function SiteChatPresence() {
  useEffect(() => {
    delete document.documentElement.dataset.siteChat
    return () => {
      document.documentElement.dataset.siteChat = 'away'
    }
  }, [])
  return null
}
