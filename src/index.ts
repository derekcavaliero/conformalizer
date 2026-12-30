import type {
  ConformalizerConfig,
  DecorateAttrs,
  EmitExtra,
  EventType,
  ExtractedFields,
  FieldConfig,
  FieldValues,
  FormMeta,
  FormSnapshot,
  Listener,
  Payload,
  PayloadBody,
  ResolvedConfig,
  ResolvedField,
  Timer,
  TouchedFields,
  UserData,
  UserDataFieldConfig,
  UserDataKey,
} from './types';
import { isUserDataValue, matchUserData, USER_DATA_KEYS } from './user-data';

const CONTROLS = 'input,select,textarea';

const SNAPSHOT_ATTRS = ['id', 'name', 'action', 'method'];

// `form.id` for forms without any kind of ID, so the value is never empty.
const UNKNOWN_ID = '(unknown)';

const EVENT_TYPES: readonly EventType[] = ['detect', 'impression', 'start', 'input_change', 'context', 'submit'];

// The only events that carry `user_data`.
const USER_DATA_EVENTS: readonly EventType[] = ['context', 'submit'];

// Milliseconds to wait after a DOM insertion before scanning for new forms, so
// bursts of insertions share one scan.
const SCAN_DELAY = 100;

/**
 * Converts a field key to snake_case.
 * `PhoneNumber` -> `phone_number`, `Project Type` -> `project_type`.
 */
const snakeCase = (str: string): string =>
  str
    .replace(/([a-z\d])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .replace(/[^a-zA-Z\d]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase();

class Conformalizer
{
  static #version = __VERSION__;

  #config: ResolvedConfig;
  #fields: ResolvedField[]; // `fields` and `userData`, resolved once
  #listeners: Listener[] = [];

  // Detection and decoration.
  #detected = new WeakSet<HTMLFormElement>();
  #snapshots = new WeakMap<HTMLFormElement, FormSnapshot>(); // attributes at detect time, for scripts that strip them later
  #observer: MutationObserver | null = null;
  #scanTimer: Timer | null = null; // pending scan
  #directForms = new Set<WeakRef<HTMLFormElement>>(); // forms with direct-mode listeners, so destroy() can detach them

  // form_start.
  #touched = new WeakMap<HTMLFormElement, TouchedFields>();
  #started = new WeakSet<HTMLFormElement>();

  // form_impression (only set up when `emits` includes 'impression').
  #io: IntersectionObserver | null = null;
  #impressed = new WeakSet<HTMLFormElement>();
  #inView = new Set<HTMLFormElement>(); // forms currently counted as visible
  #timers = new Map<HTMLFormElement, Timer>(); // pending impression timers

  /**
   * The library version, from package.json at build time.
   */
  static get version(): string
  {
    return Conformalizer.#version;
  }

  /**
   * Resolves the config, registers listeners and observers, and detects forms
   * once the DOM is ready.
   */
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
      userData: [],
      startThreshold: 1,
      impressionThreshold: 0.5,
      impressionDuration: 2000,
      dataLayer: 'dataLayer',
      debug: false,
      onBeforeDecorate: null,
      onBeforeEmit: null,
      ...config,
    };

    this.#fields = Conformalizer.#resolveFields(this.#config.fields, this.#config.userData);

    const emits = this.#config.emits;

    if (emits.includes('start')) {
      this.#listeners.push(['focusin', this.#onInteract, false], ['input', this.#onInteract, false]);
    }

    if (emits.includes('submit')) {
      this.#listeners.push(['submit', this.#onSubmit, false]);
    }

    if (emits.includes('context')) {
      this.#listeners.push(['submit', this.#onContext, true]);
    }

    if (this.#config.mode === 'delegate') {
      this.#attach(document);
    }

    if (emits.includes('impression') && typeof IntersectionObserver !== 'undefined') {
      // Fine-grained steps so tall forms keep reporting while scrolling, which
      // lets the viewport-coverage rule be evaluated.
      const steps = [this.#config.impressionThreshold];

      for (let i = 0; i <= 20; i++) {
        steps.push(i / 20);
      }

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
   * `extra` is shallow-merged into the payload before `onBeforeEmit`. Returns
   * the payload, or `false` if the type is invalid or the emit was cancelled.
   * If `onBeforeEmit` throws, the error is logged and the original payload is
   * pushed.
   */
  emit(type: EventType, form: HTMLFormElement, extra?: EmitExtra): Payload | false
  {
    // Callers are often plain JS (GTM tags), where the types aren't enforced.
    if (!EVENT_TYPES.includes(type)) {
      this.#log('Invalid event type, emit ignored:', type);
      return false;
    }

    const config = this.#config;

    const build = () => ({
      event: `${config.namespace}.form_${type}`,
      'gtm.element': form,
      ...this.#formMeta(type, form),
      ...extra,
    }) as Payload;

    let payload = build();

    if (config.onBeforeEmit) {
      try {
        const result = config.onBeforeEmit(type, form, payload);

        if (result === false) {
          this.#log('Emit cancelled by onBeforeEmit:', payload.event);
          return false;
        }

        if (result) {
          payload = result;
        }
      } catch (error) {
        this.#logError('onBeforeEmit', error);
        payload = build(); // the callback may have half-modified the first one
      }
    }

    const w = window as any;
    (w[config.dataLayer] = w[config.dataLayer] || []).push(payload);
    this.#log('Emitted:', payload);

    return payload;
  }

  /**
   * Stops all tracking: removes listeners, disconnects observers, clears
   * pending timers, and forgets every tracked form.
   */
  destroy(): void
  {
    // 1. Event listeners.
    document.removeEventListener('DOMContentLoaded', this.#init);
    document.removeEventListener('visibilitychange', this.#onVisibility);
    this.#detach(document);
    this.#directForms.forEach((ref) => {
      const form = ref.deref();

      if (form) {
        this.#detach(form);
      }
    });

    // 2. Observers.
    this.#observer?.disconnect();
    this.#observer = null;
    this.#io?.disconnect();
    this.#io = null;

    // 3. Pending timers.
    clearTimeout(this.#scanTimer ?? undefined);
    this.#scanTimer = null;
    this.#timers.forEach((timer) => clearTimeout(timer));
    this.#timers.clear();

    // 4. Tracked form state.
    this.#detected = new WeakSet();
    this.#snapshots = new WeakMap();
    this.#directForms.clear();
    this.#touched = new WeakMap();
    this.#started = new WeakSet();
    this.#impressed = new WeakSet();
    this.#inView.clear();
  }

  /**
   * Pluck mapped field values from a form. Unmapped fields and files are
   * excluded, as are empty values; repeated values (checkboxes,
   * multi-selects) are comma-joined. `fields` that look like user data are
   * moved to `user_data` or dropped.
   */
  static getFields(form: HTMLFormElement, fields: FieldConfig[], userData: UserDataFieldConfig[] = []): ExtractedFields
  {
    return Conformalizer.#extract(form, Conformalizer.#resolveFields(fields, userData));
  }

  /**
   * Works out where each configured field goes. `userData` wins if a key is in
   * both arrays. Problems are always logged, even without `debug`, because the
   * field won't end up where the config says.
   */
  static #resolveFields(fields: FieldConfig[], userData: UserDataFieldConfig[]): ResolvedField[]
  {
    const resolved = new Map<string, ResolvedField>();

    userData.forEach(({ key, as }) => {
      const name = as || snakeCase(key);

      if (!USER_DATA_KEYS.includes(name)) {
        console.warn(`Conformalizer: ✘ \`${key}\` (invalid user_data key)`);
        return;
      }

      resolved.set(key, { key, name, target: 'user_data' });
    });

    const userDataFields = new Set(resolved.keys());

    fields.forEach(({ key, as, skipUserDataCheck }) => {
      if (userDataFields.has(key)) {
        return;
      }

      const name = as || snakeCase(key);
      let match: UserDataKey | null | undefined;

      if (!skipUserDataCheck) {
        match = matchUserData(snakeCase(name));

        // Also check the original name, so renaming a field can't hide it.
        if (match === undefined) {
          match = matchUserData(snakeCase(key));
        }
      }

      if (match === undefined) {
        resolved.set(key, { key, name, target: 'field_values' });
        return;
      }

      console.warn(`Conformalizer: ✘ \`${key}\` (suspected user-data)`);

      if (match) {
        resolved.set(key, { key, name: match, target: 'caught' });
      } else {
        resolved.delete(key);
      }
    });

    return Array.from(resolved.values());
  }

  /**
   * Reads the values of resolved fields from a form.
   */
  static #extract(form: HTMLFormElement, fields: ResolvedField[]): ExtractedFields
  {
    const fieldValues: FieldValues = {};
    const userData: Record<string, string> = {};
    const caught: Record<string, string> = {};

    // Building FormData walks the whole form and fires a `formdata` event on
    // it, so skip it when there is nothing to read.
    if (!fields.length) {
      return { field_values: fieldValues, user_data: userData as UserData };
    }

    const map = new Map(fields.map((field) => [field.key, field]));

    for (const [key, value] of new FormData(form)) {
      const field = map.get(key);

      // Empty values are never emitted.
      if (!field || typeof value !== 'string' || !value.trim()) {
        continue;
      }

      const { name, target } = field;

      if (target === 'caught') {
        // The first valid value wins: joining e.g. an email and its
        // confirmation would make both useless.
        if (!Object.hasOwn(caught, name) && isUserDataValue(name, value)) {
          caught[name] = value;
        }

        continue;
      }

      const values = target === 'user_data' ? userData : fieldValues;
      values[name] = Object.hasOwn(values, name) ? `${values[name]},${value}` : value;
    }

    // Merged last, so `userData` fields win whatever their order in the form.
    return { field_values: fieldValues, user_data: { ...caught, ...userData } as UserData };
  }

  /**
   * Detects all matching forms, then watches the DOM for new ones.
   */
  #init = (): void =>
  {
    this.#scan();

    this.#observer = new MutationObserver((mutations) => {
      // A pending scan will cover these too. It isn't postponed, so a
      // constantly changing page can't hold off detection.
      if (this.#scanTimer !== null) {
        return;
      }

      // Rescan rather than inspect added nodes: a `:has()` selector can start
      // matching an existing form when fields are injected into it later.
      // Text-only changes are ignored.
      if (mutations.some((m) => Array.from(m.addedNodes).some((node) => node.nodeType === 1))) {
        this.#scanTimer = setTimeout(() => this.#scan(), SCAN_DELAY);
      }
    });

    this.#observer.observe(document.documentElement, { childList: true, subtree: true });
  };

  /**
   * Detects every form in the document that matches the selector. Only forms
   * that haven't been detected yet are tested.
   */
  #scan(): void
  {
    this.#scanTimer = null;

    // Copied because `document.forms` is live and callbacks may change the DOM.
    Array.from(document.forms).forEach((form) => {
      if (!this.#detected.has(form) && form.matches(this.#config.selector)) {
        this.#detect(form);
      }
    });
  }

  /**
   * Registers a form once per instance: snapshots its attributes, decorates it,
   * attaches direct-mode listeners, emits `form_detect`, and starts watching it
   * for impressions.
   */
  #detect(form: HTMLFormElement): void
  {
    if (this.#detected.has(form)) {
      return;
    }

    this.#detected.add(form);

    const snapshot: FormSnapshot = {};

    SNAPSHOT_ATTRS.forEach((name) => {
      snapshot[name] = form.getAttribute(name) || '';
    });

    this.#snapshots.set(form, snapshot);

    this.#decorate(form);

    if (this.#config.mode === 'direct') {
      this.#attach(form);
      this.#directForms.add(new WeakRef(form));
    }

    this.emit('detect', form);

    this.#io?.observe(form);
  }

  /**
   * Decorates a form with `data-*` attributes on detection (default
   * `data-conformalizer="<namespace>"` and
   * `data-form-provider="<provider>"`). `onBeforeDecorate` may modify the
   * attributes or return `false` to skip. If it throws, the error is logged and
   * the default is used. Existing attributes are never changed.
   */
  #decorate(form: HTMLFormElement): void
  {
    const build = (): DecorateAttrs => ({
      'data-conformalizer': this.#config.namespace,
      'data-form-provider': this.#config.provider,
    });

    let attrs = build();

    if (this.#config.onBeforeDecorate) {
      try {
        const result = this.#config.onBeforeDecorate(form, attrs);

        if (result === false) {
          return;
        }

        if (result) {
          attrs = result;
        }
      } catch (error) {
        this.#logError('onBeforeDecorate', error);
        attrs = build(); // the callback may have half-modified the first one
      }
    }

    for (const name in attrs) {
      if (name.startsWith('data-') && !form.hasAttribute(name)) {
        form.setAttribute(name, String(attrs[name]));
      }
    }
  }

  /**
   * Builds the form part of a payload: form metadata and `field_values`, plus
   * `user_data` for the events that carry it (see USER_DATA_EVENTS) and the
   * configured impression thresholds for `form_impression`. `id`,
   * `name`, `provider` and `action` can be set with `data-form-*` attributes (`id` also
   * with `data-formid`, which some form tools use).
   */
  #formMeta(type: EventType, form: HTMLFormElement): PayloadBody
  {
    const config = this.#config;
    const snapshot = this.#snapshots.get(form);

    // getAttribute avoids named controls (e.g. <input name="id">) shadowing form
    // properties. Falls back to the detect-time value if the attribute was
    // removed or emptied since (e.g. AJAX form scripts clearing `action`).
    const attr = (name: string) => form.getAttribute(name) || snapshot?.[name] || '';
    const data = (name: string) => form.getAttribute(`data-form-${name}`);

    // User data fields aren't even read for events that don't carry them.
    const withUserData = USER_DATA_EVENTS.includes(type);
    const fields = withUserData ? this.#fields : this.#fields.filter((field) => field.target === 'field_values');
    const { field_values, user_data } = Conformalizer.#extract(form, fields);

    const meta: FormMeta = {
      id: data('id') || form.getAttribute('data-formid') || attr('id') || UNKNOWN_ID,
      name: data('name') || attr('name'),
      provider: data('provider') || config.provider,
      action: data('action') || attr('action'),
      method: (attr('method') || 'get').toLowerCase(),
      field_values,
    };

    if (type === 'impression') {
      meta.impression = {
        threshold: config.impressionThreshold,
        duration: config.impressionDuration,
      };
    }

    return withUserData ? { form: meta, user_data } : { form: meta };
  }

  /**
   * Resolves the tracked form for an event (detecting it if needed), or null
   * if it doesn't match the selector. Once detected, a form stays tracked even
   * if it stops matching (e.g. a multi-step form that swaps its fields).
   */
  #formFor(e: Event): HTMLFormElement | null
  {
    // The target itself (submit), its owner form (handles `form="id"` controls
    // outside the <form>), or the nearest ancestor form.
    const target = e.target as HTMLInputElement | null;
    const form = target?.tagName === 'FORM'
      ? target as unknown as HTMLFormElement
      : target?.form || target?.closest?.('form');

    if (!form) {
      return null;
    }

    if (!this.#detected.has(form)) {
      if (!form.matches(this.#config.selector)) {
        return null;
      }

      this.#detect(form);
    }

    return form;
  }

  /**
   * `focusin`/`input` handler: counts distinct touched fields and emits
   * `form_start` once `startThreshold` is reached.
   */
  #onInteract = (e: Event): void =>
  {
    const form = this.#formFor(e);

    if (!form || this.#started.has(form)) {
      return;
    }

    const control = e.target as HTMLInputElement;

    if (!control.matches(CONTROLS)) {
      return;
    }

    // Interacting proves the form was seen.
    this.#impress(form);

    let touched = this.#touched.get(form);

    if (!touched) {
      touched = new Set();
      this.#touched.set(form, touched);
    }

    touched.add(control.name || control);

    if (touched.size >= this.#config.startThreshold) {
      this.#started.add(form);
      this.#touched.delete(form);
      this.emit('start', form);
    }
  };

  /**
   * Bubble-phase `submit` handler: emits `form_submit`.
   */
  #onSubmit = (e: Event): void =>
  {
    const form = this.#formFor(e);

    if (!form) {
      return;
    }

    this.#impress(form);
    this.emit('submit', form);
  };

  /**
   * Capture-phase `submit` handler: emits `form_context` ahead of the site's
   * own submit handlers.
   */
  #onContext = (e: Event): void =>
  {
    const form = this.#formFor(e);

    if (!form) {
      return;
    }

    this.#impress(form);
    this.emit('context', form);
  };

  /**
   * IntersectionObserver callback: tracks which forms count as visible and
   * starts or stops their impression timers.
   */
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

  /**
   * Visible = at least `impressionThreshold` of the form, or (for forms taller
   * than the screen) its visible part spans that fraction of the viewport's
   * height. Height, not area: forms are usually much narrower than the viewport.
   */
  #isVisible(entry: IntersectionObserverEntry): boolean
  {
    if (!entry.isIntersecting) {
      return false;
    }

    const t = this.#config.impressionThreshold;
    const viewportHeight = entry.rootBounds?.height || innerHeight; // rootBounds is null in cross-origin iframes

    return entry.intersectionRatio >= t || entry.intersectionRect.height / viewportHeight >= t;
  }

  /**
   * `visibilitychange` handler. Hidden tabs don't count: timers reset while
   * hidden and restart for forms still in view once visible.
   */
  #onVisibility = (): void =>
  {
    if (document.visibilityState === 'hidden') {
      this.#inView.forEach((form) => this.#stopTimer(form));
    } else {
      this.#inView.forEach((form) => this.#startTimer(form));
    }
  };

  /**
   * Starts a form's impression timer, unless one is running or the tab is hidden.
   */
  #startTimer(form: HTMLFormElement): void
  {
    if (this.#timers.has(form) || document.visibilityState === 'hidden') {
      return;
    }

    this.#timers.set(form, setTimeout(() => this.#impress(form), this.#config.impressionDuration));
  }

  /**
   * Cancels a form's pending impression timer.
   */
  #stopTimer(form: HTMLFormElement): void
  {
    clearTimeout(this.#timers.get(form));
    this.#timers.delete(form);
  }

  /**
   * Emits `form_impression` once per form, then stops watching it. Also called
   * ahead of interactions, which prove the form was seen.
   */
  #impress(form: HTMLFormElement): void
  {
    if (!this.#io || this.#impressed.has(form)) {
      return;
    }

    this.#impressed.add(form);
    this.#stopTimer(form);
    this.#inView.delete(form);
    this.#io.unobserve(form);
    this.emit('impression', form);
  }

  /**
   * Adds this instance's event listeners to a target (document or a form).
   */
  #attach(target: EventTarget): void
  {
    this.#listeners.forEach(([type, handler, capture]) => target.addEventListener(type, handler, capture));
  }

  /**
   * Removes this instance's event listeners from a target.
   */
  #detach(target: EventTarget): void
  {
    this.#listeners.forEach(([type, handler, capture]) => target.removeEventListener(type, handler, capture));
  }

  /**
   * Logs to the console when `debug` is enabled.
   */
  #log(...args: unknown[]): void
  {
    if (this.#config?.debug) {
      console.log('[Conformalizer]', ...args);
    }
  }

  /**
   * Logs an error thrown by a config callback. Always logged, even without
   * `debug`: it's a bug in the site's config that would otherwise go unnoticed.
   */
  #logError(callback: string, error: unknown): void
  {
    console.error(`[Conformalizer] ${callback} threw an error:`, error);
  }
}

(window as any).Conformalizer = Conformalizer;

export default Conformalizer;

export type {
  ConformalizerConfig,
  DecorateAttrs,
  EmitExtra,
  EmitType,
  EventType,
  ExtractedFields,
  FieldConfig,
  FieldValues,
  FormMeta,
  ImpressionMeta,
  Mode,
  OnBeforeDecorate,
  OnBeforeEmit,
  Payload,
  UserData,
  UserDataFieldConfig,
  UserDataKey,
} from './types';
