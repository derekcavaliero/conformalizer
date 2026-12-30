import type { UserDataKey, UserDataPattern } from './types';

export const USER_DATA_KEYS: readonly string[] = [
  'first_name',
  'last_name',
  'email',
  'phone',
  'city',
  'region',
  'postal_code',
  'country',
  'date_of_birth',
  'gender',
];

// Tested in order against snake_case names; the first match wins. Names are
// padded with `_` first, so `_city_` matches a whole word anywhere in the name.
// `null` means the field is personal but has no `user_data` key, so it's never
// emitted.
const USER_DATA_PATTERNS: readonly UserDataPattern[] = [
  [/e_?mail/, 'email'],
  [/phone|mobile|_(tel|cell)_/, 'phone'],
  [/birth|_dob_/, 'date_of_birth'],
  [/_(first|given|f)_?name_/, 'first_name'],
  [/_(last|family|sur|l)_?name_/, 'last_name'],
  [/_zip(_?code)?_|post(al)?_?code/, 'postal_code'],
  [/_city_/, 'city'],
  [/_(state|province|region)_/, 'region'],
  [/_country_/, 'country'],
  [/_(sex|gender)_/, 'gender'],
  [/_(full|middle|maiden)_?name_|^_((your|contact|customer|client)_)?name_$/, null],
  [/_(street|address|ssn|social_security|password|card_number)_/, null],
];

// Full numeric dates only: 1990-05-14, 05/14/1990, 5.14.90 and 19900514. Not
// `Date.parse`, which accepts values like "Chicago 1" and "5".
const DATE = /^(?:\d{4}([-/.])\d{1,2}\1\d{1,2}|\d{1,2}([-/.])\d{1,2}\2(?:\d{4}|\d{2})|\d{8})$/;

/**
 * Finds the `user_data` key that a snake_case name looks like. Returns `null`
 * if it looks personal but has no key, or `undefined` if it doesn't match.
 */
export const matchUserData = (name: string): UserDataKey | null | undefined =>
  USER_DATA_PATTERNS.find(([pattern]) => pattern.test(`_${name}_`))?.[1];

/**
 * Checks that a value is plausible for a `user_data` key. The name alone isn't
 * enough: `city_of_birth` isn't a date, and `email_opt_in` isn't an email.
 */
export const isUserDataValue = (key: string, value: string): boolean =>
{
  const trimmed = value.trim();

  switch (key) {
    case 'email':
      return /^[^\s@]+@[^\s@]+$/.test(trimmed);
    case 'phone':
      return trimmed.replace(/\D/g, '').length >= 7;
    case 'date_of_birth':
      return DATE.test(trimmed);
    default:
      return true;
  }
};
