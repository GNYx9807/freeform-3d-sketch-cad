/**
 * Viewport-clamped Long-Press Quick Action Menu (`#long-press-menu`)
 * for instant touch/stylus access to Resize, Sketch, Hollow, Copy, and Delete on a 3D solid.
 */
export class LongPressMenu {
  constructor(menuEl, callbacks = {}) {
    this.el = menuEl;
    this.cb = callbacks;
    this.activeHit = null;

    this.handleOutside = (e) => {
      if (!this.el || this.el.hidden) return;
      if (this.el.contains(e.target)) return;
      this.close();
    };
    this.handleKey = (e) => {
      if (e.key === 'Escape' && this.el && !this.el.hidden) {
        this.close();
      }
    };

    if (this.el) {
      this.el.addEventListener('pointerdown', (e) => e.stopPropagation());
      this.el.addEventListener('click', (e) => {
        e.stopPropagation();
        const btn = e.target.closest('button[data-lp-action]');
        if (!btn || !this.activeHit) return;
        const action = btn.dataset.lpAction;
        const hit = this.activeHit;
        this.close();
        this.cb.onAction?.(action, hit);
      });
    }

    document.addEventListener('pointerdown', this.handleOutside, true);
    window.addEventListener('keydown', this.handleKey);
  }

  open(hit, clientX, clientY) {
    if (!this.el || !hit) return;
    this.activeHit = hit;
    this.el.hidden = false;

    const pad = 12;
    const w = this.el.offsetWidth || 280;
    const h = this.el.offsetHeight || 52;
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    let left = clientX - w * 0.5;
    let top = clientY - h - 18;
    if (top < 56) top = clientY + 18;
    left = Math.max(pad, Math.min(vw - w - pad, left));
    top = Math.max(56, Math.min(vh - h - pad, top));

    this.el.style.left = `${Math.round(left)}px`;
    this.el.style.top = `${Math.round(top)}px`;
  }

  close() {
    this.activeHit = null;
    if (this.el) this.el.hidden = true;
  }

  dispose() {
    document.removeEventListener('pointerdown', this.handleOutside, true);
    window.removeEventListener('keydown', this.handleKey);
  }
}
