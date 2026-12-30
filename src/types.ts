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
   * Output key. Defaults to snake_case(key). Must be a UserDataKey when
   * `userData` is true.
   */
  as?: string;

  /**
   * Route the value to the top-level `user_data` object.
   */
  userData?: boolean;
}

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
  fields?: FieldConfig[];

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
