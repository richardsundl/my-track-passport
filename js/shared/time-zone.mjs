// IANA region-qualified Zone and Link identifiers from tzdata2026b.
// Kept separate from host support so older tzdb builds cannot misclassify a known ID.
const knownZones = new Set(`
Africa/Abidjan Africa/Accra Africa/Addis_Ababa Africa/Algiers Africa/Asmara
Africa/Asmera Africa/Bamako Africa/Bangui Africa/Banjul Africa/Bissau
Africa/Blantyre Africa/Brazzaville Africa/Bujumbura Africa/Cairo Africa/Casablanca
Africa/Ceuta Africa/Conakry Africa/Dakar Africa/Dar_es_Salaam Africa/Djibouti
Africa/Douala Africa/El_Aaiun Africa/Freetown Africa/Gaborone Africa/Harare
Africa/Johannesburg Africa/Juba Africa/Kampala Africa/Khartoum Africa/Kigali
Africa/Kinshasa Africa/Lagos Africa/Libreville Africa/Lome Africa/Luanda
Africa/Lubumbashi Africa/Lusaka Africa/Malabo Africa/Maputo Africa/Maseru
Africa/Mbabane Africa/Mogadishu Africa/Monrovia Africa/Nairobi Africa/Ndjamena
Africa/Niamey Africa/Nouakchott Africa/Ouagadougou Africa/Porto-Novo Africa/Sao_Tome
Africa/Timbuktu Africa/Tripoli Africa/Tunis Africa/Windhoek America/Adak
America/Anchorage America/Anguilla America/Antigua America/Araguaina America/Argentina/Buenos_Aires
America/Argentina/Catamarca America/Argentina/ComodRivadavia America/Argentina/Cordoba America/Argentina/Jujuy America/Argentina/La_Rioja
America/Argentina/Mendoza America/Argentina/Rio_Gallegos America/Argentina/Salta America/Argentina/San_Juan America/Argentina/San_Luis
America/Argentina/Tucuman America/Argentina/Ushuaia America/Aruba America/Asuncion America/Atikokan
America/Atka America/Bahia America/Bahia_Banderas America/Barbados America/Belem
America/Belize America/Blanc-Sablon America/Boa_Vista America/Bogota America/Boise
America/Buenos_Aires America/Cambridge_Bay America/Campo_Grande America/Cancun America/Caracas
America/Catamarca America/Cayenne America/Cayman America/Chicago America/Chihuahua
America/Ciudad_Juarez America/Coral_Harbour America/Cordoba America/Costa_Rica America/Coyhaique
America/Creston America/Cuiaba America/Curacao America/Danmarkshavn America/Dawson
America/Dawson_Creek America/Denver America/Detroit America/Dominica America/Edmonton
America/Eirunepe America/El_Salvador America/Ensenada America/Fort_Nelson America/Fort_Wayne
America/Fortaleza America/Glace_Bay America/Godthab America/Goose_Bay America/Grand_Turk
America/Grenada America/Guadeloupe America/Guatemala America/Guayaquil America/Guyana
America/Halifax America/Havana America/Hermosillo America/Indiana/Indianapolis America/Indiana/Knox
America/Indiana/Marengo America/Indiana/Petersburg America/Indiana/Tell_City America/Indiana/Vevay America/Indiana/Vincennes
America/Indiana/Winamac America/Indianapolis America/Inuvik America/Iqaluit America/Jamaica
America/Jujuy America/Juneau America/Kentucky/Louisville America/Kentucky/Monticello America/Knox_IN
America/Kralendijk America/La_Paz America/Lima America/Los_Angeles America/Louisville
America/Lower_Princes America/Maceio America/Managua America/Manaus America/Marigot
America/Martinique America/Matamoros America/Mazatlan America/Mendoza America/Menominee
America/Merida America/Metlakatla America/Mexico_City America/Miquelon America/Moncton
America/Monterrey America/Montevideo America/Montreal America/Montserrat America/Nassau
America/New_York America/Nipigon America/Nome America/Noronha America/North_Dakota/Beulah
America/North_Dakota/Center America/North_Dakota/New_Salem America/Nuuk America/Ojinaga America/Panama
America/Pangnirtung America/Paramaribo America/Phoenix America/Port_of_Spain America/Port-au-Prince
America/Porto_Acre America/Porto_Velho America/Puerto_Rico America/Punta_Arenas America/Rainy_River
America/Rankin_Inlet America/Recife America/Regina America/Resolute America/Rio_Branco
America/Rosario America/Santa_Isabel America/Santarem America/Santiago America/Santo_Domingo
America/Sao_Paulo America/Scoresbysund America/Shiprock America/Sitka America/St_Barthelemy
America/St_Johns America/St_Kitts America/St_Lucia America/St_Thomas America/St_Vincent
America/Swift_Current America/Tegucigalpa America/Thule America/Thunder_Bay America/Tijuana
America/Toronto America/Tortola America/Vancouver America/Virgin America/Whitehorse
America/Winnipeg America/Yakutat America/Yellowknife Antarctica/Casey Antarctica/Davis
Antarctica/DumontDUrville Antarctica/Macquarie Antarctica/Mawson Antarctica/McMurdo Antarctica/Palmer
Antarctica/Rothera Antarctica/South_Pole Antarctica/Syowa Antarctica/Troll Antarctica/Vostok
Arctic/Longyearbyen Asia/Aden Asia/Almaty Asia/Amman Asia/Anadyr
Asia/Aqtau Asia/Aqtobe Asia/Ashgabat Asia/Ashkhabad Asia/Atyrau
Asia/Baghdad Asia/Bahrain Asia/Baku Asia/Bangkok Asia/Barnaul
Asia/Beirut Asia/Bishkek Asia/Brunei Asia/Calcutta Asia/Chita
Asia/Choibalsan Asia/Chongqing Asia/Chungking Asia/Colombo Asia/Dacca
Asia/Damascus Asia/Dhaka Asia/Dili Asia/Dubai Asia/Dushanbe
Asia/Famagusta Asia/Gaza Asia/Harbin Asia/Hebron Asia/Ho_Chi_Minh
Asia/Hong_Kong Asia/Hovd Asia/Irkutsk Asia/Istanbul Asia/Jakarta
Asia/Jayapura Asia/Jerusalem Asia/Kabul Asia/Kamchatka Asia/Karachi
Asia/Kashgar Asia/Kathmandu Asia/Katmandu Asia/Khandyga Asia/Kolkata
Asia/Krasnoyarsk Asia/Kuala_Lumpur Asia/Kuching Asia/Kuwait Asia/Macao
Asia/Macau Asia/Magadan Asia/Makassar Asia/Manila Asia/Muscat
Asia/Nicosia Asia/Novokuznetsk Asia/Novosibirsk Asia/Omsk Asia/Oral
Asia/Phnom_Penh Asia/Pontianak Asia/Pyongyang Asia/Qatar Asia/Qostanay
Asia/Qyzylorda Asia/Rangoon Asia/Riyadh Asia/Saigon Asia/Sakhalin
Asia/Samarkand Asia/Seoul Asia/Shanghai Asia/Singapore Asia/Srednekolymsk
Asia/Taipei Asia/Tashkent Asia/Tbilisi Asia/Tehran Asia/Tel_Aviv
Asia/Thimbu Asia/Thimphu Asia/Tokyo Asia/Tomsk Asia/Ujung_Pandang
Asia/Ulaanbaatar Asia/Ulan_Bator Asia/Urumqi Asia/Ust-Nera Asia/Vientiane
Asia/Vladivostok Asia/Yakutsk Asia/Yangon Asia/Yekaterinburg Asia/Yerevan
Atlantic/Azores Atlantic/Bermuda Atlantic/Canary Atlantic/Cape_Verde Atlantic/Faeroe
Atlantic/Faroe Atlantic/Jan_Mayen Atlantic/Madeira Atlantic/Reykjavik Atlantic/South_Georgia
Atlantic/St_Helena Atlantic/Stanley Australia/ACT Australia/Adelaide Australia/Brisbane
Australia/Broken_Hill Australia/Canberra Australia/Currie Australia/Darwin Australia/Eucla
Australia/Hobart Australia/LHI Australia/Lindeman Australia/Lord_Howe Australia/Melbourne
Australia/North Australia/NSW Australia/Perth Australia/Queensland Australia/South
Australia/Sydney Australia/Tasmania Australia/Victoria Australia/West Australia/Yancowinna
Brazil/Acre Brazil/DeNoronha Brazil/East Brazil/West Canada/Atlantic
Canada/Central Canada/Eastern Canada/Mountain Canada/Newfoundland Canada/Pacific
Canada/Saskatchewan Canada/Yukon Chile/Continental Chile/EasterIsland Etc/GMT
Etc/GMT-0 Etc/GMT-1 Etc/GMT-10 Etc/GMT-11 Etc/GMT-12
Etc/GMT-13 Etc/GMT-14 Etc/GMT-2 Etc/GMT-3 Etc/GMT-4
Etc/GMT-5 Etc/GMT-6 Etc/GMT-7 Etc/GMT-8 Etc/GMT-9
Etc/GMT+0 Etc/GMT+1 Etc/GMT+10 Etc/GMT+11 Etc/GMT+12
Etc/GMT+2 Etc/GMT+3 Etc/GMT+4 Etc/GMT+5 Etc/GMT+6
Etc/GMT+7 Etc/GMT+8 Etc/GMT+9 Etc/GMT0 Etc/Greenwich
Etc/UCT Etc/Universal Etc/UTC Etc/Zulu Europe/Amsterdam
Europe/Andorra Europe/Astrakhan Europe/Athens Europe/Belfast Europe/Belgrade
Europe/Berlin Europe/Bratislava Europe/Brussels Europe/Bucharest Europe/Budapest
Europe/Busingen Europe/Chisinau Europe/Copenhagen Europe/Dublin Europe/Gibraltar
Europe/Guernsey Europe/Helsinki Europe/Isle_of_Man Europe/Istanbul Europe/Jersey
Europe/Kaliningrad Europe/Kiev Europe/Kirov Europe/Kyiv Europe/Lisbon
Europe/Ljubljana Europe/London Europe/Luxembourg Europe/Madrid Europe/Malta
Europe/Mariehamn Europe/Minsk Europe/Monaco Europe/Moscow Europe/Nicosia
Europe/Oslo Europe/Paris Europe/Podgorica Europe/Prague Europe/Riga
Europe/Rome Europe/Samara Europe/San_Marino Europe/Sarajevo Europe/Saratov
Europe/Simferopol Europe/Skopje Europe/Sofia Europe/Stockholm Europe/Tallinn
Europe/Tirane Europe/Tiraspol Europe/Ulyanovsk Europe/Uzhgorod Europe/Vaduz
Europe/Vatican Europe/Vienna Europe/Vilnius Europe/Volgograd Europe/Warsaw
Europe/Zagreb Europe/Zaporozhye Europe/Zurich Indian/Antananarivo Indian/Chagos
Indian/Christmas Indian/Cocos Indian/Comoro Indian/Kerguelen Indian/Mahe
Indian/Maldives Indian/Mauritius Indian/Mayotte Indian/Reunion Mexico/BajaNorte
Mexico/BajaSur Mexico/General Pacific/Apia Pacific/Auckland Pacific/Bougainville
Pacific/Chatham Pacific/Chuuk Pacific/Easter Pacific/Efate Pacific/Enderbury
Pacific/Fakaofo Pacific/Fiji Pacific/Funafuti Pacific/Galapagos Pacific/Gambier
Pacific/Guadalcanal Pacific/Guam Pacific/Honolulu Pacific/Johnston Pacific/Kanton
Pacific/Kiritimati Pacific/Kosrae Pacific/Kwajalein Pacific/Majuro Pacific/Marquesas
Pacific/Midway Pacific/Nauru Pacific/Niue Pacific/Norfolk Pacific/Noumea
Pacific/Pago_Pago Pacific/Palau Pacific/Pitcairn Pacific/Pohnpei Pacific/Ponape
Pacific/Port_Moresby Pacific/Rarotonga Pacific/Saipan Pacific/Samoa Pacific/Tahiti
Pacific/Tarawa Pacific/Tongatapu Pacific/Truk Pacific/Wake Pacific/Wallis
Pacific/Yap US/Alaska US/Aleutian US/Arizona US/Central
US/East-Indiana US/Eastern US/Hawaii US/Indiana-Starke US/Michigan
US/Mountain US/Pacific US/Samoa
`.trim().split(/\s+/));

const datePattern = /^\d{4}-\d{2}-\d{2}$(?![\s\S])/;
const clockPattern = /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$(?![\s\S])/;
const utcPattern = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?Z$(?![\s\S])/;
const earliest = -62167219200000; // 0000-01-01
const latest = 253402300799999; // 9999-12-31

export function validateTimeZone(timeZone, { track = false, DateTimeFormat = globalThis.Intl?.DateTimeFormat } = {}) {
  if (timeZone == null || timeZone === "") return { status: "missing-time-zone" };
  if (typeof timeZone !== "string" || !knownZones.has(timeZone) || (track && timeZone.startsWith("Etc/"))) return { status: "invalid-time-zone" };
  try {
    const resolvedTimeZone = new DateTimeFormat("en", { timeZone }).resolvedOptions().timeZone;
    return { status: "supported", timeZone, resolvedTimeZone };
  } catch {
    return { status: "unsupported-time-zone", timeZone };
  }
}

function dayStart(date) {
  if (typeof date !== "string" || !datePattern.test(date)) throw new RangeError("Invalid local date");
  const ms = Date.parse(date + "T00:00:00.000Z");
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== date) {
    throw new RangeError("Invalid local date");
  }
  return ms;
}

export function parseLocalDateTime(date, time) {
  dayStart(date);
  if (typeof time !== "string" || !clockPattern.test(time)) throw new RangeError("Invalid local time");
  return { date, time: time.length === 5 ? time + ":00" : time };
}

export function formatUtc(epochMilliseconds) {
  if (!Number.isSafeInteger(epochMilliseconds) || epochMilliseconds < earliest || epochMilliseconds > latest) {
    throw new RangeError("UTC milliseconds outside the supported integer range");
  }
  return new Date(epochMilliseconds).toISOString();
}

export function parseUtc(utc) {
  if (typeof utc !== "string" || !utcPattern.test(utc)) throw new RangeError("Invalid UTC instant");
  dayStart(utc.slice(0, 10));
  return Date.parse(utc);
}

export function addUtcMilliseconds(utc, milliseconds) {
  if (!Number.isSafeInteger(milliseconds)) throw new RangeError("Expected integer milliseconds");
  return formatUtc(parseUtc(utc) + milliseconds);
}

export function addUtcSeconds(utc, seconds) {
  if (!Number.isSafeInteger(seconds)) throw new RangeError("Expected integer seconds");
  return addUtcMilliseconds(utc, seconds * 1000);
}

export function elapsedMilliseconds(start, end) {
  return parseUtc(end) - parseUtc(start);
}

export function calendarDayOffset(from, to) {
  // This subtracts Gregorian labels at UTC midnight, never local elapsed time.
  return (dayStart(to) - dayStart(from)) / 86400000;
}

function capable(temporal) {
  try {
    const wall = temporal.PlainDateTime.from("2026-10-25T01:30:00");
    const first = wall.toZonedDateTime("Europe/London", { disambiguation: "earlier" });
    const second = wall.toZonedDateTime("Europe/London", { disambiguation: "later" });
    return first.toPlainDateTime().equals(wall) &&
      second.epochMilliseconds - first.epochMilliseconds === 3600000 &&
      temporal.Instant.fromEpochMilliseconds(second.epochMilliseconds)
        .toZonedDateTimeISO("Europe/London").offset === "+00:00";
  } catch {
    return false;
  }
}

const loadLocalPolyfill = () => import("../vendor/temporal/temporal.mjs");

export async function createTimeZoneAdapter({
  native = globalThis.Temporal,
  loadPolyfill = loadLocalPolyfill
} = {}) {
  let temporal = native;
  let engine = "native";
  if (!capable(temporal)) {
    engine = "polyfill";
    try { ({ Temporal: temporal } = await loadPolyfill()); }
    catch { temporal = null; }
    if (!capable(temporal)) return { status: "unavailable" };
  }

  function matchingInstants(wall, timeZone) {
    const matches = [];
    for (const disambiguation of ["earlier", "later"]) {
      const candidate = wall.toZonedDateTime(timeZone, { disambiguation });
      const epochMilliseconds = candidate.epochMilliseconds;
      if (candidate.toPlainDateTime().equals(wall) && matches[0]?.epochMilliseconds !== epochMilliseconds) {
        matches.push({ utc: formatUtc(epochMilliseconds), epochMilliseconds, offset: candidate.offset });
      }
    }
    return matches;
  }

  function conversionZone(timeZone) {
    const zone = validateTimeZone(timeZone);
    if (zone.status !== "supported") return zone;
    try {
      temporal.Instant.fromEpochMilliseconds(0).toZonedDateTimeISO(timeZone);
      return zone;
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      return { status: "unsupported-time-zone", timeZone };
    }
  }

  function localToUtc(date, time, timeZone) {
    const zone = conversionZone(timeZone);
    if (zone.status !== "supported") return zone;
    try {
      const local = parseLocalDateTime(date, time);
      const wall = temporal.PlainDateTime.from(local.date + "T" + local.time);
      const matches = matchingInstants(wall, timeZone);
      if (matches.length === 0) return { status: "gap", timeZone };
      if (matches.length === 2) return { status: "fold", timeZone, candidates: matches };
      return { status: "unique", timeZone, ...matches[0] };
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      return { status: "invalid-input" };
    }
  }

  function utcToLocal(utc, timeZone) {
    const zone = conversionZone(timeZone);
    if (zone.status !== "supported") return zone;
    try {
      const epochMilliseconds = parseUtc(utc);
      const zdt = temporal.Instant.fromEpochMilliseconds(epochMilliseconds).toZonedDateTimeISO(timeZone);
      const wall = zdt.toPlainDateTime();
      const date = wall.toPlainDate().toString();
      dayStart(date);
      const matches = matchingInstants(wall, timeZone);
      return {
        status: "ok", timeZone, date,
        time: wall.toPlainTime().toString({ fractionalSecondDigits: 3 }),
        offset: zdt.offset,
        occurrence: matches.length === 2
          ? (epochMilliseconds === matches[0].epochMilliseconds ? "earlier" : "later")
          : null
      };
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      return { status: "invalid-input" };
    }
  }

  function localDate(utc, timeZone) {
    const local = utcToLocal(utc, timeZone);
    return local.status === "ok" ? { status: "ok", date: local.date } : local;
  }

  return { status: "ready", engine, localToUtc, utcToLocal, localDate };
}
