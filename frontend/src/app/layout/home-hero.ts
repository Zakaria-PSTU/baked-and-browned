import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injectable,
  afterNextRender,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { HERO_CONTENT } from './hero-content';
import { REDUCED_MOTION, mediaQuery } from './media-query';
import { CATALOGUE_ID, StorefrontView, isPlainClick } from './storefront-view';

/** What the visitor last asked for. Kept for the visit, so a paused video stays paused. */
@Injectable({ providedIn: 'root' })
export class HeroPlayback {
  choice: 'play' | 'pause' | null = null;
}

/**
 * The cinematic hero: a muted, looping background video over its poster. The poster is always
 * there underneath, so nothing moves or disappears if the video is late, blocked or broken.
 *
 * The video is given its source only when it is allowed to play, so reduced motion costs no video
 * request. The button follows the media element's own state rather than assuming autoplay worked.
 */
@Component({
  selector: 'bb-home-hero',
  templateUrl: './home-hero.html',
  styleUrl: './home-hero.css',
  host: { class: 'block', '[attr.data-playback]': 'state()' },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class HomeHero {
  protected readonly content = HERO_CONTENT;
  protected readonly catalogueHref = `/#${CATALOGUE_ID}`;

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly view = inject(StorefrontView);
  private readonly preference = inject(HeroPlayback);
  private readonly videoRef = viewChild.required<ElementRef<HTMLVideoElement>>('video');
  private video: HTMLVideoElement | null = null;
  private inView = true;

  private readonly reducedMotion = mediaQuery(REDUCED_MOTION, false, () => this.sync());

  protected readonly playing = signal(false);
  /** The video has shown a frame, so it can replace the poster. */
  protected readonly started = signal(false);
  protected readonly failed = signal(false);
  private readonly blocked = signal(false);
  private readonly attached = signal(false);

  protected readonly state = computed(() => {
    if (this.failed()) return 'failed';
    if (this.playing()) return 'playing';
    if (this.blocked()) return 'blocked';
    if (!this.attached()) return 'still';
    return this.started() ? 'paused' : 'loading';
  });

  constructor() {
    const destroyRef = inject(DestroyRef);
    const onVisibility = () => this.sync();
    let observer: IntersectionObserver | undefined;

    afterNextRender(() => {
      this.video = this.videoRef().nativeElement;
      // A template attribute does not reliably set the property that autoplay depends on.
      this.video.muted = true;
      if ('IntersectionObserver' in window) {
        observer = new IntersectionObserver((entries) => {
          this.inView = entries.at(-1)?.isIntersecting ?? true;
          this.sync();
        });
        observer.observe(this.host.nativeElement);
      }
      document.addEventListener('visibilitychange', onVisibility);
      this.sync();
    });

    destroyRef.onDestroy(() => {
      observer?.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      const video = this.video;
      this.video = null;
      if (video?.getAttribute('src')) {
        // Stops any download still in progress.
        video.pause();
        video.removeAttribute('src');
        video.load();
      }
    });
  }

  protected toggle(): void {
    if (!this.video) return;
    if (this.playing()) {
      this.preference.choice = 'pause';
      this.video.pause();
    } else {
      this.preference.choice = 'play';
      // Started here, inside the click, so a browser that blocked autoplay allows it.
      this.play();
    }
  }

  protected onPlaying(): void {
    this.playing.set(true);
    this.started.set(true);
    this.blocked.set(false);
  }

  protected onError(): void {
    this.playing.set(false);
    this.failed.set(true);
  }

  protected discover(event: MouseEvent): void {
    if (!isPlainClick(event)) {
      return;
    }
    event.preventDefault();
    this.view.scrollToCatalogue();
  }

  /** Brings the element in line with the visitor's choice, motion preference and visibility. */
  private sync(): void {
    if (!this.video || this.failed()) return;
    const { choice } = this.preference;
    const wanted = choice === 'play' || (choice === null && !this.reducedMotion());
    if (wanted && this.inView && document.visibilityState !== 'hidden') {
      this.play();
    } else if (this.attached()) {
      this.video.pause();
    }
  }

  private play(): void {
    const video = this.video;
    if (!video || this.failed()) return;
    if (!this.attached()) {
      video.src = this.content.media.videoSrc;
      this.attached.set(true);
    }
    video.play()?.catch((error: unknown) => {
      const name = error instanceof Error || error instanceof DOMException ? error.name : '';
      // A refused autoplay is not a broken video: the button stays, ready to start it.
      if (name === 'NotAllowedError') {
        this.blocked.set(true);
      } else if (name === 'NotSupportedError') {
        this.onError();
      }
    });
  }
}
