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
    if (form) this.emit('submit', form);
  };

  #onContext = (e: Event): void =>
  {
    const form = this.#formFor(e);
    if (form) this.emit('context', form);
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
