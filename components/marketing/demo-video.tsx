'use client'

import { useEffect, useRef, useState, type RefObject } from 'react'
import { DEMO_VIDEOS, type DemoVideoName, type DemoVideoSource } from '@/lib/marketing/media'
import './demo-video.css'

interface DemoVideoProps {
  demo: DemoVideoName
  /**
   * Films only: start playing, muted and on repeat, as soon as the page
   * shows it, like the landing page hero. Visitors who ask for reduced
   * motion still get the poster and press play themselves.
   */
  autoplay?: boolean
}

const REDUCED_MOTION = '(prefers-reduced-motion: reduce)'

export function DemoVideo({ demo, autoplay = false }: DemoVideoProps) {
  const video = DEMO_VIDEOS[demo]
  return (
    <figure className="demo-video not-prose">
      {video.playback === 'film' ? (
        <FilmPlayer video={video} autoplay={autoplay} />
      ) : (
        <LoopPlayer video={video} />
      )}
    </figure>
  )
}

// Plays the video while the visitor has not asked for reduced motion, and
// pauses it if they turn that preference on while the page is open. Returns
// whether reduced motion is on, so the caller can show controls then.
function useMotionAwarePlayback(ref: RefObject<HTMLVideoElement | null>, enabled: boolean) {
  const [reduceMotion, setReduceMotion] = useState(false)

  useEffect(() => {
    if (!enabled) return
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
  }, [ref, enabled])

  return reduceMotion
}

// A short, muted product loop. It plays on its own unless the visitor has asked
// for reduced motion, in which case it shows the poster with playback controls
// and waits to be started.
function LoopPlayer({ video }: { video: DemoVideoSource }) {
  const ref = useRef<HTMLVideoElement>(null)
  const reduceMotion = useMotionAwarePlayback(ref, true)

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

// A film tells a story from start to finish, so by default it never starts
// on its own: the reader presses play when they are ready to watch, and can
// pause or scrub with the controls. With `autoplay` (the landing page hero)
// it starts by itself and repeats, still with controls, unless the visitor
// has asked for reduced motion. The films have no soundtrack and no speech,
// so the player is muted and there is nothing to caption.
function FilmPlayer({ video, autoplay }: { video: DemoVideoSource; autoplay: boolean }) {
  const ref = useRef<HTMLVideoElement>(null)
  useMotionAwarePlayback(ref, autoplay)
  return (
    <video
      ref={ref}
      loop={autoplay}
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
