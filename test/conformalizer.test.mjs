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
  { key: 'Email', as: 'email', userData: true },
  { key: 'PhoneNumber', as: 'phone', userData: true },
  { key: 'FirstName', userData: true },
];

function setup(html = FORM) {
  const window = new Window({ url: 'https://example.com' });
  window.document.body.innerHTML = html;
  window.eval(BUILD);
  const create = (config = {}) =>
    new window.Conformalizer({ selector: SELECTOR, fields: FIELDS, ...config });
  const events = (name = 'dataLayer') => Array.from(window[name] || [], (p) => p.event);
  const $ = (sel) => window.document.querySelector(sel);
  const submit = (form) =>
    form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  const focus = (el) => el.dispatchEvent(new window.FocusEvent('focusin', { bubbles: true }));
  const tick = () => new Promise((r) => setTimeout(r, 0));
  return { window, create, events, $, submit, focus, tick };
}

test('detect fires once for matching forms on initial scan', () => {
  const { create, events } = setup();
  create();
  assert.deepEqual(events(), ['dsc.form_detect']);
});

test('detect fires for forms injected later', async () => {
  const { window, create, events, tick } = setup('');
  create();
  assert.deepEqual(events(), []);
  window.document.body.innerHTML = FORM;
  await tick();
  assert.deepEqual(events(), ['dsc.form_detect']);
});

test('detect fires when fields are injected into an existing form', async () => {
  const { window, create, events, $, tick } = setup('<form id="late"><input name="Email"></form>');
  create();
  assert.deepEqual(events(), []);
  $('#late').insertAdjacentHTML('beforeend', '<input name="PhoneNumber">');
  await tick();
  assert.deepEqual(events(), ['dsc.form_detect']);
});

test('non-matching forms are ignored', () => {
  const { window, create, $, submit, focus } = setup();
  create();
  focus($('#other input'));
  submit($('#other'));
  assert.equal(window.dataLayer.length, 1);
});

test('decoration: default attribute', () => {
  const { create, $ } = setup();
  create();
  assert.equal($('#contact').getAttribute('data-conformalizer'), 'dsc');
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
  const payload = window.dataLayer.at(-1);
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

test('invalid userData keys are ignored', () => {
  const { window, create, $, submit } = setup();
  create({ fields: [{ key: 'Email', as: 'mail', userData: true }] });
  submit($('#contact'));
  assert.deepEqual({ ...window.dataLayer.at(-1).user_data }, {});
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

test('custom dataLayer name', () => {
  const { window, create, events } = setup();
  create({ dataLayer: 'customLayer' });
  assert.equal(window.dataLayer, undefined);
  assert.deepEqual(events('customLayer'), ['dsc.form_detect']);
});

test('destroy stops all events', async () => {
  const { window, create, events, $, submit, focus, tick } = setup();
  const c = create({ emits: ['start', 'submit', 'context'] });
  c.destroy();
  focus($('[name=Email]'));
  submit($('#contact'));
  window.document.body.insertAdjacentHTML('beforeend', FORM.replace('contact', 'contact2'));
  await tick();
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
