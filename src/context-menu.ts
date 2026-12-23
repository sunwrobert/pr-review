export type ContextMenuItem =
  | { kind: 'separator' }
  | {
      kind?: 'action';
      label: string;
      icon?: string;
      tone?: 'danger';
      disabled?: boolean;
      run: () => void;
    };

export interface ContextMenuOptions {
  x: number;
  y: number;
  header?: string;
  items: readonly ContextMenuItem[];
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
}

/** Lightweight macOS-style floating context menu (`popover="manual"` so it renders above panels and dialogs). */
export class ContextMenu {
  private readonly root: HTMLDivElement;
  private actions: (() => void)[] = [];
  private activeIndex = -1;

  constructor() {
    this.root = document.createElement('div');
    this.root.id = 'context-menu';
    this.root.setAttribute('role', 'menu');
    this.root.popover = 'manual';
    document.body.append(this.root);

    this.root.addEventListener('click', (event) => {
      const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-action-index]');
      if (button == null || button.disabled) return;
      const index = Number(button.dataset.actionIndex);
      const action = this.actions[index];
      this.close();
      action?.();
    });
    this.root.addEventListener('pointermove', (event) => {
      const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-action-index]');
      if (button == null || button.disabled) return;
      this.setActive(this.enabledButtons().indexOf(button));
    });
    document.addEventListener(
      'pointerdown',
      (event) => {
        if (!this.isOpen()) return;
        if (!this.root.contains(event.target as Node)) this.close();
      },
      true,
    );
    document.addEventListener(
      'keydown',
      (event) => {
        if (!this.isOpen()) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          this.close();
          return;
        }
        const buttons = this.enabledButtons();
        if (buttons.length === 0) return;
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          event.stopPropagation();
          this.setActive((this.activeIndex + 1) % buttons.length);
        } else if (event.key === 'ArrowUp') {
          event.preventDefault();
          event.stopPropagation();
          this.setActive((this.activeIndex - 1 + buttons.length) % buttons.length);
        } else if (event.key === 'Enter' && this.activeIndex >= 0) {
          event.preventDefault();
          event.stopPropagation();
          buttons[this.activeIndex]?.click();
        }
      },
      true,
    );
    window.addEventListener('blur', () => this.close());
    document.addEventListener('scroll', () => this.close(), true);
  }

  isOpen(): boolean {
    return this.root.matches(':popover-open');
  }

  close(): void {
    this.actions = [];
    this.activeIndex = -1;
    if (this.isOpen()) this.root.hidePopover();
  }

  open(options: ContextMenuOptions): void {
    this.close();
    const parts: string[] = [];
    if (options.header != null && options.header !== '') {
      parts.push(`<div class="ctx-header" title="${escapeHtml(options.header)}">${escapeHtml(options.header)}</div>`);
    }
    const actions: (() => void)[] = [];
    for (const item of options.items) {
      if (item.kind === 'separator') {
        parts.push('<div class="ctx-sep" role="separator"></div>');
        continue;
      }
      const index = actions.length;
      actions.push(item.run);
      const tone = item.tone === 'danger' ? ' danger' : '';
      const disabled = item.disabled === true ? ' disabled' : '';
      const iconHtml = `<span class="ctx-icon">${item.icon ?? ''}</span>`;
      parts.push(`<button type="button" class="ctx-item${tone}" role="menuitem" data-action-index="${index}"${disabled}>${iconHtml}<span class="ctx-label">${escapeHtml(item.label)}</span></button>`);
    }
    this.actions = actions;
    this.root.innerHTML = parts.join('');
    this.root.showPopover();
    const width = this.root.offsetWidth;
    const height = this.root.offsetHeight;
    const left = Math.max(8, Math.min(options.x, window.innerWidth - width - 8));
    const top = Math.max(8, Math.min(options.y, window.innerHeight - height - 8));
    this.root.style.left = `${Math.round(left)}px`;
    this.root.style.top = `${Math.round(top)}px`;
  }

  private enabledButtons(): HTMLButtonElement[] {
    return [...this.root.querySelectorAll<HTMLButtonElement>('button.ctx-item:not(:disabled)')];
  }

  private setActive(index: number): void {
    const buttons = this.enabledButtons();
    this.activeIndex = index;
    buttons.forEach((button, current) => button.classList.toggle('active', current === index));
  }
}
