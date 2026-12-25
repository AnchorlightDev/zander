/**
 * lib/webstore/shippingAddress.mjs
 *
 * Reads the shipping form for physical items and explains what is wrong with it.
 * An address never has to match a suggestion: whatever was typed is accepted
 * as long as the required parts are there.
 */

const FIELDS = {
  name: "shipName",
  email: "shipEmail",
  phone: "shipPhone",
  address1: "shipAddress1",
  address2: "shipAddress2",
  city: "shipCity",
  region: "shipRegion",
  zip: "shipZip",
  country: "shipCountry",
};

const REQUIRED = {
  name: "full name",
  email: "email",
  address1: "address line 1",
  city: "city / suburb",
  zip: "postcode",
  country: "country",
};

/** What Printify calls each part, for its own error messages. */
const PRINTIFY_FIELDS = {
  first_name: "full name",
  last_name: "full name (first and last)",
  email: "email",
  phone: "phone number",
  country: "country",
  region: "state / region",
  address1: "address line 1",
  address2: "address line 2",
  city: "city / suburb",
  zip: "postcode",
};

const regionNames = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });
const NAMED_BY_PEOPLE = { UK: "GB", USA: "US", ENGLAND: "GB", SCOTLAND: "GB", WALES: "GB", "NORTHERN IRELAND": "GB", AMERICA: "US" };

/** Codes that have a name but are not somewhere a parcel can go. */
const NOT_COUNTRIES = new Set(["ZZ", "EU", "UN", "EZ", "QO"]);

function regionName(code) {
  if (NOT_COUNTRIES.has(code)) return undefined;
  try {
    return regionNames.of(code);
  } catch {
    return undefined;
  }
}

/** Two-letter code for a country typed as a code or an English name, or null. */
export function countryCode(typed) {
  const text = String(typed ?? "").trim().toUpperCase();
  if (NAMED_BY_PEOPLE[text]) return NAMED_BY_PEOPLE[text];
  if (/^[A-Z]{2}$/.test(text)) return regionName(text) ? text : null;
  if (!text) return null;
  for (let a = 65; a <= 90; a++) {
    for (let b = 65; b <= 90; b++) {
      const code = String.fromCharCode(a, b);
      if (regionName(code)?.toUpperCase() === text) return code;
    }
  }
  return null;
}

/** Whether the shipping form was sent at all; the storefront posts without it. */
export const hasShippingForm = (body) => Object.values(FIELDS).some((field) => body?.[field] !== undefined);

/**
 * @returns {{ address: object, typed: object, error: string | null }}
 *   `address` is ready to use when `error` is null; `typed` refills the form
 */
export function readShippingAddress(body) {
  const typed = {};
  for (const [key, field] of Object.entries(FIELDS)) {
    typed[key] = typeof body?.[field] === "string" ? body[field].trim() : "";
  }
  const missing = Object.keys(REQUIRED).filter((key) => !typed[key]).map((key) => REQUIRED[key]);
  const code = countryCode(typed.country);

  let error = null;
  if (missing.length) {
    error = `Please fill in: ${missing.join(", ")}.`;
  } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(typed.email)) {
    error = "Please check your email address.";
  } else if (!code) {
    error = `We don't recognise the country "${typed.country}". Try its full name, such as Australia, or its two-letter code, such as AU.`;
  }
  return { address: { ...typed, country: code ?? typed.country.toUpperCase() }, typed, error };
}

/** Printify's own explanation of a refused request, or "" when it gave none. */
export function printifyReason(error) {
  const reason = error?.body?.errors?.reason ?? error?.body?.message;
  return typeof reason === "string" ? reason.slice(0, 300) : "";
}

/** What to tell the buyer when Printify could not price shipping. */
export function shippingQuoteError(error) {
  if (!(error?.status >= 400 && error.status < 500)) {
    return "We couldn't reach our shipping partner just now. Your details are still here, so please try again in a minute.";
  }
  const field = Object.keys(PRINTIFY_FIELDS).find((name) => new RegExp(`\\b${name}\\b`).test(printifyReason(error)));
  return field
    ? `Our shipping partner didn't accept your ${PRINTIFY_FIELDS[field]}. Please check it and try again.`
    : "Our shipping partner didn't accept that address. Please check it and try again, or contact us and we'll sort it out.";
}
