# conformalizer

A tiny (~3.2 KB gzipped), dependency-free library that normalizes form interactions into consistent `dataLayer` events. It's built to be dropped into a GTM Custom HTML tag as a dataLayer adapter.

## Install (GTM Custom HTML)

```html
<script>
  /* paste dist/conformalizer.js here */
</script>
<script>
  new Conformalizer({
    namespace: 'dsc',
    emits: ['start', 'submit'],
    provider: 'custom',
    selector: 'form:has(input[name="Email"]):has(input[name="PhoneNumber"])',
    fields: [
      { key: 'ProjectType', as: 'project_type' },
    ],
    userData: [
      { key: 'Email' },
      { key: 'PhoneNumber', as: 'phone' },
    ],
  });
</script>
```

You can create multiple instances, for example one per form provider or markup pattern. Each one tracks its own state.

## Config

| Option | Default | Description |
| --- | --- | --- |
| `selector` | **required** | CSS selector a form must match. |
| `namespace` | `'dsc'` | Event prefix: `<namespace>.form_<type>`. |
| `mode` | `'delegate'` | `'delegate'` attaches listeners to `document`. `'direct'` attaches them to each detected form; use it when site scripts call `stopPropagation()`. |
| `emits` | `['start', 'submit']` | Any of `'impression'`, `'start'`, `'submit'`, `'context'`. `detect` always fires. |
| `provider` | `'custom'` | A label written to `form.provider`. A form's `data-form-provider` attribute overrides it. |
| `fields` | `[]` | Fields for `form.field_values`: `{ key, as?, skipUserDataCheck? }`. `key` is the field's `name` attribute. `as` renames it in the output (default: `snake_case(key)`). Fields that look like user data are [moved or dropped](#user-data). |
| `userData` | `[]` | Fields for `user_data`: `{ key, as? }`. The output key must be a [supported key](#user-data). |
| `startThreshold` | `1` | Number of distinct fields a user must interact with before `form_start` fires. |
| `impressionThreshold` | `0.5` | Fraction (0–1) of the form, or of the viewport's height for tall forms, that must be visible for `form_impression`. |
| `impressionDuration` | `2000` | Milliseconds the form must stay visible, without interruption, for `form_impression`. |
| `dataLayer` | `'dataLayer'` | Name of the global dataLayer array. |
| `debug` | `false` | Log payloads to the console. |
| `onBeforeDecorate` | `null` | `(form, attrs) => attrs \| false`. |
| `onBeforeEmit` | `null` | `(event, form, payload) => payload \| false \| undefined`. |

If `onBeforeDecorate` or `onBeforeEmit` throws, the error is always logged with `console.error` (even without `debug`) and tracking continues with the original, unmodified attributes or payload. If you use `onBeforeEmit` to cancel events or remove data, handle errors inside the callback.

## Events

- **`form_detect`** fires once per form per instance: on the initial scan, when a `MutationObserver` sees a matching form appear (including when fields are injected into an existing form and it starts matching a `:has()` selector), or on the first interaction with a form that hasn't been seen yet.
  - DOM insertions are batched into one scan at most every 100 ms, so `form_detect` can lag an injected form by about that long. In `direct` mode, listeners are attached at the same moment.
  - Once detected, a form stays tracked even if it stops matching `selector` (for example, a multi-step form that swaps its fields).
- **`form_impression`** fires once per form, when the form stays at least `impressionThreshold` visible for `impressionDuration` ms without interruption.
  - The timer resets if the form drops below the threshold, and resets while the tab is hidden.
  - A form taller than the screen also counts as visible when its visible part spans `impressionThreshold` of the viewport's **height**. Height is used instead of area because forms are usually much narrower than the viewport.
  - If the user interacts with or submits the form first, `form_impression` fires immediately before that event, so a start or submit is never recorded without an impression.
  - It uses `IntersectionObserver`, and does nothing where that isn't available.
- **`form_start`** fires once per form, after `startThreshold` distinct fields receive `focusin` or `input`.
- **`form_submit`** fires on the native `submit` event, in the bubble phase.
- **`form_context`** fires on `submit` in the **capture phase**, before the site's own submit handlers run. Use it to *enrich* sites that already push their own submit events without context: GTM's data model merges `form` and `user_data`, so tags triggered by the site's later event can read them.

  > Don't use `form_context` as a conversion trigger. It fires before validation and before any of the site's handlers, so it marks a submit *attempt*. Trigger on the site's own event (or `form_submit`), and read the context variables from there.

## Payload

```js
{
  event: 'dsc.form_submit',
  'gtm.element': <form>, // the form element itself
  form: {
    id: 'contact',
    name: 'contact',
    provider: 'custom',
    action: '/thanks',
    method: 'post',
    field_values: { project_type: 'kitchen' },
  },
  user_data: { email: 'jane@example.com', phone: '555-0100' },
}
```

- `gtm.element` is the form element, so GTM's built-in Form variables (Form ID, Form Classes, Form Element, etc.) work with Conformalizer events. It's a DOM reference, not plain data: don't send it to tags as a value.
- `form.field_values` is included on every event. `user_data` is only included on `form_context` and `form_submit`; on other events the key is absent, so check the event type before reading it in `onBeforeEmit`.
- `form_impression` also includes the configured `impressionThreshold` and `impressionDuration` as `form.impression.threshold` (fraction, e.g. `0.5`) and `form.impression.duration` (milliseconds, e.g. `2000`). They're the settings, not measurements: an impression triggered early by an interaction reports the same values. Other events don't push `form.impression`, but GTM's data model keeps it after the impression, so later tags on the page can read it too.
- Values are read with `FormData`. Only mapped fields are included, empty or whitespace-only values are skipped, repeated values (checkboxes, multi-selects) are comma-joined, and files are skipped.
- `form.id`, `form.name`, `form.provider` and `form.action` use the first non-empty value, in this order (`onBeforeEmit` can still override them):

  | Key | Order |
  | --- | --- |
  | `form.id` | `data-form-id`, `data-formid`, `id`, then `'(unknown)'` |
  | `form.name` | `data-form-name`, `name`, then an empty string |
  | `form.provider` | `data-form-provider`, then the configured `provider` |
  | `form.action` | `data-form-action`, `action`, then an empty string |

  > Some form tools set `data-form-id` or `data-formid` themselves. On those forms, `form.id` is that value rather than the element's `id`.
- `id`, `name`, `action` and `method` are read when the event fires. If an attribute is empty or missing by then (for example an AJAX form script clears `action`), the value saved when the form was detected is used.

## User data

Map personal data in `userData`, not `fields`. The output key (`as`, or `snake_case(key)`) must be one of: `first_name`, `last_name`, `email`, `phone`, `city`, `region`, `postal_code`, `country`, `date_of_birth`, `gender`. Fields with any other key are ignored, with a console warning. Values are not normalized yet.

As a safety net, `fields` entries whose `key` or `as` looks like user data never reach `form.field_values`, on any event:

- If the name matches a `user_data` key, the value is moved there on the events that carry `user_data`, unless a `userData` field already filled that key. If several such fields match the same key, the first valid value is used.
- `email`, `phone` and `date_of_birth` values must also look like an email address, a phone number (at least 7 digits) or a full numeric date (`1990-05-14`, `05/14/1990`). Otherwise they're dropped, so a "City of Birth" field never becomes `date_of_birth`.
- Names that look personal but have no `user_data` key (for example `full_name`, `street_address`, `password`) are dropped.

Each affected field logs a `console.warn` (``Conformalizer: ✘ `Email` (suspected user-data)``) when the instance is created, even without `debug`. To fix it, map the field in `userData`. If a field is caught by mistake, set `skipUserDataCheck` to keep it in `field_values`:

```js
fields: [{ key: 'PhoneModel', skipUserDataCheck: true }]
```

> This is a guardrail, not a guarantee. It can't recognize opaque names (`input_3`) or personal data typed into a free-text field, and it can't tell whose details a field holds (`referral_email`).

## Decoration

Detected forms get `data-conformalizer="<namespace>"` and, unless the form already has one, `data-form-provider="<provider>"`. `onBeforeDecorate` can return a different attribute map, or `false` to skip decoration. Only `data-*` attributes are applied, and existing attributes are never overwritten.

Use it with the `data-form-*` attributes to set form details without `onBeforeEmit`:

```js
onBeforeDecorate: function (form, attrs) {
  var input = form.querySelector('[name="FormName"]');
  if (input && input.value) { attrs['data-form-name'] = input.value; }
  return attrs;
}
```

Attributes are written once, when the form is detected, and are shared by every instance tracking that form. If several instances track the same form, the first one to detect it sets `data-form-provider`, and all of them report that provider. For values that change later, use `onBeforeEmit`.

## Manual emitting

```js
const c = new Conformalizer({ ... });
c.emit('submit', formEl, { lead_id: 42 }); // `extra` is shallow-merged into the payload
c.destroy();                               // removes listeners and the observer
Conformalizer.version;
```

`emit()` accepts only `'detect'`, `'impression'`, `'start'`, `'input_change'`, `'context'` and `'submit'`. `input_change` is reserved for a future version: you can emit it manually, but it never fires automatically and has no effect in `emits`. Any other type is ignored and returns `false` (logged when `debug` is on). It also returns `false` when `onBeforeEmit` cancels the event; otherwise it returns the payload.

## Development

```sh
npm run dev        # watch build (unminified, inline sourcemap)
npm run build      # dist/conformalizer.js
npm run typecheck
npm test           # build + node --test with happy-dom
```

Open `test/fixture.html` in a browser after building to check events by hand.
