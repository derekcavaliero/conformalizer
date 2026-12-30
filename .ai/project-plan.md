# Project Plan

## What we're building

This project is a utility library that is used for normalizing `datalayer` events, and structure for form interactions.

Ideal API design:

```javascript
new Conformalizer({
  namespace: 'dsc',
  mode: 'delegate',
  emits: ['start', 'submit'], // Other valid options are: `context`
  provider: 'custom',
  selector: 'form:has(input[name="Email"]):has(input[name="PhoneNumber"])',
  fields: [
    {
      key: 'ProjectType',
      as: 'project_type',
    },
    {
      key: 'Email',
      as: 'email',
      userData: true,
    },
    {
      key: 'PhoneNumber',
      as: 'phone',
      userData: true,
    }
  ],
  onBeforeEmit: function(event, form, payload) {
    // Perform any custom logic here to modify the payload
    return payload;
  }
});
```

The above would:

1. Configure delegated event listeners (attached to the `document`) and use guard clauses/early returns against the `selector` using `.match()` to see if the form matches the selector. 
2. Pluck the field values from the form using the `fields` configuration array. The `as` acts as a way to rename a field in the payload output if desired (defaults to the `snake_case` format of the `key` if not specified). A field can be flagged as `userData` which changes its output location and format. User data is special, it is always normalized to specific key names: `first_name`, `last_name`, `email`, `phone`, `address`, `city`, `region`, `postal_code`, `country`, `date_of_birth`, `gender`. This allows for specific normalization filters to be applied.
3. Callbacks are available to fine-tune output where needed. Specifically, `onBeforeEmit` and `onBeforeDecorate`. 
4. The above would result in the library outputting events: `dsc.form_detect`, `dsc.form_start`, `dsc.form_submit`. `form_` is prepended to each `emits` value (for consistency), and `dsc.form_detect` always fires (can't opt-out). 

### Guiding lights

1. We want a VERY small build size, no external dependencies outside our build tooling.
2. The API should be easy to use/transport site-to-site. This will often be installed via a GTM Custom HTML tag type as a "dataLayer" adapter.
3. The library needs to allow for multiple instances to account for different form providers or markup.
4. The API needs to support both dynamic event emitting, and static event emitting (developers may use this library to manually emit an event within their own business logic). Therefore our methods need to be flexible. 