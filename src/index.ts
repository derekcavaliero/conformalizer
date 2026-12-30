import type {
  ConformalizerConfig,
  DecorateAttrs,
  EventType,
  FieldConfig,
  FieldValues,
  Payload,
  ResolvedConfig,
  UserDataKey,
} from './types';

const USER_DATA_KEYS: readonly string[] = [
  'first_name',
  'last_name',
  'email',
  'phone',
  'address',
  'city',
  'region',
  'postal_code',
  'country',
  'date_of_birth',
  'gender',
];

const CONTROLS = 'input,select,textarea';

const SNAPSHOT_ATTRS = ['id', 'name', 'action', 'method'];

/** `PhoneNumber` -> `phone_number`, `Project Type` -> `project_type`. */
const snakeCase = (str: string): string =>
  str
    .replace(/([a-z\d])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .replace(/[^a-zA-Z\d]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase();

type Listener = [type: string, handler: (e: Event) => void, capture: boolean];

class Conformalizer
{
  static #version = __VERSION__;

  static get version(): string
  {
    return Conformalizer.#version;
  }

  #config: ResolvedConfig;
  #listeners: Listener[] = [];
  #detected = new WeakSet<HTMLFormElement>();
  #touched = new WeakMap<HTMLFormElement, Set<string | Element>>();
  #started = new WeakSet<HTMLFormElement>();
  /** Form attributes captured at detect time, for scripts that strip them later. */
  #snapshots = new WeakMap<HTMLFormElement, Record<string, string>>();
  /** Forms with direct-mode listeners, so destroy() can detach them. */
  #directForms = new Set<HTMLFormElement>();
  #observer: MutationObserver | null = null;
  /** Impression tracking (only when `emits` includes 'impression'). */
  #io: IntersectionObserver | null = null;
  #impressed = new WeakSet<HTMLFormElement>();
  /** Forms currently counted as visible, and their pending impression timers. */
  #inView = new Set<HTMLFormElement>();
  #timers = new Map<HTMLFormElement, ReturnType<typeof setTimeout>>();

  constructor(config: ConformalizerConfig)
  {
    if (!config || !config.selector) {
      throw new TypeError('Conformalizer: `selector` is required');
    }

    this.#config = {
      namespace: 'dsc',
      mode: 'delegate',
      emits: ['start', 'submit'],
      provider: 'custom',
      fields: [],
      startThreshold: 1,
      impressionThreshold: 0.5,
      impressionDuration: 2000,
      dataLayer: 'dataLayer',
      debug: false,
      onBeforeDecorate: null,
      onBeforeEmit: null,
      ...config,
    };

    this.#config.fields = this.#config.fields.filter((field) => {
      const valid = !field.userData || USER_DATA_KEYS.includes(field.as || snakeCase(field.key));
      if (!valid) this.#log('Invalid userData key, field ignored:', field);
      return valid;
    });

    const emits = this.#config.emits;
    if (emits.includes('start')) {
      this.#listeners.push(['focusin', this.#onInteract, false], ['input', this.#onInteract, false]);
    }
    if (emits.includes('submit')) this.#listeners.push(['submit', this.#onSubmit, false]);
    if (emits.includes('context')) this.#listeners.push(['submit', this.#onContext, true]);

    if (this.#config.mode === 'delegate') this.#attach(document);

    if (emits.includes('impression') && typeof IntersectionObserver !== 'undefined') {
      // Fine-grained steps so tall forms keep reporting while scrolling, which
      // lets the viewport-coverage rule be evaluated.
      const steps = [this.#config.impressionThreshold];
      for (let i = 0; i <= 20; i++) steps.push(i / 20);
      this.#io = new IntersectionObserver(this.#onIntersect, { threshold: steps });
      document.addEventListener('visibilitychange', this.#onVisibility);
    }

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', this.#init);
    } else {
      this.#init();
    }
  }

  /**
   * Manually emit an event for a form, using this instance's config.
   * `extra` is shallow-merged into the payload before `onBeforeEmit`.
   */
  emit(type: EventType | (string & {}), form: HTMLFormElement, extra?: Record<string, unknown>): Payload | false
  {
    const config = this.#config;
    let payload: Payload = {
      event: `${config.namespace}.form_${type}`,
      ...this.#formMeta(form),
      ...extra,
    } as Payload;

    if (config.onBeforeEmit) {
      const result = config.onBeforeEmit(type as EventType, form, payload);
      if (result === false) {
        this.#log('Emit cancelled by onBeforeEmit:', payload.event);
        return false;
      }
      if (result) payload = result;
    }

    const w = window as any;
    (w[config.dataLayer] = w[config.dataLayer] || []).push(payload);
    this.#log('Emitted:', payload);

    return payload;
  }

  /** Remove all listeners and the observer, and forget all tracked forms. */
  destroy(): void
  {
    document.removeEventListener('DOMContentLoaded', this.#init);
    this.#observer?.disconnect();
    this.#observer = null;
    this.#detach(document);
    this.#directForms.forEach((form) => this.#detach(form));
    this.#directForms.clear();
    this.#io?.disconnect();
    this.#io = null;
    document.removeEventListener('visibilitychange', this.#onVisibility);
    this.#timers.forEach((timer) => clearTimeout(timer));
    this.#timers.clear();
    this.#inView.clear();
    this.#impressed = new WeakSet();
    this.#detected = new WeakSet();
    this.#touched = new WeakMap();
    this.#started = new WeakSet();
    this.#snapshots = new WeakMap();
  }

  /**
   * Pluck mapped field values from a form. Unmapped fields and files are
   * excluded, as are empty values; repeated values (checkboxes,
   * multi-selects) are comma-joined.
   */
  static getFields(
    form: HTMLFormElement,
    fieldConfig: FieldConfig[],
  ): { field_values: FieldValues; user_data: Payload['user_data'] }
  {
    const map: Record<string, FieldConfig> = {};
    fieldConfig.forEach((field) => { map[field.key] = field; });

    const fieldValues: FieldValues = {};
    const userData: Record<string, string> = {};

    for (const [key, value] of new FormData(form)) {
      const field = map[key];
      if (!field || typeof value !== 'string') continue;

      const name = field.as || snakeCase(key);
      if (field.userData && !USER_DATA_KEYS.includes(name)) continue;

      // Empty values are never emitted.
      if (!value.trim()) continue;

      const target = field.userData ? userData : fieldValues;
      target[name] = target[name] === undefined ? value : `${target[name]},${value}`;
    }

    return { field_values: fieldValues, user_data: userData as Partial<Record<UserDataKey, string>> };
  }

  #formMeta(form: HTMLFormElement): Omit<Payload, 'event'>
  {
    const config = this.#config;
    const snapshot = this.#snapshots.get(form);
    // getAttribute avoids named controls (e.g. <input name="id">) shadowing form
    // properties. Falls back to the detect-time value if the attribute was
    // removed or emptied since (e.g. AJAX form scripts clearing `action`).
    const attr = (name: string) => form.getAttribute(name) || snapshot?.[name] || '';
    const { field_values, user_data } = Conformalizer.getFields(form, config.fields);

    return {
      form: {
        id: attr('id'),
        name: attr('name'),
        provider: config.provider,
        action: attr('action'),
        method: (attr('method') || 'get').toLowerCase(),
        field_values,
      },
      user_data,
    };
  }

  #init = (): void =>
  {
    this.#scan();
    this.#observer = new MutationObserver((mutations) => {
      // Rescan rather than inspect added nodes: a `:has()` selector can start
      // matching an existing form when fields are injected into it later.
      if (mutations.some((m) => m.addedNodes.length)) this.#scan();
    });
    this.#observer.observe(document.documentElement, { childList: true, subtree: true });
  };

  #scan(): void
  {
    document.querySelectorAll<HTMLFormElement>(this.#config.selector).forEach((form) => this.#detect(form));
  }

  #detect(form: HTMLFormElement): void
  {
    if (this.#detected.has(form)) return;
    this.#detected.add(form);

    const snapshot: Record<string, string> = {};
    SNAPSHOT_ATTRS.forEach((name) => { snapshot[name] = form.getAttribute(name) || ''; });
    this.#snapshots.set(form, snapshot);

    this.#decorate(form);

    if (this.#config.mode === 'direct') {
      this.#attach(form);
      this.#directForms.add(form);
    }

    this.emit('detect', form);

    this.#io?.observe(form);
  }

  /**
   * Visible = at least `impressionThreshold` of the form, or (for forms taller
   * than the screen) its visible part spans that fraction of the viewport's
   * height. Height, not area: forms are usually much narrower than the viewport.
   */
  #isVisible(entry: IntersectionObserverEntry): boolean
  {
    if (!entry.isIntersecting) return false;
    const t = this.#config.impressionThreshold;
    const viewportHeight = entry.rootBounds?.height || innerHeight; // rootBounds is null in cross-origin iframes
    return entry.intersectionRatio >= t || entry.intersectionRect.height / viewportHeight >= t;
  }

  #onIntersect = (entries: IntersectionObserverEntry[]): void =>
  {
    entries.forEach((entry) => {
      const form = entry.target as HTMLFormElement;
      if (this.#isVisible(entry)) {
        this.#inView.add(form);
        this.#startTimer(form);
      } else {
        this.#inView.delete(form);
        this.#stopTimer(form);
      }
    });
  };

  /** Hidden tabs don't count: reset timers, restart them for forms still in view. */
  #onVisibility = (): void =>
  {
    if (document.visibilityState === 'hidden') {
      this.#inView.forEach((form) => this.#stopTimer(form));
    } else {
      this.#inView.forEach((form) => this.#startTimer(form));
    }
  };

  #startTimer(form: HTMLFormElement): void
  {
    if (this.#timers.has(form) || document.visibilityState === 'hidden') return;
    this.#timers.set(form, setTimeout(() => this.#impress(form), this.#config.impressionDuration));
  }

  #stopTimer(form: HTMLFormElement): void
  {
    clearTimeout(this.#timers.get(form));
    this.#timers.delete(form);
  }

  /** Fire `form_impression` once per form (also called early, ahead of interactions). */
  #impress(form: HTMLFormElement): void
  {
    if (!this.#io || this.#impressed.has(form)) return;
    this.#impressed.add(form);
    this.#stopTimer(form);
    this.#inView.delete(form);
    this.#io.unobserve(form);
    this.emit('impression', form);
  }

  /**
   * Decorates a form with `data-*` attributes on detection (default
   * `data-conformalizer="<namespace>"`). `onBeforeDecorate` may modify the
   * attributes or return `false` to skip. Existing attributes are never changed.
   */
  #decorate(form: HTMLFormElement): void
  {
    let attrs: DecorateAttrs = { 'data-conformalizer': this.#config.namespace };

    if (this.#config.onBeforeDecorate) {
      const result = this.#config.onBeforeDecorate(form, attrs);
      if (result === false) return;
      if (result) attrs = result;
    }

    for (const name in attrs) {
      if (name.startsWith('data-') && !form.hasAttribute(name)) {
        form.setAttribute(name, String(attrs[name]));
      }
    }
  }

  /** Resolve the tracked form for an event, or null if it doesn't match. */
  #formFor(e: Event): HTMLFormElement | null
  {
    // The target itself (submit), its owner form (handles `form="id"` controls
    // outside the <form>), or the nearest ancestor form.
    const target = e.target as HTMLInputElement | null;
    const form = target?.tagName === 'FORM'
      ? target as unknown as HTMLFormElement
      : target?.form || target?.closest?.('form');
    if (!form || !form.matches(this.#config.selector)) return null;
    this.#detect(form);
    return form;
  }

  #onInteract = (e: Event): void =>
  {
    const form = this.#formFor(e);
    if (!form || this.#started.has(form)) return;

    const control = e.target as HTMLInputElement;
    if (!control.matches(CONTROLS)) return;

    // Interacting proves the form was seen.
    this.#impress(form);

    let touched = this.#touched.get(form);
    if (!touched) this.#touched.set(form, (touched = new Set()));
    touched.add(control.name || control);

    if (touched.size >= this.#config.startThreshold) {
      this.#started.add(form);
      this.#touched.delete(form);
      this.emit('start', form);
    }
  };

  #onSubmit = (e: Event): void =>
  {
    const form = this.#formFor(e);
    if (!form) return;
    this.#impress(form);
    this.emit('submit', form);
  };

  #onContext = (e: Event): void =>
  {
    const form = this.#formFor(e);
    if (!form) return;
    this.#impress(form);
    this.emit('context', form);
  };

  #attach(target: EventTarget): void
  {
    this.#listeners.forEach(([type, handler, capture]) => target.addEventListener(type, handler, capture));
  }

  #detach(target: EventTarget): void
  {
    this.#listeners.forEach(([type, handler, capture]) => target.removeEventListener(type, handler, capture));
  }

  #log(...args: unknown[]): void
  {
    if (this.#config?.debug) console.log('[Conformalizer]', ...args);
  }
}

(window as any).Conformalizer = Conformalizer;

export default Conformalizer;

export type {
  ConformalizerConfig,
  DecorateAttrs,
  EmitType,
  EventType,
  FieldConfig,
  FieldValues,
  FormMeta,
  Mode,
  OnBeforeDecorate,
  OnBeforeEmit,
  Payload,
  UserDataKey,
} from './types';
