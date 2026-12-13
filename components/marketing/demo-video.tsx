'use client'

import { useEffect, useRef, useState } from 'react'
import { DEMO_VIDEOS, type DemoVideoName, type DemoVideoSource } from '@/lib/marketing/media'
import './demo-video.css'

interface DemoVideoProps {
  demo: DemoVideoName
}

const REDUCED_MOTION = '(prefers-reduced-motion: reduce)'

export function DemoVideo({ demo }: DemoVideoProps) {
  const video = DEMO_VIDEOS[demo]
  return (
    <figure className="demo-video not-prose">
      {video.playback === 'film' ? <FilmPlayer video={video} /> : <LoopPlayer video={video} />}
    </figure>
  )
}

// A short, muted product loop. It plays on its own unless the visitor has asked
// for reduced motion, in which case it shows the poster with playback controls
// and waits to be started.
function LoopPlayer({ video }: { video: DemoVideoSource }) {
  const ref = useRef<HTMLVideoElement>(null)
  const [reduceMotion, setReduceMotion] = useState(false)

  useEffect(() => {
    const query = window.matchMedia(REDUCED_MOTION)
    const apply = () => {
      setReduceMotion(query.matches)
      const el = ref.current
      if (!el) return
      if (query.matches) {
        el.pause()
      } else {
        // Autoplay can still be refused (low-power mode, for example). The
        // poster stays visible and nothing else depends on playback.
        el.play()?.catch(() => {})
      }
    }
    apply()
    query.addEventListener('change', apply)
    return () => query.removeEventListener('change', apply)
  }, [])

  return (
    <video
      ref={ref}
      className="demo-video-player"
      src={video.src}
      poster={video.poster}
      muted
      loop
      playsInline
      preload="metadata"
      controls={reduceMotion}
      aria-label={video.description}
      width={1920}
      height={1080}
    />
  )
}

// A film tells a story from start to finish, so it never starts on its own:
// the reader presses play when they are ready to watch, and can pause or
// scrub with the controls. The films have no soundtrack and no speech, so
// the player is muted and there is nothing to caption.
function FilmPlayer({ video }: { video: DemoVideoSource }) {
  return (
    <video
      className="demo-video-player"
      src={video.src}
      poster={video.poster}
      controls
      muted
      playsInline
      preload="metadata"
      aria-label={video.description}
      width={1920}
      height={1080}
    />
  )
}
