import type { ReadingOptions } from './protocol';

// The article header and links never enter ProseMirror's editable DOM, undo
// history or selection offsets. Use textContent even for user-provided titles.
export class ReadingSurface {
  private readonly main: HTMLElement;
  private readonly paper: HTMLElement;
  private readonly header = document.createElement('header');
  private readonly title = document.createElement('h1');
  private readonly info = document.createElement('div');
  private readonly topic = document.createElement('span');
  private readonly date = document.createElement('span');
  private readonly toggle = document.createElement('button');
  private readonly outline = document.createElement('nav');
  private readonly indicator = document.createElement('div');
  private readonly resize = new ResizeObserver(() => this.schedule());
  private pending = 0;
  private reportTimer = 0;
  private edited = false;
  private options?: ReadingOptions;
  private dirty = true;

  constructor(private readonly root: HTMLElement, private readonly report: (fraction: number) => void) {
    this.main = root.closest<HTMLElement>('.engine-main')!;
    this.paper = root.closest<HTMLElement>('.paper')!;
    this.main.classList.add('reading');
    this.indicator.className = 'reading-progress';
    this.indicator.setAttribute('aria-hidden', 'true');
    this.header.className = 'reading-header';
    this.info.className = 'reading-info';
    this.outline.setAttribute('aria-label', '文章目录');
    this.outline.id = 'reading-outline';
    this.toggle.setAttribute('aria-controls', this.outline.id);
    this.toggle.type = 'button';
    this.toggle.addEventListener('click', () => this.expand(!!this.outline.hidden));
    this.info.append(this.topic, this.date, this.toggle);
    this.header.append(this.title, this.info, this.outline);
    this.paper.prepend(this.header);
    this.main.before(this.indicator);
    this.expand(false);
    this.resize.observe(this.main);
    this.resize.observe(this.paper);
    this.main.addEventListener('scroll', this.onScroll, { passive: true });
  }

  private fraction(): number {
    const range = this.main.scrollHeight - this.main.clientHeight;
    return range > 1 ? Math.min(1, Math.max(0, this.main.scrollTop / range)) : 0;
  }

  // Paint locally once per frame. Cross the native bridge only after the
  // gesture settles, never for a hidden tab or an expanded heading list.
  private onScroll = (): void => {
    this.schedule();
    window.clearTimeout(this.reportTimer);
    this.reportTimer = window.setTimeout(() => {
      if (this.edited || !this.outline.hidden || this.main.clientHeight < 1) return;
      this.report(this.fraction());
    }, 140);
  };

  private schedule = (): void => {
    if (this.pending) return;
    this.pending = requestAnimationFrame(() => {
      this.pending = 0;
      this.indicator.style.transform = 'scaleX(' + this.fraction() + ')';
    });
  };

  private expand(open: boolean): void {
    this.toggle.setAttribute('aria-expanded', String(open));
    this.outline.hidden = !open;
    this.schedule();
  }

  invalidate(): void {
    this.dirty = true;
  }

  private headings(): HTMLElement[] {
    return Array.from(this.root.querySelectorAll<HTMLElement>('.ProseMirror :is(h1,h2,h3,h4,h5,h6)'))
      .filter(el => el.textContent?.trim());
  }

  private rebuild(): void {
    const headings = this.headings();
    const links = document.createDocumentFragment();
    headings.forEach((heading, i) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = heading.textContent!.trim();
      button.style.paddingInlineStart = Math.min(3, Number(heading.tagName[1]) - 1) * 12 + 'px';
      button.addEventListener('click', () => {
        this.expand(false);
        // Marks may have been reconciled since the outline was generated.
        this.headings()[i]?.scrollIntoView({ block: 'start' });
      });
      links.append(button);
    });
    this.outline.replaceChildren(links);
    this.toggle.hidden = headings.length === 0;
    this.toggle.textContent = '目录';
    this.expand(false);
    this.dirty = false;
  }

  update(options: ReadingOptions): void {
    const old = this.options;
    this.options = options;
    if (this.edited) return;
    const reflow = old && (old.size !== options.size || old.roomy !== options.roomy);
    const start = this.main.scrollTop;
    const range = this.main.scrollHeight - this.main.clientHeight;
    if (this.dirty) this.rebuild();
    const first = this.root.querySelector('.ProseMirror > :first-child');
    this.title.textContent = options.title;
    this.title.hidden = !options.title || !!(first?.matches('h1,h2') && first.textContent?.trim() === options.title);
    this.topic.textContent = options.topic;
    this.topic.hidden = !options.topic;
    this.date.textContent = options.updated;
    this.date.hidden = !options.updated;
    this.info.hidden = this.topic.hidden && this.date.hidden && this.toggle.hidden;
    this.header.hidden = this.title.hidden && this.info.hidden;
    this.main.style.setProperty('--reading-size', options.size + 'px');
    this.main.style.setProperty('--reading-line', options.roomy ? '2.05' : '1.78');
    if (reflow && range > 0 && start > 0) {
      this.main.scrollTop = start / range * (this.main.scrollHeight - this.main.clientHeight);
    }
    this.schedule();
  }

  setEditing(edit: boolean): void {
    if (edit === this.edited) return;
    const offset = this.root.getBoundingClientRect().top;
    this.edited = edit;
    this.indicator.hidden = edit;
    if (edit) {
      this.expand(false);
      this.header.hidden = true;
      this.invalidate();
    } else if (this.options) this.update(this.options);
    if (this.main.scrollTop > 0) this.main.scrollTop += this.root.getBoundingClientRect().top - offset;
  }

  restore(fraction: number): void {
    if (this.edited) return;
    this.expand(false);
    this.main.scrollTop = fraction * (this.main.scrollHeight - this.main.clientHeight);
    this.schedule();
  }

  navigate(target: 'start' | 'outline'): void {
    if (this.edited) return;
    this.expand(target === 'outline' && !this.toggle.hidden);
    this.main.scrollTop = 0;
    if (target === 'start') this.report(0);
    if (!this.outline.hidden && this.header.matches(':focus-within')) {
      this.outline.querySelector('button')?.focus({ preventScroll: true });
    }
  }

  destroy(): void {
    this.resize.disconnect();
    this.main.removeEventListener('scroll', this.onScroll);
    window.clearTimeout(this.reportTimer);
    cancelAnimationFrame(this.pending);
    this.header.remove();
    this.indicator.remove();
    this.main.classList.remove('reading');
  }
}
