export type UserDataKey =
  | 'first_name'
  | 'last_name'
  | 'email'
  | 'phone'
  | 'address'
  | 'city'
  | 'region'
  | 'postal_code'
  | 'country'
  | 'date_of_birth'
  | 'gender';

/** Events that can be opted into. `detect` always fires. */
export type EmitType = 'impression' | 'start' | 'submit' | 'context';

export type EventType = 'detect' | EmitType;

export type Mode = 'delegate' | 'direct';

export interface FieldConfig {
  /** The field's `name` attribute. */
  key: string;
  /** Output key. Defaults to snake_case(key). Must be a UserDataKey when `userData` is true. */
  as?: string;
  /** Route the value to the top-level `user_data` object. */
  userData?: boolean;
}

export type FieldValues = Record<string, string>;

export interface FormMeta {
  id: string;
  name: string;
  provider: string;
  action: string;
  method: string;
  field_values: FieldValues;
}

export interface Payload {
  event: string;
  form: FormMeta;
  user_data: Partial<Record<UserDataKey, string>>;
  [key: string]: unknown;
}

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
  /** Distinct fields interacted with before `form_start` fires. */
  startThreshold?: number;
  /**
   * Fraction (0-1) of the form, or of the viewport's height for tall forms,
   * that must be visible for `form_impression`.
   */
  impressionThreshold?: number;
  /** Milliseconds the form must stay continuously visible for `form_impression`. */
  impressionDuration?: number;
  /** Name of the global dataLayer array. */
  dataLayer?: string;
  debug?: boolean;
  onBeforeDecorate?: OnBeforeDecorate | null;
  onBeforeEmit?: OnBeforeEmit | null;
}

export type ResolvedConfig = Required<ConformalizerConfig>;
