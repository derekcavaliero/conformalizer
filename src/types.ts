export type UserDataKey =
  | 'first_name'
  | 'last_name'
  | 'email'
  | 'phone'
  | 'city'
  | 'region'
  | 'postal_code'
  | 'country'
  | 'date_of_birth'
  | 'gender';

// Events that can be opted into via `emits`. `detect` always fires.
export type EmitType = 'impression' | 'start' | 'submit' | 'context';

// `input_change` is reserved for a future version: it can be emitted manually,
// but nothing fires it automatically yet, so it isn't an EmitType.
export type EventType = 'detect' | 'input_change' | EmitType;

export type Mode = 'delegate' | 'direct';

export interface FieldConfig {
  /**
   * The field's `name` attribute.
   */
  key: string;

  /**
   * Output key. Defaults to snake_case(key).
   */
  as?: string;

  /**
   * Keep the field in `field_values` even if its name looks like user data.
   */
  skipUserDataCheck?: boolean;
}

export interface UserDataFieldConfig {
  /**
   * The field's `name` attribute.
   */
  key: string;

  /**
   * Output key. Defaults to snake_case(key), which must then be a UserDataKey.
   */
  as?: UserDataKey;
}

// Where a field's value goes. `caught` fields were mapped in `fields` but look
// like user data: they only fill `user_data` keys that are still empty.
export type FieldTarget = 'field_values' | 'user_data' | 'caught';

export interface ResolvedField {
  key: string;
  name: string; // output key
  target: FieldTarget;
}

// [pattern for a snake_case name, `user_data` key or null if there is none]
export type UserDataPattern = [pattern: RegExp, key: UserDataKey | null];

export type FieldValues = Record<string, string>;

export type UserData = Partial<Record<UserDataKey, string>>;

export interface ExtractedFields {
  field_values: FieldValues;
  user_data: UserData;
}

// The configured settings that decide what counts as an impression.
export interface ImpressionMeta {
  threshold: number; // fraction (0-1)
  duration: number; // milliseconds
}

export interface FormMeta {
  id: string;
  name: string;
  provider: string;
  action: string;
  method: string;
  field_values: FieldValues;
  impression?: ImpressionMeta; // `impression` only
}

// Everything in a payload except `event`, built from the form. Defined
// explicitly: `Omit<Payload, 'event'>` would collapse to the index signature.
export interface PayloadBody {
  form: FormMeta;
  user_data?: UserData; // `context` and `submit` only
}

export interface Payload extends PayloadBody {
  event: string;
  [key: string]: unknown;
}

// Extra keys shallow-merged into a payload by manual `emit()`.
export type EmitExtra = Record<string, unknown>;

export type DecorateAttrs = Record<string, string>;

export type OnBeforeDecorate = (
  form: HTMLFormElement,
  attrs: DecorateAttrs,
) => DecorateAttrs | false | void;

export type OnBeforeEmit = (
  event: EventType,
  form: HTMLFormElement,
  payload: Payload,
) => Payload | false | void;

export interface ConformalizerConfig {
  selector: string;
  namespace?: string;
  mode?: Mode;
  emits?: EmitType[];
  provider?: string;

  /**
   * Fields for `form.field_values`. Ones that look like user data are moved to
   * `user_data` or dropped, unless `skipUserDataCheck` is set.
   */
  fields?: FieldConfig[];

  /**
   * Fields for the top-level `user_data` object.
   */
  userData?: UserDataFieldConfig[];

  /**
   * Distinct fields interacted with before `form_start` fires.
   */
  startThreshold?: number;

  /**
   * Fraction (0-1) of the form, or of the viewport's height for tall forms,
   * that must be visible for `form_impression`.
   */
  impressionThreshold?: number;

  /**
   * Milliseconds the form must stay continuously visible for `form_impression`.
   */
  impressionDuration?: number;

  /**
   * Name of the global dataLayer array.
   */
  dataLayer?: string;

  debug?: boolean;
  onBeforeDecorate?: OnBeforeDecorate | null;
  onBeforeEmit?: OnBeforeEmit | null;
}

export type ResolvedConfig = Required<ConformalizerConfig>;

// [event type, handler, capture phase]
export type Listener = [type: string, handler: (e: Event) => void, capture: boolean];

// Form attributes captured at detect time (see SNAPSHOT_ATTRS).
export type FormSnapshot = Record<string, string>;

// Field names (or the element itself, for unnamed controls) a user has touched.
export type TouchedFields = Set<string | Element>;

export type Timer = ReturnType<typeof setTimeout>;
