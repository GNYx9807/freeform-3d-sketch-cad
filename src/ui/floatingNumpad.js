// Pure-state numeric parser & tablet-first Floating Numpad UI controller.
// Suppresses giant OS virtual keyboards on touch/pen devices with inputmode="none".

export function createNumpadState(initialValue = '', options = {}) {
  const allowNegative = Boolean(options.allowNegative);
  const min = Number.isFinite(options.min) ? options.min : -Infinity;
  const max = Number.isFinite(options.max) ? options.max : Infinity;
  const raw = initialValue === null || initialValue === undefined ? '' : String(initialValue).trim();

  return {
    text: raw,
    fresh: true, // First digit replaces pre-filled value for fast tablet typing
    allowNegative,
    min,
    max,
  };
}

function clampVal(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

function formatNum(n) {
  const r = Math.round(n * 1000) / 1000;
  return Object.is(r, -0) ? '0' : String(r);
}

/**
 * Applies a single numpad key action to `state` and returns the next state.
 */
export function applyNumpadKey(state, key) {
  const next = { ...state };

  if (key === 'clear') {
    next.text = '';
    next.fresh = false;
    return next;
  }

  if (key === 'backspace') {
    next.text = next.fresh ? '' : next.text.slice(0, -1);
    next.fresh = false;
    return next;
  }

  if (key === 'sign') {
    if (!next.allowNegative) return next;
    next.fresh = false;
    if (next.text.startsWith('-')) next.text = next.text.slice(1);
    else if (next.text.length > 0 && next.text !== '0') next.text = '-' + next.text;
    else next.text = '-';
    return next;
  }

  if (key === '+1' || key === '-1') {
    const cur = parseFloat(next.text);
    const base = Number.isFinite(cur) ? cur : 0;
    const delta = key === '+1' ? 1 : -1;
    let target = base + delta;
    if (!next.allowNegative && target < 0) target = 0;
    next.text = formatNum(clampVal(target, next.min, next.max));
    next.fresh = false;
    return next;
  }

  if (key === '.') {
    if (next.fresh) {
      next.text = '0.';
      next.fresh = false;
      return next;
    }
    if (!next.text.includes('.')) {
      next.text = next.text === '' || next.text === '-' ? next.text + '0.' : next.text + '.';
    }
    return next;
  }

  if (/^[0-9]$/.test(key)) {
    if (next.fresh) {
      next.text = key;
      next.fresh = false;
    } else if (next.text === '0') {
      next.text = key;
    } else {
      next.text += key;
    }
    return next;
  }

  return next;
}

/**
 * Validates and clamps the current numpad state for committing to an input field.
 */
export function commitNumpadValue(state) {
  const num = parseFloat(state.text);
  if (!Number.isFinite(num)) {
    return { valid: false, value: null };
  }
  let val = num;
  if (!state.allowNegative && val < 0) val = 0;
  val = clampVal(val, state.min, state.max);
  return { valid: true, value: Math.round(val * 1000) / 1000 };
}

/**
 * DOM controller for the floating tablet numpad (`#floating-numpad`).
 * Intercepts `<input type="number" data-numpad="true">` on touch/pen/tablet viewports.
 */
export class FloatingNumpad {
  constructor() {
    this.el = document.getElementById('floating-numpad');
    this.labelEl = document.getElementById('numpad-label');
    this.displayEl = document.getElementById('numpad-display');
    this.signBtn = document.getElementById('numpad-sign-btn');

    this.activeInput = null;
    this.state = null;
    this.lastPointerType = 'mouse';

    this.handleGlobalPointerDown = this.onGlobalPointerDown.bind(this);
    this.handleGlobalKeyDown = this.onGlobalKeyDown.bind(this);

    document.addEventListener('pointerdown', this.handleGlobalPointerDown, true);
    window.addEventListener('keydown', this.handleGlobalKeyDown);

    this.bindButtons();
    this.bindDelegatedInputs();
  }

  isTouchMode() {
    if (this.lastPointerType === 'touch' || this.lastPointerType === 'pen') return true;
    if (window.matchMedia?.('(pointer: coarse)').matches) return true;
    return window.innerWidth <= 1024;
  }

  bindButtons() {
    if (!this.el) return;
    this.el.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.el.addEventListener('click', (e) => {
      e.stopPropagation();
      const btn = e.target.closest('button[data-key]');
      if (!btn || !this.state) return;
      const key = btn.dataset.key;

      if (key === 'cancel') {
        this.close();
        return;
      }
      if (key === 'apply') {
        this.applyAndClose();
        return;
      }
      this.state = applyNumpadKey(this.state, key);
      this.render();
    });
  }

  bindDelegatedInputs() {
    document.addEventListener('pointerdown', (e) => {
      if (e.pointerType) this.lastPointerType = e.pointerType;
    }, true);

    document.addEventListener('click', (e) => {
      const inp = e.target.closest('input[type="number"][data-numpad="true"]');
      if (!inp) return;
      if (this.isTouchMode()) {
        e.preventDefault();
        inp.setAttribute('inputmode', 'none');
        this.openFor(inp);
      }
    });

    document.addEventListener('focusin', (e) => {
      const inp = e.target.closest?.('input[type="number"][data-numpad="true"]');
      if (!inp) return;
      if (this.isTouchMode()) {
        inp.setAttribute('inputmode', 'none');
        this.openFor(inp);
      } else {
        inp.removeAttribute('inputmode');
      }
    });
  }

  onGlobalPointerDown(e) {
    if (!this.el || this.el.hidden) return;
    if (this.el.contains(e.target)) return;
    if (this.activeInput && e.target === this.activeInput) return;
    this.close();
  }

  onGlobalKeyDown(e) {
    if (!this.el || this.el.hidden) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      this.close();
    } else if (e.key === 'Enter' && document.activeElement !== this.activeInput) {
      e.preventDefault();
      this.applyAndClose();
    }
  }

  openFor(input) {
    if (!this.el || !input) return;
    this.activeInput = input;

    const minAttr = parseFloat(input.min);
    const maxAttr = parseFloat(input.max);
    const allowNegative = input.dataset.allowNegative === 'true' || (Number.isFinite(minAttr) && minAttr < 0);

    this.state = createNumpadState(input.value, {
      allowNegative,
      min: Number.isFinite(minAttr) ? minAttr : -Infinity,
      max: Number.isFinite(maxAttr) ? maxAttr : Infinity,
    });

    const label = input.dataset.label || input.getAttribute('aria-label') || 'Value';
    if (this.labelEl) this.labelEl.textContent = label;
    if (this.signBtn) {
      this.signBtn.disabled = !allowNegative;
      this.signBtn.style.opacity = allowNegative ? '1' : '0.35';
    }

    this.render();
    this.el.hidden = false;
    this.positionNear(input);
  }

  positionNear(input) {
    if (!this.el) return;
    const rect = input.getBoundingClientRect();
    const pad = 12;
    const cardW = this.el.offsetWidth || 232;
    const cardH = this.el.offsetHeight || 292;

    let left = rect.left - cardW - 10;
    if (left < pad) {
      left = Math.min(window.innerWidth - cardW - pad, rect.right + 10);
    }
    if (left < pad || left + cardW > window.innerWidth - pad) {
      left = window.innerWidth - cardW - pad;
    }

    let top = rect.top - 24;
    if (top + cardH > window.innerHeight - pad) {
      top = window.innerHeight - cardH - pad;
    }
    top = Math.max(54, top);

    this.el.style.left = `${Math.round(left)}px`;
    this.el.style.top = `${Math.round(top)}px`;
  }

  render() {
    if (!this.displayEl || !this.state) return;
    this.displayEl.textContent = this.state.text === '' ? '0' : this.state.text;
  }

  applyAndClose() {
    if (!this.activeInput || !this.state) {
      this.close(true);
      return;
    }
    const res = commitNumpadValue(this.state);
    const inp = this.activeInput;
    if (res.valid) {
      inp.value = String(res.value);
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      inp.dispatchEvent(new Event('change', { bubbles: true }));
      const form = inp.closest('form.dim-edit-form');
      if (form) {
        form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
      }
    }
    this.close(!res.valid);
  }

  close(cancelled = true) {
    if (this.el) this.el.hidden = true;
    const inp = this.activeInput;
    this.activeInput = null;
    this.state = null;
    if (inp) {
      if (document.activeElement === inp) {
        inp.blur();
      }
      if (cancelled) {
        inp.dispatchEvent(new CustomEvent('numpadcancel', { bubbles: true }));
      }
    }
  }
}
