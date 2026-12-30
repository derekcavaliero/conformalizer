import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';

const BUILD = readFileSync(new URL('../dist/conformalizer.js', import.meta.url), 'utf8');

const FORM = `
  <form id="contact" name="contact" action="/thanks" method="POST">
    <input name="Email" value="jane@example.com">
    <input name="PhoneNumber" value="555-0100">
    <input name="ProjectType" value="kitchen">
    <input name="FirstName" value="Jane">
    <input type="checkbox" name="Interests" value="a" checked>
    <input type="checkbox" name="Interests" value="b" checked>
    <input name="Unmapped" value="nope">
  </form>
  <form id="other"><input name="Search"></form>
`;

const SELECTOR = 'form:has(input[name="Email"]):has(input[name="PhoneNumber"])';

const FIELDS = [
  { key: 'ProjectType', as: 'project_type' },
  { key: 'Interests' },
];

const USER_DATA = [
  { key: 'Email' },
  { key: 'PhoneNumber', as: 'phone' },
  { key: 'FirstName' },
];

/**
 * Creates a fresh happy-dom window with `html` in the body and the built
 * library loaded. `beforeLoad(window)` runs before the library is evaluated.
 */
function setup(html = FORM, { beforeLoad } = {}) {
  const window = new Window({ url: 'https://example.com' });
  window.document.body.innerHTML = html;
  beforeLoad?.(window);
  window.eval(BUILD);
  const create = (config = {}) =>
    new window.Conformalizer({ selector: SELECTOR, fields: FIELDS, userData: USER_DATA, ...config });
  const events = (name = 'dataLayer') => Array.from(window[name] || [], (p) => p.event);
  const $ = (sel) => window.document.querySelector(sel);
  const submit = (form) =>
    form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  const focus = (el) => el.dispatchEvent(new window.FocusEvent('focusin', { bubbles: true }));
  const tick = () => new Promise((r) => setTimeout(r, 0));
  // Longer than the library's 100ms scan delay.
  const scanned = () => new Promise((r) => setTimeout(r, 150));
  return { window, create, events, $, submit, focus, tick, scanned };
}

test('detect fires once for matching forms on initial scan', () => {
  const { create, events } = setup();
  create();
  assert.deepEqual(events(), ['dsc.form_detect']);
});

test('detect fires for forms injected later', async () => {
  const { window, create, events, scanned } = setup('');
  create();
  assert.deepEqual(events(), []);
  window.document.body.innerHTML = FORM;
  await scanned();
  assert.deepEqual(events(), ['dsc.form_detect']);
});

test('detect fires when fields are injected into an existing form', async () => {
  const { create, events, $, scanned } = setup('<form id="late"><input name="Email"></form>');
  create();
  assert.deepEqual(events(), []);
  $('#late').insertAdjacentHTML('beforeend', '<input name="PhoneNumber">');
  await scanned();
  assert.deepEqual(events(), ['dsc.form_detect']);
});

test('non-matching forms are ignored', () => {
  const { window, create, $, submit, focus } = setup();
  create();
  focus($('#other input'));
  submit($('#other'));
  assert.equal(window.dataLayer.length, 1);
});

test('decoration: default attributes', () => {
  const { create, $ } = setup();
  create({ provider: 'hubspot' });
  assert.equal($('#contact').getAttribute('data-conformalizer'), 'dsc');
  assert.equal($('#contact').getAttribute('data-form-provider'), 'hubspot');
});

test('decoration: an existing data-form-provider is kept and used', () => {
  const { window, create, $ } = setup();
  $('#contact').setAttribute('data-form-provider', 'markup');
  create({ provider: 'configured' });
  assert.equal($('#contact').getAttribute('data-form-provider'), 'markup');
  assert.equal(window.dataLayer.at(-1).form.provider, 'markup');
});

test('decoration: the first instance to decorate a form sets its provider', () => {
  const { window, create } = setup();
  create({ namespace: 'a', provider: 'first' });
  create({ namespace: 'b', provider: 'second' });
  assert.deepEqual(Array.from(window.dataLayer, (p) => p.form.provider), ['first', 'first']);
});

test('decoration: drops non-data attrs and never overwrites existing ones', () => {
  const { create, $ } = setup();
  $('#contact').setAttribute('data-existing', 'keep');
  create({
    onBeforeDecorate: (form, attrs) => ({
      ...attrs,
      'data-existing': 'changed',
      'data-extra': 'yes',
      class: 'hacked',
      id: 'hacked',
    }),
  });
  const form = $('form');
  assert.equal(form.getAttribute('data-existing'), 'keep');
  assert.equal(form.getAttribute('data-extra'), 'yes');
  assert.equal(form.getAttribute('id'), 'contact');
  assert.equal(form.hasAttribute('class'), false);
});

test('decoration: returning false skips decoration', () => {
  const { create, $ } = setup();
  create({ onBeforeDecorate: () => false });
  assert.equal($('#contact').hasAttribute('data-conformalizer'), false);
});

test('start fires once per form', () => {
  const { create, events, $, focus } = setup();
  create();
  focus($('[name=Email]'));
  focus($('[name=PhoneNumber]'));
  focus($('[name=Email]'));
  assert.deepEqual(events(), ['dsc.form_detect', 'dsc.form_start']);
});

test('start respects startThreshold', () => {
  const { create, events, $, focus } = setup();
  create({ startThreshold: 2 });
  focus($('[name=Email]'));
  focus($('[name=Email]'));
  assert.deepEqual(events(), ['dsc.form_detect']);
  focus($('[name=PhoneNumber]'));
  assert.deepEqual(events(), ['dsc.form_detect', 'dsc.form_start']);
});

test('submit payload shape', () => {
  const { window, create, $, submit } = setup();
  create();
  submit($('#contact'));
  const { 'gtm.element': element, ...payload } = window.dataLayer.at(-1);
  assert.equal(element, $('#contact'));
  assert.deepEqual(JSON.parse(JSON.stringify(payload)), {
    event: 'dsc.form_submit',
    form: {
      id: 'contact',
      name: 'contact',
      provider: 'custom',
      action: '/thanks',
      method: 'post',
      field_values: { project_type: 'kitchen', interests: 'a,b' },
    },
    user_data: { email: 'jane@example.com', phone: '555-0100', first_name: 'Jane' },
  });
});

test('every event carries field_values, only context and submit carry user_data', () => {
  const { window, create, $, submit, focus } = setup(FORM, {
    beforeLoad(window) {
      window.IntersectionObserver = class {
        /**
         * No-op: the impression is triggered by interaction instead.
         */
        observe() {}

        /**
         * No-op.
         */
        unobserve() {}
      };
    },
  });
  create({ emits: ['impression', 'start', 'context', 'submit'] });
  focus($('[name=Email]'));
  submit($('#contact'));
  const carried = Array.from(window.dataLayer, (p) => [p.event, p.form.field_values.project_type, 'user_data' in p].join(' '));
  assert.deepEqual(carried, [
    'dsc.form_detect kitchen false',
    'dsc.form_impression kitchen false',
    'dsc.form_start kitchen false',
    'dsc.form_context kitchen true',
    'dsc.form_submit kitchen true',
  ]);
});

test('invalid userData keys are ignored', () => {
  const { window, create, $, submit } = setup();
  create({ userData: [{ key: 'Email', as: 'mail' }] });
  submit($('#contact'));
  assert.deepEqual({ ...window.dataLayer.at(-1).user_data }, {});
});

test('address is not a userData key, and is not emitted anywhere', () => {
  const { window, create, $, submit } = setup('<form><input name="Street Address" value="1 Main St"></form>');
  create({ selector: 'form', userData: [{ key: 'Street Address', as: 'address' }] });
  submit($('form'));
  Array.from(window.dataLayer).forEach(({ 'gtm.element': element, ...payload }) => {
    assert.equal(JSON.stringify(payload).includes('1 Main St'), false);
  });
});

test('context fires before bubble-phase submit handlers', () => {
  const { window, create, events, $, submit } = setup();
  create({ emits: ['context'] });
  $('#contact').addEventListener('submit', () => window.dataLayer.push({ event: 'site_submit' }));
  submit($('#contact'));
  assert.deepEqual(events(), ['dsc.form_detect', 'dsc.form_context', 'site_submit']);
});

test('onBeforeEmit can modify the payload', () => {
  const { window, create, $, submit } = setup();
  create({
    onBeforeEmit: (event, form, payload) => {
      payload.form.provider = `${event}:${form.id}`;
      return payload;
    },
  });
  submit($('#contact'));
  assert.equal(window.dataLayer.at(-1).form.provider, 'submit:contact');
});

test('onBeforeEmit returning false cancels the push', () => {
  const { create, events, $, submit } = setup();
  create({ onBeforeEmit: (event) => (event === 'submit' ? false : undefined) });
  submit($('#contact'));
  assert.deepEqual(events(), ['dsc.form_detect']);
});

test('onBeforeEmit returning undefined keeps the original payload', () => {
  const { window, create, $, submit } = setup();
  create({ onBeforeEmit: () => {} });
  submit($('#contact'));
  assert.equal(window.dataLayer.at(-1).event, 'dsc.form_submit');
  assert.equal(window.dataLayer.at(-1).user_data.email, 'jane@example.com');
});

test('a throwing onBeforeEmit is logged and the original payload is pushed', async () => {
  const { window, create, events, $, submit, focus, scanned } = setup();
  const errors = [];
  window.console.error = (...args) => errors.push(args);
  create({
    onBeforeEmit: (event, form, payload) => {
      payload.form.provider = 'half-modified';
      delete payload.form.field_values.project_type;
      throw new Error('boom');
    },
  });
  focus($('[name=Email]'));
  submit($('#contact'));
  // Setup must have finished too: the observer still picks up later forms.
  window.document.body.insertAdjacentHTML('beforeend', FORM);
  await scanned();
  assert.deepEqual(events(), ['dsc.form_detect', 'dsc.form_start', 'dsc.form_submit', 'dsc.form_detect']);
  Array.from(window.dataLayer).forEach((payload) => {
    assert.equal(payload.form.provider, 'custom');
    assert.equal(payload.form.field_values.project_type, 'kitchen');
  });
  assert.equal(errors.length, 4);
  assert.match(errors[0][0], /onBeforeEmit/);
  assert.equal(errors[0][1].message, 'boom');
});

test('a throwing onBeforeDecorate is logged and the default decoration is used', () => {
  const { window, create, events, $ } = setup();
  const errors = [];
  window.console.error = (...args) => errors.push(args);
  create({
    onBeforeDecorate: (form, attrs) => {
      attrs['data-half'] = 'yes';
      throw new Error('boom');
    },
  });
  assert.deepEqual(events(), ['dsc.form_detect']);
  assert.equal($('#contact').getAttribute('data-conformalizer'), 'dsc');
  assert.equal($('#contact').hasAttribute('data-half'), false);
  assert.equal(errors.length, 1);
  assert.match(errors[0][0], /onBeforeDecorate/);
});

test('direct mode survives stopPropagation', () => {
  const { create, events, $, submit } = setup();
  create({ mode: 'direct' });
  $('#contact').addEventListener('submit', (e) => e.stopPropagation());
  submit($('#contact'));
  assert.deepEqual(events(), ['dsc.form_detect', 'dsc.form_submit']);
});

test('delegate mode is blocked by stopPropagation (documents the trade-off)', () => {
  const { create, events, $, submit } = setup();
  create();
  $('#contact').addEventListener('submit', (e) => e.stopPropagation());
  submit($('#contact'));
  assert.deepEqual(events(), ['dsc.form_detect']);
});

test('manual emit merges extra', () => {
  const { window, create, $ } = setup();
  const c = create();
  c.emit('submit', $('#contact'), { lead_id: 42 });
  const payload = window.dataLayer.at(-1);
  assert.equal(payload.event, 'dsc.form_submit');
  assert.equal(payload.lead_id, 42);
  assert.equal(payload.form.id, 'contact');
});

test('manual emit accepts only the known event types', () => {
  const { create, events, $ } = setup();
  const c = create();
  const form = $('#contact');
  assert.equal(c.emit('success', form), false);
  assert.deepEqual(events(), ['dsc.form_detect']);
  ['detect', 'impression', 'start', 'input_change', 'context', 'submit'].forEach((type) => {
    assert.equal(c.emit(type, form).event, `dsc.form_${type}`);
  });
});

test('custom dataLayer name', () => {
  const { window, create, events } = setup();
  create({ dataLayer: 'customLayer' });
  assert.equal(window.dataLayer, undefined);
  assert.deepEqual(events('customLayer'), ['dsc.form_detect']);
});

test('destroy stops all events', async () => {
  const { window, create, events, $, submit, focus, scanned } = setup();
  const c = create({ emits: ['start', 'submit', 'context'] });
  c.destroy();
  focus($('[name=Email]'));
  submit($('#contact'));
  window.document.body.insertAdjacentHTML('beforeend', FORM.replace('contact', 'contact2'));
  await scanned();
  assert.deepEqual(events(), ['dsc.form_detect']);
});

test('multiple instances track the same form independently', () => {
  const { create, events, $, submit } = setup();
  create({ namespace: 'a' });
  create({ namespace: 'b' });
  submit($('#contact'));
  assert.deepEqual(events(), ['a.form_detect', 'b.form_detect', 'a.form_submit', 'b.form_submit']);
});

test('snake_case fallback for keys', () => {
  const { window, create, $, submit } = setup(
    `<form><input name="Email"><input name="PhoneNumber"><input name="Project Type" value="x"><input name="HTMLField" value="y"></form>`,
  );
  create({ fields: [{ key: 'Project Type' }, { key: 'HTMLField' }] });
  submit($('form'));
  assert.deepEqual({ ...window.dataLayer.at(-1).form.field_values }, { project_type: 'x', html_field: 'y' });
});

test('requires a selector', () => {
  const { window } = setup();
  assert.throws(() => new window.Conformalizer({}), /selector/);
});

test('start fires for controls associated via form="id" outside the form', () => {
  const { create, events, $, focus } = setup(
    `<form id="assoc"><input name="Email"><input name="PhoneNumber"></form><input id="outside" name="ProjectType" form="assoc">`,
  );
  create();
  focus($('#outside'));
  assert.deepEqual(events(), ['dsc.form_detect', 'dsc.form_start']);
});

test('empty and whitespace-only values are skipped everywhere', () => {
  const { window, create, $, submit } = setup(
    `<form id="f"><input name="Email" value=""><input name="PhoneNumber" value="   "><input name="FirstName" value="Jane"><input name="ProjectType" value=""><input name="Interests" value=" "></form>`,
  );
  create();
  submit($('#f'));
  const payload = window.dataLayer.at(-1);
  assert.deepEqual({ ...payload.user_data }, { first_name: 'Jane' });
  assert.equal('email' in payload.user_data, false);
  assert.deepEqual({ ...payload.form.field_values }, {});
});

test('form attributes fall back to the detect-time snapshot when removed later', () => {
  const { window, create, $, submit } = setup();
  create();
  const form = $('#contact');
  form.removeAttribute('action');
  form.setAttribute('method', '');
  submit(form);
  const meta = window.dataLayer.at(-1).form;
  assert.equal(meta.action, '/thanks');
  assert.equal(meta.method, 'post');
});

test('live form attributes win over the snapshot when changed', () => {
  const { window, create, $, submit } = setup();
  create();
  $('#contact').setAttribute('action', '/changed');
  submit($('#contact'));
  assert.equal(window.dataLayer.at(-1).form.action, '/changed');
});

test('data-form-* attributes win over id, name and the configured provider', () => {
  const { window, create, $, submit } = setup();
  const form = $('#contact');
  form.setAttribute('data-form-id', 'lead-1');
  form.setAttribute('data-form-name', 'Estimate Request');
  form.setAttribute('data-form-provider', 'hubspot');
  create({ provider: 'configured' });
  submit(form);
  assert.equal(window.dataLayer.length, 2);
  Array.from(window.dataLayer).forEach(({ form: meta }) => {
    assert.deepEqual([meta.id, meta.name, meta.provider], ['lead-1', 'Estimate Request', 'hubspot']);
  });
});

test('form.id: data-form-id, then data-formid, then id, then (unknown)', () => {
  const { window, create, $ } = setup();
  const form = $('#contact');
  form.setAttribute('data-form-id', 'a');
  form.setAttribute('data-formid', 'b');
  const c = create();
  const id = () => c.emit('start', form).form.id;
  assert.equal(id(), 'a');
  form.removeAttribute('data-form-id');
  assert.equal(id(), 'b');
  form.removeAttribute('data-formid');
  assert.equal(id(), 'contact');

  const bare = setup('<form><input name="Email"></form>');
  bare.create({ selector: 'form' });
  assert.equal(bare.window.dataLayer.at(-1).form.id, '(unknown)');
  assert.equal(bare.window.dataLayer.at(-1).form.name, '');
});

test('form.name uses the name attribute when there is no data-form-name', () => {
  const { window, create } = setup('<form name="quote"><input name="name" value="shadow"></form>');
  create({ selector: 'form' });
  assert.equal(window.dataLayer.at(-1).form.name, 'quote');
});

test('form.action: data-form-action wins, and covers an action that is blank at detect time', () => {
  const { window, create, $ } = setup();
  const form = $('#contact');
  form.setAttribute('action', '');
  form.setAttribute('data-form-action', '/find/contact');
  const c = create();
  assert.equal(window.dataLayer.at(-1).event, 'dsc.form_detect');
  assert.equal(window.dataLayer.at(-1).form.action, '/find/contact');
  form.setAttribute('action', '/restored');
  assert.equal(c.emit('start', form).form.action, '/find/contact');
  form.removeAttribute('data-form-action');
  assert.equal(c.emit('start', form).form.action, '/restored');
});

test('empty data-form-* attributes fall back to the usual values', () => {
  const { window, create, $ } = setup();
  ['id', 'name', 'provider', 'action'].forEach((name) => $('#contact').setAttribute(`data-form-${name}`, ''));
  create({ provider: 'configured' });
  const meta = window.dataLayer.at(-1).form;
  assert.deepEqual([meta.id, meta.name, meta.provider, meta.action], ['contact', 'contact', 'configured', '/thanks']);
});

test('data-form-* attributes from onBeforeDecorate apply from detect, and onBeforeEmit has the last word', () => {
  const { window, create } = setup();
  create({
    onBeforeDecorate: (form, attrs) => {
      attrs['data-form-name'] = 'Decorated';
      attrs['data-form-provider'] = 'decorated';
    },
    onBeforeEmit: (event, form, payload) => {
      payload.form.provider = 'callback';
    },
  });
  const { event, form: meta } = window.dataLayer.at(-1);
  assert.deepEqual([event, meta.name, meta.provider], ['dsc.form_detect', 'Decorated', 'callback']);
});

// --- user data safety net --------------------------------------------------

/**
 * Submits a form built from `[name, value]` inputs and returns its last
 * payload, every payload as JSON (without the element), and the warnings.
 */
function submitInputs(inputs, config) {
  const html = inputs.map(([name, value]) => `<input name="${name}" value="${value}">`).join('');
  const { window, create, $, submit, focus } = setup(`<form>${html}</form>`);
  const warnings = [];
  window.console.warn = (...args) => warnings.push(args.join(' '));
  create({ selector: 'form', fields: [], userData: [], ...config });
  focus($('input'));
  submit($('form'));
  const payloads = Array.from(window.dataLayer, ({ 'gtm.element': element, ...payload }) => JSON.stringify(payload));
  const { form, user_data } = window.dataLayer.at(-1);
  return { fieldValues: { ...form.field_values }, userData: { ...user_data }, payloads, warnings };
}

test('user data mapped in fields is moved to user_data, and kept off other events', () => {
  const { fieldValues, userData, payloads } = submitInputs(
    [['Email', 'jane@example.com'], ['ProjectType', 'kitchen']],
    { fields: [{ key: 'Email' }, { key: 'ProjectType' }] },
  );
  assert.deepEqual(fieldValues, { project_type: 'kitchen' });
  assert.deepEqual(userData, { email: 'jane@example.com' });
  assert.deepEqual(payloads.map((json) => json.includes('jane@example.com')), [false, false, true]); // detect, start, submit
});

test('impression does not carry caught user data', () => {
  const { create, $ } = setup();
  const { form } = create({ fields: [{ key: 'Email' }], userData: [] }).emit('impression', $('#contact'));
  assert.deepEqual({ ...form.field_values }, {});
});

test('both the output key and the original name are checked', () => {
  const { fieldValues, userData } = submitInputs(
    [['Email', 'jane@example.com'], ['input_3', '555-010-0000']],
    { fields: [{ key: 'Email', as: 'contact_method' }, { key: 'input_3', as: 'phone' }] },
  );
  assert.deepEqual(fieldValues, {});
  assert.deepEqual(userData, { email: 'jane@example.com', phone: '555-010-0000' });
});

test('userData fields win over caught ones, unless they are empty', () => {
  const config = { fields: [{ key: 'AltEmail' }], userData: [{ key: 'Email' }] };
  const alt = ['AltEmail', 'alt@example.com'];
  const main = ['Email', 'main@example.com'];
  [[alt, main], [main, alt]].forEach((inputs) => {
    const { fieldValues, userData } = submitInputs(inputs, config);
    assert.deepEqual(fieldValues, {});
    assert.deepEqual(userData, { email: 'main@example.com' });
  });
  assert.deepEqual(submitInputs([['Email', ''], alt], config).userData, { email: 'alt@example.com' });
});

test('a key in both arrays is treated as userData, without a warning', () => {
  const { fieldValues, userData, warnings } = submitInputs(
    [['Email', 'jane@example.com']],
    { fields: [{ key: 'Email' }], userData: [{ key: 'Email' }] },
  );
  assert.deepEqual(fieldValues, {});
  assert.deepEqual(userData, { email: 'jane@example.com' });
  assert.deepEqual(warnings, []);
});

test('the first valid value is used when several caught fields share a key', () => {
  const { userData } = submitInputs(
    [['EmailOptIn', 'yes'], ['Email', 'a@example.com'], ['ConfirmEmail', 'b@example.com']],
    { fields: [{ key: 'EmailOptIn' }, { key: 'Email' }, { key: 'ConfirmEmail' }] },
  );
  assert.deepEqual(userData, { email: 'a@example.com' });
});

test('birth fields that are not dates are dropped', () => {
  const inputs = [['City of Birth', 'Chicago'], ['BirthState', 'Illinois'], ['birth_country', 'US'], ['birth_month', '5']];
  const { fieldValues, userData } = submitInputs(inputs, { fields: inputs.map(([key]) => ({ key })) });
  assert.deepEqual(fieldValues, {});
  assert.deepEqual(userData, {});
});

test('date_of_birth accepts full numeric dates only', () => {
  const dob = (value) => submitInputs([['DOB', value]], { fields: [{ key: 'DOB' }] }).userData.date_of_birth;
  ['1990-05-14', '05/14/1990', '5.14.90', '19900514'].forEach((value) => {
    assert.equal(dob(value), value);
  });
  ['May 14, 1990', 'Chicago 1', '5', '1990', '60601-1234'].forEach((value) => {
    assert.equal(dob(value), undefined, value);
  });
});

test('values that do not fit, and names without a user_data key, are dropped', () => {
  const inputs = [['email_opt_in', 'yes'], ['phone_type', 'home'], ['full_name', 'Jane Doe'], ['Name', 'Jane'], ['Street Address', '1 Main St'], ['CompanyName', 'Acme']];
  const { fieldValues, userData } = submitInputs(inputs, { fields: inputs.map(([key]) => ({ key })) });
  assert.deepEqual(fieldValues, { company_name: 'Acme' });
  assert.deepEqual(userData, {});
});

test('skipUserDataCheck keeps a field in field_values', () => {
  const { fieldValues, userData, warnings } = submitInputs(
    [['PhoneModel', 'Pixel']],
    { fields: [{ key: 'PhoneModel', skipUserDataCheck: true }] },
  );
  assert.deepEqual(fieldValues, { phone_model: 'Pixel' });
  assert.deepEqual(userData, {});
  assert.deepEqual(warnings, []);
});

test('each misplaced or invalid field warns once, without its value', () => {
  const { warnings } = submitInputs(
    [['Email', 'jane@example.com'], ['FullName', 'Jane Doe'], ['Phone', '555-010-0000'], ['ProjectType', 'kitchen']],
    { fields: [{ key: 'Email' }, { key: 'FullName' }, { key: 'ProjectType' }], userData: [{ key: 'Phone', as: 'telephone' }] },
  );
  assert.deepEqual(warnings, [
    'Conformalizer: ✘ `Phone` (invalid user_data key)',
    'Conformalizer: ✘ `Email` (suspected user-data)',
    'Conformalizer: ✘ `FullName` (suspected user-data)',
  ]);
  assert.doesNotMatch(warnings.join(), /jane@|Jane Doe|555/);
});

test('static getFields has the same safety net', () => {
  const { window, $ } = setup();
  window.console.warn = () => {};
  const { field_values, user_data } = window.Conformalizer.getFields(
    $('#contact'),
    [{ key: 'Email' }, { key: 'ProjectType' }],
    [{ key: 'FirstName' }],
  );
  assert.deepEqual({ ...field_values }, { project_type: 'kitchen' });
  assert.deepEqual({ ...user_data }, { email: 'jane@example.com', first_name: 'Jane' });
});

// --- scanning and per-event work -------------------------------------------

/**
 * Counts reads of `document.forms`, which happen once per scan.
 */
function countScans(window) {
  const forms = window.document.forms;
  const counter = { scans: 0 };
  Object.defineProperty(window.document, 'forms', {
    configurable: true,
    get() {
      counter.scans++;
      return forms;
    },
  });
  return counter;
}

test('a burst of insertions causes a single scan', async () => {
  const { window, create, tick, scanned } = setup();
  create();
  const counter = countScans(window);
  for (let i = 0; i < 10; i++) {
    window.document.body.appendChild(window.document.createElement('span'));
    await tick();
  }
  await scanned();
  assert.equal(counter.scans, 1);
});

test('text-only updates do not cause a scan', async () => {
  const { window, create, scanned } = setup(`${FORM}<span id="clock">0</span>`);
  create();
  const counter = countScans(window);
  window.document.querySelector('#clock').textContent = '1';
  await scanned();
  assert.equal(counter.scans, 0);
});

test('constant insertions do not postpone detection', async () => {
  const { window, create, events } = setup('');
  create();
  window.document.body.insertAdjacentHTML('beforeend', FORM);
  const interval = setInterval(() => {
    window.document.body.appendChild(window.document.createElement('span'));
  }, 10);
  await new Promise((r) => setTimeout(r, 200));
  clearInterval(interval);
  assert.deepEqual(events(), ['dsc.form_detect']);
});

test('destroy cancels a pending scan', async () => {
  const { window, create, events, tick, scanned } = setup('');
  const c = create();
  window.document.body.innerHTML = FORM;
  await tick(); // the observer has reported, the scan is pending
  c.destroy();
  await scanned();
  assert.deepEqual(events(), []);
});

test('a selector that also matches other elements only detects forms', () => {
  const { window, create, $ } = setup('<div class="lead"></div><form class="lead"></form>');
  create({ selector: '.lead' });
  assert.equal(window.dataLayer.length, 1);
  assert.equal($('div').hasAttribute('data-conformalizer'), false);
});

test('a detected form stays tracked after it stops matching', () => {
  const { create, events, $, submit } = setup();
  create();
  $('[name=Email]').remove();
  submit($('#contact'));
  assert.deepEqual(events(), ['dsc.form_detect', 'dsc.form_submit']);
});

test('FormData is not built when no fields are mapped', () => {
  let built = 0;
  const { create, $, submit } = setup(FORM, {
    beforeLoad(window) {
      window.FormData = class extends window.FormData {
        /**
         * Counts each FormData built.
         */
        constructor(form) {
          super(form);
          built++;
        }
      };
    },
  });
  create({ fields: [], userData: [] });
  submit($('#contact'));
  assert.equal(built, 0);
  create({ fields: [], userData: [{ key: 'Email' }] });
  assert.equal(built, 0); // detect doesn't carry user_data, so there is nothing to read
  submit($('#contact'));
  assert.equal(built, 1); // the counter works
});

test('fields named like Object.prototype members are handled as plain names', () => {
  const { window, create, $, submit } = setup(
    '<form><input name="constructor" value="x"><input name="toString" value="y"></form>',
  );
  create({ selector: 'form', fields: [{ key: 'toString', as: 'valueOf' }] });
  submit($('form'));
  const values = window.dataLayer.at(-1).form.field_values;
  assert.deepEqual(Object.entries(values).map((entry) => entry.join('=')), ['valueOf=y']);
});

test('destroy detaches direct-mode listeners', () => {
  const { create, events, $, submit, focus } = setup();
  const c = create({ mode: 'direct' });
  c.destroy();
  focus($('[name=Email]'));
  submit($('#contact'));
  assert.deepEqual(events(), ['dsc.form_detect']);
});

// --- form_impression -------------------------------------------------------

/**
 * happy-dom's IntersectionObserver never reports, so a fake replaces it.
 * `show(form, ratio, { span })` reports an entry; `span` is the fraction of
 * the 1000px viewport height the visible part of the form covers.
 */
function setupImpression(html = FORM) {
  const observers = [];

  class FakeIO {
    /**
     * Records the callback and options, and registers itself in `observers`.
     */
    constructor(callback, options) {
      this.callback = callback;
      this.options = options;
      this.targets = new Set();
      observers.push(this);
    }

    /**
     * Starts reporting entries for a target.
     */
    observe(t) {
      this.targets.add(t);
    }

    /**
     * Stops reporting entries for a target.
     */
    unobserve(t) {
      this.targets.delete(t);
    }

    /**
     * Stops reporting entries for every target.
     */
    disconnect() {
      this.targets.clear();
    }
  }

  let hidden = false;
  const ctx = setup(html, {
    beforeLoad(window) {
      window.IntersectionObserver = FakeIO;
      Object.defineProperty(window.document, 'visibilityState', {
        configurable: true,
        get: () => (hidden ? 'hidden' : 'visible'),
      });
    },
  });
  const show = (form, ratio, { span = ratio * 0.1 } = {}) => {
    observers.forEach((io) => {
      if (!io.targets.has(form)) {
        return;
      }

      io.callback([{
        target: form,
        isIntersecting: ratio > 0 || span > 0,
        intersectionRatio: ratio,
        // Narrow form (300px of a 2000px-wide viewport), like a real sidebar/column layout.
        intersectionRect: { width: 300, height: 1000 * span },
        rootBounds: { width: 2000, height: 1000 },
      }], io);
    });
  };
  const setHidden = (value) => {
    hidden = value;
    ctx.window.document.dispatchEvent(new ctx.window.Event('visibilitychange'));
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const impressions = () => ctx.events().filter((e) => e.endsWith('form_impression')).length;
  return { ...ctx, observers, show, setHidden, sleep, impressions };
}

const IMP = { emits: ['impression', 'start', 'submit'], impressionDuration: 30 };

test('impression fires after the duration at or above the threshold', async () => {
  const { create, $, show, sleep, impressions, events } = setupImpression();
  create(IMP);
  show($('#contact'), 0.6);
  await sleep(10);
  assert.equal(impressions(), 0);
  await sleep(40);
  assert.deepEqual(events(), ['dsc.form_detect', 'dsc.form_impression']);
});

test('only impression carries the configured impression thresholds', () => {
  const { window, create, $, focus, submit } = setupImpression();
  create({ emits: ['impression', 'start', 'context', 'submit'], impressionThreshold: 0.33, impressionDuration: 1500 });
  focus($('[name=Email]'));
  submit($('#contact'));
  const carried = Array.from(window.dataLayer, ({ event, form }) => [
    event,
    'impression' in form,
    form.impression?.threshold,
    form.impression?.duration,
  ]);
  assert.deepEqual(carried, [
    ['dsc.form_detect', false, undefined, undefined],
    ['dsc.form_impression', true, 0.33, 1500],
    ['dsc.form_start', false, undefined, undefined],
    ['dsc.form_context', false, undefined, undefined],
    ['dsc.form_submit', false, undefined, undefined],
  ]);
});

test('impression reports the default thresholds', () => {
  const { create, $ } = setupImpression();
  const { form } = create().emit('impression', $('#contact'));
  assert.deepEqual({ ...form.impression }, { threshold: 0.5, duration: 2000 });
});

test('impression does not fire below the threshold', async () => {
  const { create, $, show, sleep, impressions } = setupImpression();
  create(IMP);
  show($('#contact'), 0.4);
  await sleep(50);
  assert.equal(impressions(), 0);
});

test('impression timer resets when the form leaves view (continuous)', async () => {
  const { create, $, show, sleep, impressions } = setupImpression();
  create(IMP);
  const form = $('#contact');
  show(form, 0.6);
  await sleep(20);
  show(form, 0.2); // dropped below threshold
  show(form, 0.6); // back in view: timer restarts
  await sleep(20);
  assert.equal(impressions(), 0); // 40ms total, but never 30ms continuous
  await sleep(25);
  assert.equal(impressions(), 1);
});

test('tall narrow forms fire via viewport height coverage', async () => {
  const { create, $, show, sleep, impressions } = setupImpression();
  create(IMP);
  // 30% of the form, 15% of the viewport's area, but 80% of its height.
  show($('#contact'), 0.3, { span: 0.8 });
  await sleep(50);
  assert.equal(impressions(), 1);
});

test('impression fires once per form and stops observing it', async () => {
  const { create, $, show, sleep, impressions, observers } = setupImpression();
  create(IMP);
  const form = $('#contact');
  show(form, 0.6);
  await sleep(50);
  assert.equal(observers[0].targets.has(form), false);
  show(form, 0.6); // no longer observed, ignored
  await sleep(50);
  assert.equal(impressions(), 1);
});

test('a hidden tab resets the timer, which restarts when visible', async () => {
  const { create, $, show, sleep, impressions, setHidden } = setupImpression();
  create(IMP);
  show($('#contact'), 0.6);
  await sleep(20);
  setHidden(true);
  await sleep(40);
  assert.equal(impressions(), 0);
  setHidden(false);
  await sleep(10);
  assert.equal(impressions(), 0); // restarted, not resumed
  await sleep(30);
  assert.equal(impressions(), 1);
});

test('forms coming into view while the tab is hidden wait for it to be visible', async () => {
  const { create, $, show, sleep, impressions, setHidden } = setupImpression();
  create(IMP);
  setHidden(true);
  show($('#contact'), 0.6);
  await sleep(50);
  assert.equal(impressions(), 0);
  setHidden(false);
  await sleep(50);
  assert.equal(impressions(), 1);
});

test('interaction before the timer fires impression immediately before start', async () => {
  const { create, $, focus, show, sleep, events } = setupImpression();
  create({ ...IMP, startThreshold: 2 });
  show($('#contact'), 0.6);
  focus($('[name=Email]')); // below startThreshold, still proves it was seen
  focus($('[name=PhoneNumber]'));
  await sleep(50);
  assert.deepEqual(events(), ['dsc.form_detect', 'dsc.form_impression', 'dsc.form_start']);
});

test('submit before the timer fires impression first, once', async () => {
  const { create, $, submit, sleep, events } = setupImpression();
  create({ ...IMP, emits: ['impression', 'submit', 'context'] });
  submit($('#contact'));
  submit($('#contact'));
  await sleep(50);
  assert.deepEqual(events(), [
    'dsc.form_detect',
    'dsc.form_impression',
    'dsc.form_context',
    'dsc.form_submit',
    'dsc.form_context',
    'dsc.form_submit',
  ]);
});

test('impression is not set up unless opted in', async () => {
  const { create, $, show, submit, sleep, observers, impressions } = setupImpression();
  create();
  assert.equal(observers.length, 0);
  show($('#contact'), 1);
  submit($('#contact'));
  await sleep(10);
  assert.equal(impressions(), 0);
});

test('impression is a no-op without IntersectionObserver', () => {
  const { create, $, submit, events } = setup(FORM, {
    beforeLoad(window) {
      window.IntersectionObserver = undefined;
    },
  });
  create(IMP);
  submit($('#contact'));
  assert.deepEqual(events(), ['dsc.form_detect', 'dsc.form_submit']);
});

test('destroy stops pending impression timers and observation', async () => {
  const { create, $, show, sleep, impressions, observers } = setupImpression();
  const c = create(IMP);
  show($('#contact'), 0.6);
  c.destroy();
  await sleep(50);
  assert.equal(impressions(), 0);
  assert.equal(observers[0].targets.size, 0);
});

test('impression threshold is included in the observer thresholds', () => {
  const { create, observers } = setupImpression();
  create({ ...IMP, impressionThreshold: 0.33 });
  assert.ok(observers[0].options.threshold.includes(0.33));
});

test('tall forms that span less than the threshold of viewport height do not fire', async () => {
  const { create, $, show, sleep, impressions } = setupImpression();
  create(IMP);
  show($('#contact'), 0.3, { span: 0.4 });
  await sleep(50);
  assert.equal(impressions(), 0);
});
