/**
 * The cinematic hero's wording and media, kept apart from its markup so either can be replaced
 * without touching the component.
 *
 * To replace the video or poster: put the approved files in `public/media/` (or elsewhere on the
 * same origin), update the paths here, then re-check the framing values and the text contrast
 * across the whole video, including its brightest frames. The video must be muted-safe (it plays
 * without sound), H.264 in MP4, and the poster should be the frame the video opens on.
 */
export interface HeroMedia {
  readonly videoSrc: string;
  readonly posterSrc: string;
  /** CSS `object-position` used when the frame is cropped, below and from the tablet width. */
  readonly focus: { readonly narrow: string; readonly wide: string };
}

export interface HeroContent {
  /** One entry per displayed line. */
  readonly headline: readonly string[];
  readonly cta: string;
  readonly media: HeroMedia;
}

export const HERO_CONTENT: HeroContent = {
  headline: ['The art of', 'indulgence'],
  cta: 'Discover',
  media: {
    videoSrc: '/media/hero-desktop.mp4',
    posterSrc: '/media/hero-poster.webp',
    focus: { narrow: '58% 55%', wide: '50% 55%' },
  },
};
