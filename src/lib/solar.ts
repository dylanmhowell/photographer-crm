import type { DayKey } from "../db/schema";

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
/** Standard sunset solar zenith angle accounting for atmospheric refraction & solar radius */
const SUNSET_ZENITH_DEG = 90.833;

export const DAY_KEYS: readonly DayKey[] = [
  "sun",
  "mon",
  "tue",
  "wed",
  "thu",
  "fri",
  "sat",
] as const;

export const DAY_LABELS: Record<DayKey, { short: string; full: string }> = {
  sun: { short: "Sun", full: "Sunday" },
  mon: { short: "Mon", full: "Monday" },
  tue: { short: "Tue", full: "Tuesday" },
  wed: { short: "Wed", full: "Wednesday" },
  thu: { short: "Thu", full: "Thursday" },
  fri: { short: "Fri", full: "Friday" },
  sat: { short: "Sat", full: "Saturday" },
};

export type LocationPreset = {
  label: string;
  latitude: number;
  longitude: number;
  timeZone: string;
};

export const LOCATION_PRESETS: readonly LocationPreset[] = [
  { label: "Denver, CO", latitude: 39.7392, longitude: -104.9903, timeZone: "America/Denver" },
  { label: "Salt Lake City, UT", latitude: 40.7608, longitude: -111.891, timeZone: "America/Denver" },
  { label: "Phoenix, AZ", latitude: 33.4484, longitude: -112.074, timeZone: "America/Phoenix" },
  { label: "Los Angeles, CA", latitude: 34.0522, longitude: -118.2437, timeZone: "America/Los_Angeles" },
  { label: "San Francisco, CA", latitude: 37.7749, longitude: -122.4194, timeZone: "America/Los_Angeles" },
  { label: "Seattle, WA", latitude: 47.6062, longitude: -122.3321, timeZone: "America/Los_Angeles" },
  { label: "Portland, OR", latitude: 45.5152, longitude: -122.6784, timeZone: "America/Los_Angeles" },
  { label: "Austin, TX", latitude: 30.2672, longitude: -97.7431, timeZone: "America/Chicago" },
  { label: "Chicago, IL", latitude: 41.8781, longitude: -87.6298, timeZone: "America/Chicago" },
  { label: "Nashville, TN", latitude: 36.1627, longitude: -86.7816, timeZone: "America/Chicago" },
  { label: "New York, NY", latitude: 40.7128, longitude: -74.006, timeZone: "America/New_York" },
  { label: "Atlanta, GA", latitude: 33.749, longitude: -84.388, timeZone: "America/New_York" },
  { label: "Miami, FL", latitude: 25.7617, longitude: -80.1918, timeZone: "America/New_York" },
  { label: "Boston, MA", latitude: 42.3601, longitude: -71.0589, timeZone: "America/New_York" },
  { label: "Honolulu, HI", latitude: 21.3069, longitude: -157.8583, timeZone: "Pacific/Honolulu" },
  { label: "Anchorage, AK", latitude: 61.2181, longitude: -149.9003, timeZone: "America/Anchorage" },
  { label: "London, UK", latitude: 51.5072, longitude: -0.1276, timeZone: "Europe/London" },
  { label: "Toronto, ON", latitude: 43.6532, longitude: -79.3832, timeZone: "America/Toronto" },
  { label: "Vancouver, BC", latitude: 49.2827, longitude: -123.1207, timeZone: "America/Vancouver" },
  { label: "Sydney, AU", latitude: -33.8688, longitude: 151.2093, timeZone: "Australia/Sydney" },
] as const;

export function defaultCoordinatesForTimezone(timeZone: string): {
  label: string;
  latitude: number;
  longitude: number;
} {
  const match = LOCATION_PRESETS.find((p) => p.timeZone === timeZone);
  if (match) {
    return { label: match.label, latitude: match.latitude, longitude: match.longitude };
  }
  return { label: "Denver, CO", latitude: 39.7392, longitude: -104.9903 };
}

export function resolveStudioCoordinates(workspace: {
  latitude?: number | null;
  longitude?: number | null;
  locationLabel?: string | null;
  timezone: string;
}): { latitude: number; longitude: number; label: string; isFallback: boolean } {
  if (
    typeof workspace.latitude === "number" &&
    Number.isFinite(workspace.latitude) &&
    typeof workspace.longitude === "number" &&
    Number.isFinite(workspace.longitude)
  ) {
    return {
      latitude: workspace.latitude,
      longitude: workspace.longitude,
      label:
        workspace.locationLabel?.trim() ||
        `${workspace.latitude.toFixed(3)}, ${workspace.longitude.toFixed(3)}`,
      isFallback: false,
    };
  }
  const fallback = defaultCoordinatesForTimezone(workspace.timezone);
  return { ...fallback, isFallback: true };
}

export type ZonedParts = {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
  hour: number; // 0-23
  minute: number; // 0-59
  second: number; // 0-59
  weekday: number; // 0=Sun..6=Sat
  dayKey: DayKey;
  dateKey: string; // YYYY-MM-DD
};

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const zonedPartsFormatters = new Map<string, Intl.DateTimeFormat>();
const timeFormatters = new Map<string, Intl.DateTimeFormat>();
const dateHeadingFormatters = new Map<string, Intl.DateTimeFormat>();
const fullDateTimeFormatters = new Map<string, Intl.DateTimeFormat>();

function getCachedFormatter(
  cache: Map<string, Intl.DateTimeFormat>,
  timeZone: string,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  let fmt = cache.get(timeZone);
  if (!fmt) {
    if (cache.size >= 64) cache.clear();
    fmt = new Intl.DateTimeFormat("en-US", { timeZone, ...options });
    cache.set(timeZone, fmt);
  }
  return fmt;
}

export function utcToZonedParts(date: Date, timeZone: string): ZonedParts {
  const formatter = getCachedFormatter(zonedPartsFormatters, timeZone, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    weekday: "short",
    hourCycle: "h23",
  });
  const parts = formatter.formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "0";
  const year = Number(get("year"));
  const month = Number(get("month"));
  const day = Number(get("day"));
  const rawHour = Number(get("hour"));
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number(get("minute"));
  const second = Number(get("second"));
  const weekday = WEEKDAY_MAP[get("weekday")] ?? 0;

  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    weekday,
    dayKey: DAY_KEYS[weekday]!,
    dateKey: formatDateKey(year, month, day),
  };
}

export function formatDateKey(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function parseDateKey(
  dateKey: string,
): { year: number; month: number; day: number } | null {
  const m = dateKey.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

export function addDaysToDateKey(dateKey: string, days: number): string {
  const parsed = parseDateKey(dateKey);
  if (!parsed) return dateKey;
  const d = new Date(Date.UTC(parsed.year, parsed.month - 1, parsed.day + days));
  return formatDateKey(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

export function weekdayForDateKey(dateKey: string): DayKey {
  const parsed = parseDateKey(dateKey);
  if (!parsed) return "mon";
  const d = new Date(Date.UTC(parsed.year, parsed.month - 1, parsed.day, 12));
  return DAY_KEYS[d.getUTCDay()]!;
}

/**
 * Convert a local wall-clock date/time in an IANA timezone to a UTC Date.
 * Uses two-pass convergence so DST transitions resolve accurately.
 */
export function zonedWallTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
  second = 0,
): Date {
  const targetAsUtcMs = Date.UTC(year, month - 1, day, hour, minute, second);
  let guess = targetAsUtcMs;

  for (let i = 0; i < 3; i++) {
    const observed = utcToZonedParts(new Date(guess), timeZone);
    const observedAsUtcMs = Date.UTC(
      observed.year,
      observed.month - 1,
      observed.day,
      observed.hour,
      observed.minute,
      observed.second,
    );
    const diffMs = targetAsUtcMs - observedAsUtcMs;
    if (diffMs === 0) break;
    guess += diffMs;
  }

  return new Date(guess);
}

/** Round a Date to the nearest N-minute mark (e.g. 15 min -> :00, :15, :30, :45). */
export function roundDateToNearestMinutes(date: Date, stepMinutes = 15): Date {
  const step = Math.max(1, Math.min(60, Math.round(stepMinutes)));
  const stepMs = step * 60_000;
  return new Date(Math.round(date.getTime() / stepMs) * stepMs);
}

/**
 * Compute exact sunset UTC timestamp for a given local calendar date and coordinates
 * using the NOAA Solar Calculations equations (accurate to ~1 minute).
 * Returns null only in polar day/night latitudes where the sun does not set.
 */
export function computeSunsetUtc(
  year: number,
  month: number,
  day: number,
  latitude: number,
  longitude: number,
  timeZone: string,
): Date | null {
  // Start from local solar noon (~12:00 local) so Julian century matches the local day.
  const localNoonUtc = zonedWallTimeToUtc(year, month, day, 12, 0, timeZone);
  const julianDay = localNoonUtc.getTime() / 86_400_000 + 2440587.5;
  const julianCentury = (julianDay - 2451545.0) / 36525.0;

  // Geometric Mean Longitude & Anomaly of the Sun (degrees)
  const geomMeanLongSun =
    (280.46646 + julianCentury * (36000.76983 + julianCentury * 0.0003032)) % 360;
  const geomMeanAnomSun =
    357.52911 + julianCentury * (35999.05029 - 0.0001537 * julianCentury);

  // Eccentricity of Earth's Orbit
  const eccentEarthOrbit =
    0.016708634 - julianCentury * (0.000042037 + 0.0000001267 * julianCentury);

  // Sun Equation of Center & True Longitude
  const sunEqOfCtr =
    Math.sin(geomMeanAnomSun * DEG2RAD) *
      (1.914602 - julianCentury * (0.004817 + 0.000014 * julianCentury)) +
    Math.sin(2 * geomMeanAnomSun * DEG2RAD) *
      (0.019993 - 0.000101 * julianCentury) +
    Math.sin(3 * geomMeanAnomSun * DEG2RAD) * 0.000289;
  const sunTrueLong = geomMeanLongSun + sunEqOfCtr;

  // Apparent Longitude
  const omega = 125.04 - 1934.136 * julianCentury;
  const sunAppLong = sunTrueLong - 0.00569 - 0.00478 * Math.sin(omega * DEG2RAD);

  // Obliquity of the Ecliptic
  const meanObliqEcliptic =
    23 +
    (26 + (21.448 - julianCentury * (46.815 + julianCentury * (0.00059 - julianCentury * 0.001813))) / 60) /
      60;
  const obliqCorr = meanObliqEcliptic + 0.00256 * Math.cos(omega * DEG2RAD);

  // Solar Declination (radians)
  const sunDeclinRad = Math.asin(
    Math.sin(obliqCorr * DEG2RAD) * Math.sin(sunAppLong * DEG2RAD),
  );

  // Equation of Time (minutes)
  const varY = Math.tan((obliqCorr / 2) * DEG2RAD) ** 2;
  const eqOfTimeMin =
    4 *
    RAD2DEG *
    (varY * Math.sin(2 * geomMeanLongSun * DEG2RAD) -
      2 * eccentEarthOrbit * Math.sin(geomMeanAnomSun * DEG2RAD) +
      4 *
        eccentEarthOrbit *
        varY *
        Math.sin(geomMeanAnomSun * DEG2RAD) *
        Math.cos(2 * geomMeanLongSun * DEG2RAD) -
      0.5 * varY * varY * Math.sin(4 * geomMeanLongSun * DEG2RAD) -
      1.25 *
        eccentEarthOrbit *
        eccentEarthOrbit *
        Math.sin(2 * geomMeanAnomSun * DEG2RAD));

  // Hour angle of sunset (degrees)
  const latRad = latitude * DEG2RAD;
  const cosHa =
    Math.cos(SUNSET_ZENITH_DEG * DEG2RAD) / (Math.cos(latRad) * Math.cos(sunDeclinRad)) -
    Math.tan(latRad) * Math.tan(sunDeclinRad);

  if (cosHa < -1 || cosHa > 1) {
    return null;
  }

  const haSunsetDeg = Math.acos(cosHa) * RAD2DEG;
  // Sunset in minutes from 00:00 UTC of the local solar noon's calendar day
  const sunsetUtcMinutes = 720 - 4 * (longitude - haSunsetDeg) - eqOfTimeMin;

  // Anchor to the UTC midnight corresponding to local noon's UTC date, then normalize
  // so the resulting sunset falls within the same local calendar day (handles UTC+12 / UTC-10 cleanly).
  const baseUtcMidnight = Date.UTC(year, month - 1, day, 0, 0, 0);
  let sunset = new Date(baseUtcMidnight + Math.round(sunsetUtcMinutes * 60_000));

  // Ensure sunset is on the requested local calendar date (adjust +-24h if UTC date rolled over).
  const targetDateKey = formatDateKey(year, month, day);
  let observed = utcToZonedParts(sunset, timeZone).dateKey;
  if (observed < targetDateKey) {
    sunset = new Date(sunset.getTime() + 86_400_000);
  } else if (observed > targetDateKey) {
    sunset = new Date(sunset.getTime() - 86_400_000);
  }

  return sunset;
}

export function formatTimeInTz(date: Date, timeZone: string): string {
  return getCachedFormatter(timeFormatters, timeZone, {
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

export function formatDateHeadingInTz(date: Date, timeZone: string): string {
  return getCachedFormatter(dateHeadingFormatters, timeZone, {
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(date);
}

export function formatFullDateTimeInTz(date: Date, timeZone: string): string {
  return getCachedFormatter(fullDateTimeFormatters, timeZone, {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

export function parseClockTime(raw: string): { hour: number; minute: number } | null {
  const m = raw.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return { hour, minute };
}

export function formatClockTime12h(clock: string): string {
  const parsed = parseClockTime(clock);
  if (!parsed) return clock;
  const suffix = parsed.hour >= 12 ? "PM" : "AM";
  const h12 = parsed.hour % 12 || 12;
  return parsed.minute === 0
    ? `${h12} ${suffix}`
    : `${h12}:${String(parsed.minute).padStart(2, "0")} ${suffix}`;
}
