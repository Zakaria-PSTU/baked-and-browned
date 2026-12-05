import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { vi } from 'vitest';
import { FakeIntersectionObserver, fakeBrowser, type FakeMedia } from './fake-browser.testing';
import { HERO_CONTENT } from './hero-content';
import { HomeHero } from './home-hero';
import { REDUCED_MOTION } from './media-query';

const settle = () => new Promise((resolve) => setTimeout(resolve));

describe('HomeHero', () => {
  let media: FakeMedia;
  let fixture: ComponentFixture<HomeHero>;
  let root: HTMLElement;
  let autoplayError: DOMException | null;
  let play: ReturnType<typeof vi.spyOn>;
  let pause: ReturnType<typeof vi.spyOn>;
  let load: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    media = fakeBrowser();
    autoplayError = null;
    // jsdom has no media playback: these behave like a browser, including the events.
    play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (
      this: HTMLMediaElement,
    ) {
      if (autoplayError) return Promise.reject(autoplayError);
      this.dispatchEvent(new Event('playing'));
      return Promise.resolve();
    });
    pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (
      this: HTMLMediaElement,
    ) {
      this.dispatchEvent(new Event('pause'));
    });
    load = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
    TestBed.configureTestingModule({ imports: [HomeHero], providers: [provideRouter([])] });
  });

  afterEach(() => {
    // Destroy components while playback is still faked.
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function create(): Promise<void> {
    fixture = TestBed.createComponent(HomeHero);
    root = fixture.nativeElement as HTMLElement;
    await refresh();
  }

  async function refresh(): Promise<void> {
    await settle();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const video = () => root.querySelector('video')!;
  const control = () => root.querySelector<HTMLButtonElement>('button');
  const label = () => control()?.getAttribute('aria-label');
  const state = () => root.getAttribute('data-playback');

  async function press(): Promise<void> {
    control()!.click();
    await refresh();
  }

  it('shows the configured headline, call to action and poster', async () => {
    await create();
    expect(root.querySelector('h1')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      HERO_CONTENT.headline.join(' '),
    );
    const cta = root.querySelector('a')!;
    expect(cta.textContent?.trim()).toBe('Discover');
    expect(cta.getAttribute('href')).toBe('/#collections');
    expect(root.querySelector('img')?.getAttribute('src')).toBe(HERO_CONTENT.media.posterSrc);
  });

  it('plays the configured video muted, looping and inline', async () => {
    await create();
    expect(video().getAttribute('src')).toBe(HERO_CONTENT.media.videoSrc);
    expect(video().muted).toBe(true);
    expect(video().hasAttribute('loop')).toBe(true);
    expect(video().hasAttribute('playsinline')).toBe(true);
    expect(state()).toBe('playing');
    expect(label()).toBe('Pause video');
    expect(video().classList.contains('opacity-0')).toBe(false);
  });

  it('pauses and resumes on request', async () => {
    await create();
    await press();
    expect(pause).toHaveBeenCalled();
    expect(state()).toBe('paused');
    expect(label()).toBe('Play video');
    await press();
    expect(state()).toBe('playing');
    expect(label()).toBe('Pause video');
  });

  it('stops offscreen and in a hidden tab, then resumes', async () => {
    await create();
    const observer = FakeIntersectionObserver.watching('bb-home-hero, div');
    observer.emit(false);
    await refresh();
    expect(state()).toBe('paused');
    observer.emit(true);
    await refresh();
    expect(state()).toBe('playing');

    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    await refresh();
    expect(state()).toBe('paused');
    visibility.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    await refresh();
    expect(state()).toBe('playing');
  });

  it('never resumes against a visitor who paused, including on a later visit', async () => {
    await create();
    await press();
    const observer = FakeIntersectionObserver.watching('bb-home-hero, div');
    observer.emit(false);
    observer.emit(true);
    await refresh();
    expect(state()).toBe('paused');
    fixture.destroy();

    play.mockClear();
    await create();
    expect(play).not.toHaveBeenCalled();
    expect(video().getAttribute('src')).toBeNull();
    expect(label()).toBe('Play video');
  });

  it('treats a refused autoplay as blocked, not broken, and plays on request', async () => {
    autoplayError = new DOMException('refused', 'NotAllowedError');
    await create();
    expect(state()).toBe('blocked');
    expect(label()).toBe('Play video');
    expect(root.textContent).not.toContain('Video unavailable');

    autoplayError = null;
    await press();
    expect(state()).toBe('playing');
  });

  it('keeps the poster and wording when the video fails', async () => {
    await create();
    video().dispatchEvent(new Event('error'));
    await refresh();
    expect(state()).toBe('failed');
    expect(control()).toBeNull();
    expect(video().classList.contains('opacity-0')).toBe(true);
    expect(root.querySelector('img')).not.toBeNull();
    expect(root.querySelector('h1')).not.toBeNull();
    expect(root.querySelector('a')?.textContent?.trim()).toBe('Discover');
    expect(root.textContent).toContain('Video unavailable');
  });

  it('treats an unsupported source as a failure', async () => {
    autoplayError = new DOMException('no codec', 'NotSupportedError');
    await create();
    expect(state()).toBe('failed');
  });

  it('requests no video under reduced motion until asked', async () => {
    media.set(REDUCED_MOTION, true);
    await create();
    expect(video().getAttribute('src')).toBeNull();
    expect(play).not.toHaveBeenCalled();
    expect(state()).toBe('still');
    expect(label()).toBe('Play video');

    await press();
    expect(video().getAttribute('src')).toBe(HERO_CONTENT.media.videoSrc);
    expect(state()).toBe('playing');
  });

  it('pauses when reduced motion is turned on while playing', async () => {
    await create();
    media.set(REDUCED_MOTION, true);
    await refresh();
    expect(state()).toBe('paused');
  });

  it('releases its observer, listener and download when destroyed', async () => {
    const removed = vi.spyOn(document, 'removeEventListener');
    await create();
    const element = video();
    const observer = FakeIntersectionObserver.watching('bb-home-hero, div');
    fixture.destroy();
    expect(observer.disconnected).toBe(true);
    expect(removed.mock.calls.some(([type]) => type === 'visibilitychange')).toBe(true);
    expect(element.getAttribute('src')).toBeNull();
    expect(load).toHaveBeenCalled();
  });

  async function discover(init: MouseEventInit = {}): Promise<MouseEvent> {
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, ...init });
    root.querySelector('a')!.dispatchEvent(event);
    await refresh();
    return event;
  }

  it('scrolls to the collections from DISCOVER, smoothly unless motion is reduced', async () => {
    const heading = document.createElement('h2');
    heading.id = 'collections';
    heading.tabIndex = -1;
    const scrolled = vi.fn<Element['scrollIntoView']>();
    heading.scrollIntoView = scrolled;
    document.body.append(heading);
    try {
      await create();
      expect((await discover()).defaultPrevented).toBe(true);
      expect(heading.scrollIntoView).toHaveBeenLastCalledWith({
        behavior: 'smooth',
        block: 'start',
      });
      expect(document.activeElement).toBe(heading);

      media.set(REDUCED_MOTION, true);
      await discover();
      expect(heading.scrollIntoView).toHaveBeenLastCalledWith({
        behavior: 'auto',
        block: 'start',
      });
    } finally {
      heading.remove();
    }
  });
});
