/**
 * WASATCH SKI WEATHER - STATELESS SERVERLESS BACKEND (Netlify Functions)
 * Pulls live telemetry, forecasts, UAC advisories, Weather Weenies, XC grooming,
 * UDOT 511 road conditions, and direct resort webcams with zero stale fallbacks.
 */

const CACHE_TTL_MS = 15 * 60 * 1000;
const memoryCache = {};

const RESORT_CONFIG = [
  {
    id: "alta",
    name: "Alta",
    region: "lcc",
    skiUtahName: "Alta Ski Area",
    skiUtahSlug: "alta",
    avgSiteKey: "...Alta (9800 ft)...",
    baseStations: ["ALTA - GUARD HOUSE", "ALTA - BASE"],
    summitStations: ["ALTA - COLLINS", "ALTA - TOP OF COLLINS", "ALTA - MT BALDY"]
  },
  {
    id: "snowbird",
    name: "Snowbird",
    region: "lcc",
    skiUtahName: "Snowbird",
    skiUtahSlug: "snowbird",
    avgSiteKey: "...LCC - Alta/Snowbird",
    baseStations: ["SNOWBIRD -GAD VALLEY", "SNOWBIRD - BASE", "ALTA - GUARD HOUSE"],
    summitStations: ["SNOWBIRD - HIDDEN PEAK", "SNOWBIRD", "ALTA - MT BALDY", "ALTA - COLLINS"]
  },
  {
    id: "brighton",
    name: "Brighton",
    region: "bcc",
    skiUtahName: "Brighton",
    skiUtahSlug: "brighton",
    avgSiteKey: "...Brighton Crest",
    baseStations: ["BRIGHTON", "BRIGHTON BASE", "SOLITUDE BASE"],
    summitStations: ["BRIGHTON CREST", "MILLY", "GREAT WESTERN", "SOLITUDE HONEYCOMB PEAK"]
  },
  {
    id: "solitude",
    name: "Solitude",
    region: "bcc",
    skiUtahName: "Solitude Mountain Resort",
    skiUtahSlug: "solitude",
    avgSiteKey: "...BCC - Brighton/Solitude",
    baseStations: ["SOLITUDE BASE", "SPRUCES"],
    summitStations: ["SOLITUDE HONEYCOMB PEAK", "SOLITUDE SUMMIT", "SOLITUDE POWDERHORN"]
  },
  {
    id: "spruces",
    name: "Spruces",
    region: "bcc",
    skiUtahName: "Spruces",
    skiUtahSlug: "",
    avgSiteKey: "...BCC - Mid Canyon/Spruces",
    baseStations: ["SPRUCES"],
    summitStations: ["SPRUCES"]
  },
  {
    id: "park-city",
    name: "Park City",
    region: "pc",
    skiUtahName: "Park City Mountain",
    skiUtahSlug: "park-city-mountain",
    avgSiteKey: "...Park City Ridgeline",
    baseStations: ["Canyons - Lookout", "PARK CITY - SILVERLODE BOTTOM", "Treasure Mtn Inn Main Street Park City"],
    summitStations: ["Canyons - 9990", "Canyons - Daybreak", "JUPITER"]
  },
  {
    id: "deer-valley",
    name: "Deer Valley",
    region: "pc",
    skiUtahName: "Deer Valley Resort",
    skiUtahSlug: "deer-valley-resort",
    avgSiteKey: "...Park City Ridgeline",
    baseStations: ["DEER VALLEY - SNOW PARK", "PARK CITY - SILVERLODE BOTTOM", "Canyons - Lookout"],
    summitStations: ["DEER VALLEY - BALD MTN", "DEER VALLEY - EMPIRE", "THAYNES CANYON", "Canyons - 9990"]
  },
  {
    id: "snowbasin",
    name: "Snowbasin",
    region: "ogden",
    skiUtahName: "Snowbasin Resort",
    skiUtahSlug: "snowbasin-resort",
    avgSiteKey: "...Snowbasin",
    baseStations: ["SNOWBASIN - BASE", "SNOWBASIN - BOARDWALK", "SNOWBASIN - STRAW BASE"],
    summitStations: ["SNOWBASIN - MOUNT OGDEN", "SNOWBASIN - STRAW TOP", "SNOWBASIN - STRAWBERRY TOWER 15"]
  },
  {
    id: "powder-mountain",
    name: "Powder Mountain",
    region: "ogden",
    skiUtahName: "Powder Mountain",
    skiUtahSlug: "powder-mountain",
    avgSiteKey: "...Powder Mountain",
    baseStations: ["POWDER MOUNTAIN - TIMBERLINE", "POWDER MOUNTAIN", "SNOWBASIN - BOARDWALK"],
    summitStations: ["POWDER MOUNTAIN - LIGHTNING RIDGE", "POWDER MTN", "JAMES PEAK", "SNOWBASIN - MOUNT OGDEN"]
  }
];

exports.handler = async function (event) {
  const query = (event.queryStringParameters && event.queryStringParameters.q) || "main";
  const forceRefresh = Boolean(event.queryStringParameters && event.queryStringParameters.force);
  const baseHeaders = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
    "Content-Type": "application/json"
  };
  const noStoreHeaders = {
    ...baseHeaders,
    "Cache-Control": "no-store",
    "Netlify-CDN-Cache-Control": "no-store"
  };
  const headers = forceRefresh
    ? noStoreHeaders
    : {
        ...baseHeaders,
        "Cache-Control": "public, max-age=120, stale-while-revalidate=300",
        "Netlify-CDN-Cache-Control": "public, durable, s-maxage=300, stale-while-revalidate=900"
      };

  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 200, headers: baseHeaders, body: "" };
  }

  const now = Date.now();

  if (!forceRefresh && memoryCache[query] && now - memoryCache[query].ts < CACHE_TTL_MS) {
    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({ ...memoryCache[query].data, cached: true })
    };
  }

  try {
    let result = {};
    if (query === "roads") {
      result = await fetchRoadsAndSigns();
    } else if (query === "cams") {
      result = await fetchWebcams();
    } else if (query === "lifts") {
      result = await fetchLiftStatus();
    } else {
      const [stations, resortReports, avgForecast, avy, weenies, xc] = await Promise.allSettled([
        fetchWeatherStations(),
        fetchSkiUtahReports(),
        fetchNwsAvgForecast(),
        fetchUacAvalanche(),
        fetchWeatherWeenies(),
        fetchXcGrooming()
      ]);

      result = {
        updated: new Date().toISOString(),
        stations: stations.status === "fulfilled" ? stations.value : { list: [], byResort: {} },
        resortReports: resortReports.status === "fulfilled" ? resortReports.value : {},
        avgForecast: avgForecast.status === "fulfilled" ? avgForecast.value : {},
        avy: avy.status === "fulfilled" ? avy.value : {
          danger: "No Rating",
          bottomLine: "UAC Error: " + (avy.reason ? avy.reason.message || avy.reason : "Unavailable"),
          weather: "UAC Error: " + (avy.reason ? avy.reason.message || avy.reason : "Unavailable"),
          date: "Error"
        },
        forecast: weenies.status === "fulfilled" ? weenies.value : {
          title: "Wasatch Weather Weenies",
          summary: "Error loading blog feed",
          link: "https://wasatchweatherweenies.blogspot.com/"
        },
        xc: xc.status === "fulfilled" ? xc.value : []
      };
    }

    // Only cache if UAC did not return an error
    const hasUacError = Boolean(result.avy && result.avy.date === "Error");
    if (!hasUacError) {
      memoryCache[query] = { ts: now, data: result };
    }
    return { statusCode: 200, headers: hasUacError ? noStoreHeaders : headers, body: JSON.stringify(result) };
  } catch (err) {
    return {
      statusCode: 500,
      headers: noStoreHeaders,
      body: JSON.stringify({ error: err.message })
    };
  }
};

async function fetchWeatherStations() {
  const token = process.env.SNOWOBS_TOKEN || "a72b286878755151cdc6672753af773dc455";
  const url = `https://api.snowobs.com/wx/v1/station/data/current/?token=${token}&calc_diff=true&units=default`;
  const resp = await fetch(url);
  const json = await resp.json();

  let stationList = [];
  if (json.STATION) stationList = Object.values(json.STATION);
  else if (json.STATIONS) stationList = Object.values(json.STATIONS);
  else if (Array.isArray(json)) stationList = json;

  const getVal = (station, keys) => {
    for (const k of keys) {
      if (station[k] !== undefined && station[k] !== null && station[k] !== "") return station[k];
    }
    if (Array.isArray(station.observations) && station.observations.length > 0) {
      const latest = station.observations[station.observations.length - 1];
      for (const k of keys) {
        if (latest[k] !== undefined && latest[k] !== null && latest[k] !== "") return latest[k];
      }
    }
    if (station.latest) {
      for (const k of keys) {
        if (station.latest[k] !== undefined && station.latest[k] !== null && station.latest[k] !== "") return station.latest[k];
      }
    }
    return null;
  };

  const degToCardinal = (deg) => {
    if (deg === null || deg === undefined || isNaN(Number(deg))) return "";
    const dirs = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
    return dirs[Math.round(((Number(deg) % 360) + 360) % 360 / 22.5) % 16];
  };

  const parsedStations = stationList.map(s => {
    const name = (s.name || s.station_name || "Unknown").trim();
    const windDirRaw = getVal(s, ["wind_direction", "wind_dir", "wind_cardinal"]);
    return {
      name,
      elev: getVal(s, ["elevation", "elev"]),
      temp: getVal(s, ["air_temp", "temp", "temperature", "air_temp_set_1"]),
      windSpeed: getVal(s, ["wind_speed", "speed", "wind_speed_avg"]),
      windDir: isNaN(Number(windDirRaw)) ? (windDirRaw || "") : degToCardinal(windDirRaw),
      windGust: getVal(s, ["wind_gust", "gust", "wind_speed_max"]),
      snowDepth: getVal(s, ["snow_depth", "depth", "total_snow", "snow_depth_set_1"]),
      snow24h: getVal(s, ["snow_accum_24_hour", "new_snow", "snow_24h", "snow_depth_24hr"]),
      swe: getVal(s, ["snow_water_equiv", "swe", "snow_water_equiv_set_1"])
    };
  });

  const findStation = (candidates) => {
    for (const cand of candidates) {
      const match = parsedStations.find(st => st.name.toLowerCase().includes(cand.toLowerCase()));
      if (match) return match;
    }
    return null;
  };

  const byResort = {};
  for (const rc of RESORT_CONFIG) {
    const baseSt = findStation(rc.baseStations);
    const summitSt = findStation(rc.summitStations);
    byResort[rc.id] = {
      name: rc.name,
      base: baseSt || {},
      summit: summitSt || {}
    };
  }

  return { updated: new Date().toISOString(), byResort, list: parsedStations };
}

async function fetchSkiUtahReports() {
  const resp = await fetch("https://www.skiutah.com/snowreport");
  const html = await resp.text();
  const cleanText = html
    .replace(/&deg;/g, "°")
    .replace(/&#176;/g, "°")
    .replace(/&nbsp;/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");

  const reports = {};
  for (const rc of RESORT_CONFIG) {
    if (!rc.skiUtahName || rc.id === "spruces") continue;
    let snow24 = null;
    let snow48 = null;
    let baseDepth = null;
    let weather = "-";

    const snowRegex = new RegExp(
      rc.skiUtahName + "[\\s\\S]{0,400}?24\\s*hours\\s*(\\d+)(?:[\\s\\S]{0,120}?48\\s*hours\\s*(\\d+))?[\\s\\S]{0,150}?base\\s*total\\s*(\\d+)",
      "i"
    );
    const match = cleanText.match(snowRegex);
    if (match) {
      snow24 = parseInt(match[1], 10);
      snow48 = match[2] ? parseInt(match[2], 10) : null;
      baseDepth = parseInt(match[3], 10);

      const chunk = cleanText.substring(match.index, match.index + 2500);
      const wxMatch = chunk.match(/(?:Today|Tonight)[\s\S]{0,500}?([0-9]+)°[\s\S]{0,200}?([A-Z][a-z]+[^.]*)/);
      if (wxMatch) {
        let rawDesc = wxMatch[2].trim();
        if (rawDesc.startsWith("Low") || rawDesc.startsWith("High")) {
          const parts = rawDesc.split(" ");
          if (parts.length > 2) rawDesc = parts.slice(2).join(" ");
        }
        weather = rawDesc.split(",")[0].trim();
      }
    }
    reports[rc.id] = { snow24, snow48, baseDepth, weather };
  }
  return reports;
}

async function fetchNwsAvgForecast() {
  const url = "https://forecast.weather.gov/product.php?site=SLC&product=AVG&issuedby=SLC";
  const resp = await fetch(url, { headers: { "User-Agent": "WasatchSkiWeather/1.0" } });
  const html = await resp.text();
  const preMatch = html.match(/<pre[^>]*>([\s\S]*?)<\/pre>/i);
  if (!preMatch) throw new Error("NWS AVG pre block not found");

  const fullText = preMatch[1]
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");

  const parseSiteBlock = (siteKey) => {
    let startIdx = fullText.indexOf(siteKey);
    if (startIdx === -1) {
      const simple = siteKey.split("(")[0].trim();
      startIdx = fullText.indexOf(simple);
    }
    if (startIdx === -1) return null;

    let endIdx = fullText.indexOf("$$", startIdx);
    const nextHeader = fullText.indexOf("...", startIdx + siteKey.length);
    if (nextHeader !== -1 && (endIdx === -1 || nextHeader < endIdx)) endIdx = nextHeader;

    const block = fullText.substring(startIdx, endIdx !== -1 ? endIdx : startIdx + 2500);
    const lines = block.split("\n");

    const getRowNums = (labelRegex) => {
      const line = lines.find(l => labelRegex.test(l));
      if (!line) return [];
      const afterLabel = line.replace(labelRegex, "");
      const nums = afterLabel.match(/-?\d+(\.\d+)?/g);
      return nums ? nums.map(Number) : [];
    };

    const temps = getRowNums(/^\s*Temperature/i);
    const clouds = getRowNums(/^\s*Cloud Cover\s*\(%\)/i);
    const winds = getRowNums(/^\s*Wind\s*\(mph\)/i);
    const snow6h = getRowNums(/^\s*6 Hour Snow/i);

    const calcRange = (arr, start, end) => {
      const slice = arr.slice(start, end);
      if (slice.length === 0) return "-";
      return `${Math.max(...slice)}/${Math.min(...slice)}`;
    };
    const calcAvg = (arr, start, end, suffix = "") => {
      const slice = arr.slice(start, end);
      if (slice.length === 0) return "-";
      const avg = slice.reduce((a, b) => a + b, 0) / slice.length;
      return `${Math.round(avg * 10) / 10}${suffix}`;
    };
    const calcSum = (arr, start, end) => {
      const slice = arr.slice(start, end);
      if (slice.length === 0) return "0";
      return String(Math.round(slice.reduce((a, b) => a + b, 0) * 10) / 10);
    };

    return {
      tempP1: calcRange(temps, 0, 8),
      tempP2: calcRange(temps, 8, 16),
      tempP3: calcRange(temps, 16, 24),
      cloudP1: calcAvg(clouds, 0, 8, "%"),
      cloudP2: calcAvg(clouds, 8, 16, "%"),
      cloudP3: calcAvg(clouds, 16, 24, "%"),
      windP1: calcAvg(winds, 0, 8),
      windP2: calcAvg(winds, 8, 16),
      windP3: calcAvg(winds, 16, 24),
      snowP1: calcSum(snow6h, 0, 4),
      snowP2: calcSum(snow6h, 4, 8),
      snowP3: calcSum(snow6h, 8, 12)
    };
  };

  const byResort = {};
  for (const rc of RESORT_CONFIG) {
    byResort[rc.id] = parseSiteBlock(rc.avgSiteKey) || {};
  }

  return { updated: new Date().toISOString(), byResort };
}

async function fetchUacAvalanche() {
  const targetUrl = "https://utahavalanchecenter.org/forecast/salt-lake";
  const ua = "WasatchSkiWeather/1.0 (+https://wasatchskiweather.com; " + Date.now() + ")";

  // 1. Fetch official Avalanche.org public map-layer for UAC (never blocked by Cloudflare; always has live danger rating + date + travel advice)
  let nacFeature = null;
  try {
    const nacResp = await fetch("https://api.avalanche.org/v2/public/products/map-layer/UAC", {
      headers: { "User-Agent": ua, "Accept": "application/json" }
    });
    if (nacResp && nacResp.ok) {
      const nacJson = await nacResp.json();
      const features = (nacJson && nacJson.features) || [];
      const slc = features.find(f => f.id === 1738 || (f.properties && /salt lake/i.test(f.properties.name || "")));
      if (slc && slc.properties) nacFeature = slc.properties;
    }
  } catch (e) {}

  // 1b. Fetch official UAC Salt Lake JSON API (authoritative overall_danger_rose_image + bottom_line + weather)
  let uacJsonAdvisory = null;
  const uacJsonUrl = "https://utahavalanchecenter.org/forecast/salt-lake/json";
  const jsonCandidates = [
    { url: uacJsonUrl, headers: { "User-Agent": ua, "Accept": "application/json" } },
    { url: "https://r.jina.ai/" + uacJsonUrl, headers: { "Accept": "text/plain" } },
    { url: "https://api.allorigins.win/raw?url=" + encodeURIComponent(uacJsonUrl) + "&t=" + Math.floor(Date.now() / 60000), headers: {} },
    { url: "https://api.codetabs.com/v1/proxy?quest=" + uacJsonUrl, headers: {} }
  ];
  for (const jc of jsonCandidates) {
    try {
      const jr = await fetchWithTimeout(jc.url, { headers: jc.headers }, 4000);
      if (jr && jr.ok) {
        const rawTxt = await jr.text();
        const jsonStart = rawTxt.indexOf('{"advisories"');
        const jsonSlice = jsonStart >= 0 ? rawTxt.slice(jsonStart) : rawTxt;
        try {
          const parsedJ = JSON.parse(jsonSlice);
          const adv = parsedJ && Array.isArray(parsedJ.advisories) && parsedJ.advisories[0] && parsedJ.advisories[0].advisory;
          if (adv) {
            uacJsonAdvisory = adv;
            break;
          }
        } catch (parseErr) {
          const rm = rawTxt.match(/"overall_danger_rose_image"\s*:\s*"([^"]+)"/i);
          if (rm && rm[1]) {
            uacJsonAdvisory = { overall_danger_rose_image: rm[1].replace(/\\\//g, "/") };
            break;
          }
        }
      }
    } catch (e) {}
  }

  // 2. Fetch full UAC Salt Lake forecast text (Bottom Line + Weather and Snow) via direct UAC, Jina Reader, and CORS proxies
  const candidateUrls = [
    { url: targetUrl, headers: { "User-Agent": ua }, isMarkdown: false },
    { url: "https://r.jina.ai/" + targetUrl, headers: { "Accept": "text/plain" }, isMarkdown: true },
    { url: "https://api.allorigins.win/raw?url=" + encodeURIComponent(targetUrl) + "&t=" + Math.floor(Date.now() / 60000), headers: {}, isMarkdown: false },
    { url: "https://api.codetabs.com/v1/proxy?quest=" + targetUrl, headers: {}, isMarkdown: false }
  ];

  let uacRaw = "";
  let isMarkdown = false;
  let lastStatus = 0;

  for (const cand of candidateUrls) {
    try {
      const resp = await fetch(cand.url, { headers: cand.headers });
      lastStatus = resp.status;
      if (resp && resp.ok) {
        const text = await resp.text();
        if (text && (text.includes("Issued by") || text.includes("Weather and Snow") || text.includes("Bottom Line"))) {
          uacRaw = text;
          isMarkdown = cand.isMarkdown;
          break;
        }
      }
    } catch (e) {}
  }

  const cleanText = (html) => {
    if (!html) return "";
    return html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/p>/gi, "\n\n")
      .replace(/<\/div>/gi, "\n")
      .replace(/<\/li>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;|&#160;|\u00A0/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&quot;/gi, '"')
      .replace(/&#0?39;|&rsquo;|&lsquo;/gi, "'")
      .replace(/&ndash;|&mdash;/gi, "-")
      .replace(/&deg;/gi, "°")
      .replace(/[ \t]+/g, " ")
      .replace(/\n\s*\n\s*\n+/g, "\n\n")
      .trim();
  };

  let dateIssued = "";
  let dangerLevel = "";
  let bottomLine = "";
  let weather = "";
  let roseUrl = "";

  if (uacRaw) {
    const uacTxt = isMarkdown
      ? uacRaw.replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/^#+\s*/gm, "").replace(/\*\*/g, "").trim()
      : cleanText(uacRaw);

    // Date issued
    const dateMatch = uacTxt.match(/Issued by[\s\S]{0,80}?on\s+([A-Za-z]+(?:\s+(?:morning|afternoon|evening))?,?\s+[A-Za-z]+\s+\d{1,2},\s+20\d\d)/i);
    if (dateMatch && dateMatch[1]) {
      dateIssued = dateMatch[1].replace(/\b(morning|afternoon|evening),?\s*/gi, "").replace(/\s+/g, " ").trim();
    }

    // Bottom line (between Issued date and danger scale / Special Announcements / Weather and Snow)
    if (dateMatch) {
      const afterDate = uacTxt.substring(dateMatch.index + dateMatch[0].length).trim();
      const stopMatch = afterDate.match(/\n\s*(?:Low\b|Learn how to read|Special Announcements|Weather and Snow|Current Conditions|Avalanche Problem)/i);
      const blCandidate = (stopMatch ? afterDate.substring(0, stopMatch.index) : afterDate.substring(0, 1200)).trim();
      if (blCandidate.length > 20 && !blCandidate.includes("great season")) {
        bottomLine = blCandidate;
      }
    }

    // Weather and Snow section
    const wxStart = uacTxt.match(/(?:^|\n)\s*(?:Weather and Snow|Mountain Weather|Current Conditions)\s*(?:\n|$)/i);
    if (wxStart) {
      const afterWx = uacTxt.substring(wxStart.index + wxStart[0].length).trim();
      const wxStop = afterWx.match(/\n\s*(?:Recent Avalanches|Avalanche Problem|Forecast Discussion|Additional Information|General Announcements|Sponsor|Previous forecast|Description)/i);
      const wxCandidate = (wxStop ? afterWx.substring(0, wxStop.index) : afterWx.substring(0, 1800)).trim();
      if (wxCandidate.length > 20) {
        weather = wxCandidate;
      }
    }

    // Danger rose image (from HTML or Markdown)
    const roseMatch = uacRaw.match(/(?:src=["']|\()((?:https?:\/\/utahavalanchecenter\.org)?\/sites\/default\/files\/[^"'\s)]*(?:rose|danger|forecast\/20\d\d)[^"'\s)]*\.(?:png|svg|jpg|jpeg))["')]/i)
      || uacRaw.match(/src=["']([^"']*?(?:forecast\/20\d\d|danger[-_]rose|danger\/rating)[^"']*?\.(?:png|svg|jpg|jpeg))["']/i);
    if (roseMatch && roseMatch[1]) {
      roseUrl = roseMatch[1].startsWith("http") ? roseMatch[1] : "https://utahavalanchecenter.org" + roseMatch[1];
    }
  }

  // Prefer official UAC JSON advisory overall_danger_rose_image (exact unedited UAC rose)
  if (uacJsonAdvisory) {
    const rawRose = uacJsonAdvisory.overall_danger_rose_image || "";
    if (rawRose) {
      roseUrl = rawRose.startsWith("http") ? rawRose : "https://utahavalanchecenter.org" + (rawRose.startsWith("/") ? "" : "/") + rawRose;
    }
    if (!bottomLine && uacJsonAdvisory.bottom_line) {
      bottomLine = cleanText(uacJsonAdvisory.bottom_line);
    }
    if (!weather && uacJsonAdvisory.current_conditions) {
      weather = cleanText(uacJsonAdvisory.current_conditions);
    }
    if (!dangerLevel && uacJsonAdvisory.overall_danger_rating) {
      dangerLevel = String(uacJsonAdvisory.overall_danger_rating).trim();
    }
    if (!dateIssued && uacJsonAdvisory.date_issued) {
      dateIssued = String(uacJsonAdvisory.date_issued).trim();
    }
  }

  // Merge official Avalanche.org danger rating & date (authoritative and never 403-blocked)
  if (nacFeature) {
    if (nacFeature.danger && nacFeature.danger !== "no rating") {
      dangerLevel = nacFeature.danger.charAt(0).toUpperCase() + nacFeature.danger.slice(1).toLowerCase();
    }
    if (!dateIssued && nacFeature.start_date) {
      const d = new Date(nacFeature.start_date);
      if (!isNaN(d.getTime())) {
        dateIssued = d.toLocaleDateString("en-US", { weekday: "short", month: "numeric", day: "numeric" });
      }
    }
    if (!bottomLine && nacFeature.travel_advice) {
      bottomLine = nacFeature.travel_advice;
    }
  }

  if (!bottomLine && !weather) {
    return {
      date: "Error",
      danger: "No Rating",
      bottomLine: "UAC Error HTTP " + lastStatus,
      weather: "UAC Error HTTP " + lastStatus,
      roseUrl: ""
    };
  }

  return {
    date: dateIssued || "Live",
    danger: dangerLevel || "No Rating",
    bottomLine: bottomLine || weather,
    weather: weather || "See full UAC Salt Lake forecast for today's mountain weather details.",
    roseUrl
  };
}

async function fetchWeatherWeenies() {
  const feedUrl = "https://wasatchweatherweenies.blogspot.com/feeds/posts/default?alt=json&max-results=1";
  const resp = await fetch(feedUrl);
  const json = await resp.json();
  const entry = json.feed && json.feed.entry && json.feed.entry[0];
  if (!entry) throw new Error("No blog posts found");

  const title = entry.title.$t;
  const pubDate = entry.published.$t;
  const linkObj = (entry.link || []).find(l => l.rel === "alternate");
  const link = linkObj ? linkObj.href : "https://wasatchweatherweenies.blogspot.com/";
  const rawHtml = (entry.content && entry.content.$t) || (entry.summary && entry.summary.$t) || "";
  const cleanContent = rawHtml.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();

  const sents = cleanContent.split(". ").map(s => s.trim()).filter(s => s.length > 30 && !s.includes("Source:") && !s.includes("Downloaded"));
  let summary = (sents.length <= 4 ? sents.join(". ") : [sents[0], sents[1], sents[2], sents[sents.length - 2]].filter(Boolean).join(". ")) + ".";
  const apiKey = process.env.GEMINI_API_KEY;
  if (apiKey) {
    try {
      const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`;
      const gResp = await fetch(geminiUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{
            parts: [{
              text: "Summarize the following weather blog post into 2-3 concise sentences capturing the key forecast details for Wasatch skiers:\n\n" + cleanContent.substring(0, 8000)
            }]
          }]
        })
      });
      const gJson = await gResp.json();
      if (gJson.candidates && gJson.candidates[0]) {
        summary = gJson.candidates[0].content.parts[0].text.trim();
      }
    } catch (e) {}
  }

  return { title, date: pubDate, link, summary };
}

async function fetchXcGrooming() {
  const targets = [
    { location: "Millcreek Canyon", url: "https://utahnordic.org/millcreek-canyon/", type: "TUNA" },
    { location: "SR-65 (Big Mountain)", url: "https://utahnordic.org/sr-65/", type: "TUNA" },
    { location: "Spruces", url: "https://utahnordic.org/spruces/", type: "TUNA" },
    { location: "Mountain Dell", url: "https://utahnordic.org/mountain-dell-2/", type: "TUNA" },
    { location: "White Pine Touring", url: "https://utahnordic.org/white-pine-touring/", type: "TUNA" },
    { location: "Round Valley (MTF)", url: "https://mountaintrails.org/winter-daily-report/", type: "MTF" }
  ];

  const results = await Promise.all(
    targets.map(async (site) => {
      try {
        const resp = await fetch(site.url);
        const html = await resp.text();
        let date = "Latest";
        let summary = "No recent report available.";

        if (site.type === "TUNA") {
          let idx = html.indexOf("Most recent Grooming Report");
          if (idx === -1) idx = html.indexOf("Current Conditions");
          if (idx !== -1) {
            const chunk = html.substring(idx, idx + 3500);
            const dateMatch = chunk.match(/([A-Z][a-z]+\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4})/);
            if (dateMatch) date = dateMatch[1].replace(/(st|nd|rd|th)/, "");
            const textChunk = chunk
              .replace(/Most recent Grooming Report/i, "")
              .replace(/<[^>]+>/g, "\n")
              .replace(/&nbsp;/g, " ")
              .split("\n")
              .map(l => l.trim())
              .filter(l => l.length > 25);
            if (textChunk.length > 0) summary = textChunk.slice(0, 2).join(" ");
          }
        } else {
          const textChunk = html
            .replace(/<script[\s\S]*?<\/script>/gi, "")
            .replace(/<style[\s\S]*?<\/style>/gi, "")
            .replace(/<[^>]+>/g, "\n")
            .split("\n")
            .map(l => l.trim())
            .filter(l => l.length > 40 && (l.toLowerCase().includes("groom") || l.toLowerCase().includes("trail") || l.toLowerCase().includes("snow")));
          if (textChunk.length > 0) summary = textChunk[0];
        }

        return { location: site.location, date, summary, link: site.url };
      } catch (e) {
        return { location: site.location, date: "Unavailable", summary: "Could not fetch grooming report.", link: site.url };
      }
    })
  );

  return results;
}

async function fetchRoadsAndSigns() {
  const apiKey = process.env.UDOT_API_KEY || "f56a96c694004ad48dca8b028e8d6d1a";
  const condUrl = `https://prod-ut.ibi511.com/api/v2/get/roadconditions?key=${apiKey}`;
  const signUrl = `https://prod-ut.ibi511.com/api/v2/get/messagesigns?key=${apiKey}`;
  const alertUrl = `https://prod-ut.ibi511.com/api/v2/get/alerts?key=${apiKey}`;
  const eventUrl = `https://prod-ut.ibi511.com/api/v2/get/event?key=${apiKey}`;
  const udotFeedUrl = "https://cottonwoodcanyons.udot.utah.gov/category/instagram-stories/feed/";

  const [condResp, signResp, alertResp, eventResp, feedResp] = await Promise.allSettled([
    fetch(condUrl),
    fetch(signUrl),
    fetch(alertUrl),
    fetch(eventUrl),
    fetch(udotFeedUrl, { headers: { "User-Agent": "WasatchSkiWeather/1.0" } })
  ]);

  const findItem = (items, keywords) => {
    for (const item of items) {
      const str = JSON.stringify(item).toLowerCase();
      if (keywords.every(k => str.includes(k.toLowerCase()))) return item;
    }
    return null;
  };

  let routes = [];
  if (condResp.status === "fulfilled" && condResp.value.ok) {
    const data = await condResp.value.json();
    const items = Array.isArray(data) ? data : (data.result || []);
    const getCond = (keywords, id) => {
      const item = findItem(items, keywords);
      return {
        id,
        weather: (item && item.WeatherCondition) || "--",
        surface: (item && item.RoadCondition) || "Normal"
      };
    };
    routes = [
      getCond(["190", "Cottonwood"], "bcc"),
      getCond(["210", "Little"], "lcc"),
      getCond(["I-80", "Parley"], "parleys"),
      getCond(["224"], "sr224"),
      getCond(["158"], "sr158")
    ];
  }

  let signs = [];
  if (signResp.status === "fulfilled" && signResp.value.ok) {
    const sData = await signResp.value.json();
    const sItems = Array.isArray(sData) ? sData : (sData.result || []);
    const getSign = (keywords, name, fallbackKeywords, defaultUrl) => {
      let item = findItem(sItems, keywords);
      if (!item && fallbackKeywords) item = findItem(sItems, fallbackKeywords);
      let text = "BLANK";
      if (item && Array.isArray(item.Messages)) {
        const real = item.Messages.filter(m => m && m !== "NO_MESSAGE").map(m => m.replace(/<[^>]*>/g, "").trim()).filter(Boolean);
        if (real.length > 0) text = real.join("\n");
      }
      const rawId = item && (item.Id || item.id);
      const numericId = rawId && /^\d+$/.test(String(rawId).trim()) ? String(rawId).trim() : null;
      const url = defaultUrl || (numericId ? `https://www.udottraffic.utah.gov/map#MessageSigns-${numericId}` : "https://www.udottraffic.utah.gov/messagesigns");
      return { name, text, url };
    };
    signs = [
      getSign(["6200 S", "190"], "BCC Approach (6200 S)", null, "https://www.udottraffic.utah.gov/map#MessageSigns-6876"),
      getSign(["Mouth", "190"], "Big Cottonwood (Mouth)", null, "https://www.udottraffic.utah.gov/map#MessageSigns-6877"),
      getSign(["ADX--73248"], "LCC Approach (Wasatch)", ["Wasatch", "210"], "https://www.udottraffic.utah.gov/map#MessageSigns-6794"),
      getSign(["Mouth", "210"], "Little Cottonwood (Mouth)", null, "https://www.udottraffic.utah.gov/map#MessageSigns-6875"),
      getSign(["Harrison", "39"], "Ogden Canyon (SR-39 / Powder Mtn)", ["Ogden Canyon", "39"], "https://www.udottraffic.utah.gov/map#MessageSigns-6779")
    ];
  }

  // Live UDOT Cottonwood & Ogden Canyon Alerts / Status Updates (replaces unreliable rss2json)
  const updates = [];
  const canyonRegex = /(sr-?190|sr-?210|sr-?158|sr-?39|big cottonwood|little cottonwood|parley|ogden canyon|powder mtn|powder mountain|alta|snowbird|brighton|solitude|traction law)/i;

  if (alertResp.status === "fulfilled" && alertResp.value.ok) {
    try {
      const aData = await alertResp.value.json();
      const aItems = Array.isArray(aData) ? aData : (aData.result || []);
      for (const a of aItems) {
        const msg = (a.Message || a.Description || a.Title || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
        if (msg && canyonRegex.test(msg) && !updates.includes(msg)) {
          updates.push(msg);
        }
      }
    } catch (e) {}
  }

  if (eventResp.status === "fulfilled" && eventResp.value.ok) {
    try {
      const eData = await eventResp.value.json();
      const eItems = Array.isArray(eData) ? eData : (eData.result || []);
      for (const ev of eItems) {
        const rd = (ev.RoadwayName || "") + " " + (ev.Description || "") + " " + (ev.Location || "");
        if (canyonRegex.test(rd)) {
          const line = ((ev.RoadwayName ? ev.RoadwayName + ": " : "") + (ev.Description || ev.EventType || "")).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
          if (line && !updates.includes(line)) updates.push(line);
        }
      }
    } catch (e) {}
  }

  if (feedResp.status === "fulfilled" && feedResp.value.ok) {
    try {
      const xml = await feedResp.value.text();
      const itemMatches = xml.match(/<item>[\s\S]*?<\/item>/gi) || [];
      for (const block of itemMatches.slice(0, 3)) {
        const titleM = block.match(/<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/i);
        const descM = block.match(/<description>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/description>/i);
        const raw = ((titleM ? titleM[1] : "") + " " + (descM ? descM[1] : ""))
          .replace(/<[^>]*>/g, " ")
          .replace(/The post[\s\S]*?appeared first[\s\S]*/i, "")
          .replace(/\s+/g, " ")
          .trim();
        if (raw && !updates.includes(raw)) updates.push(raw);
      }
    } catch (e) {}
  }

  return { status: "success", routes, signs, updates: updates.slice(0, 4) };
}

async function fetchWebcams() {
  const pages = await Promise.allSettled([
    fetch("https://www.onthesnow.com/utah/alta-ski-area/webcams").then(r => r.ok ? r.text() : ""),
    fetch("https://www.onthesnow.com/utah/snowbird/webcams").then(r => r.ok ? r.text() : ""),
    fetch("https://www.onthesnow.com/utah/park-city-mountain-resort/webcams").then(r => r.ok ? r.text() : ""),
    fetch("https://www.onthesnow.com/utah/snowbasin/webcams").then(r => r.ok ? r.text() : ""),
    fetch("https://www.onthesnow.com/utah/powder-mountain/webcams").then(r => r.ok ? r.text() : "")
  ]);
  const allHtml = pages.map(p => p.status === "fulfilled" ? p.value : "").join("\n");

  const getOts = (id, fb) => {
    const m = allHtml.match(new RegExp("https://ots-webcams\\.s3\\.amazonaws\\.com/\\d+/" + id + "/[^\"'\\s]+/la\\.jpg"));
    return m ? m[0] : fb;
  };

  const resorts = {
    "Alta": [
      { title: "Alta Snow Stake (Collins 9,660')", url: getOts("24722", "https://ots-webcams.s3.amazonaws.com/10/24722/2026-12-17_1633/la.jpg"), link: "https://www.alta.com/weather" },
      { title: "Mount Baldy", url: getOts("25944", "https://ots-webcams.s3.amazonaws.com/10/25944/2026-12-17_1633/la.jpg"), link: "https://www.alta.com/weather" },
      { title: "Albion Basin", url: getOts("19861", "https://ots-webcams.s3.amazonaws.com/10/19861/2026-12-17_1633/la.jpg"), link: "https://www.alta.com/weather" },
      { title: "Mount Superior", url: getOts("19865", "https://ots-webcams.s3.amazonaws.com/10/19865/2026-12-17_1633/la.jpg"), link: "https://www.alta.com/weather" }
    ],
    "Snowbird": [
      { title: "Snowbird Snow Stake", url: "https://b15.hdrelay.com/camera/8611e276-7ee5-42c0-b8cd-d9e1890e1cd4/snapshot", link: "https://www.snowbird.com/the-mountain/webcams/view-all-webcams/" },
      { title: "Peruvian Gulch", url: "https://manage.hdrelay.com/snapshot/544432bd-3910-4888-aa9f-14b6f51a7eb5", link: "https://www.snowbird.com/the-mountain/webcams/view-all-webcams/" },
      { title: "Tram Bullpen", url: getOts("24551", "https://ots-webcams.s3.amazonaws.com/404/24551/2026-12-17_1633/la.jpg"), link: "https://www.snowbird.com/the-mountain/webcams/view-all-webcams/" },
      { title: "Little Cloud", url: "https://manage.hdrelay.com/snapshot/db2a69c5-66e9-4c48-a713-919eaf191fc1", link: "https://www.snowbird.com/the-mountain/webcams/view-all-webcams/" }
    ],
    "Brighton": [
      { title: "Molly Greens View", url: "https://i.ytimg.com/vi/uZ24vqOWEkQ/hqdefault_live.jpg", fallbackUrl: "https://i.ytimg.com/vi/uZ24vqOWEkQ/hqdefault.jpg", link: "https://www.brightonresort.com/conditions#cams" },
      { title: "Top of Crest 6", url: "https://i.ytimg.com/vi/Zv8HYwaXjBg/hqdefault_live.jpg", fallbackUrl: "https://i.ytimg.com/vi/Zv8HYwaXjBg/hqdefault.jpg", link: "https://www.brightonresort.com/conditions#cams" },
      { title: "Milly Express", url: "https://i.ytimg.com/vi/N-d3MuOagLg/hqdefault_live.jpg", fallbackUrl: "https://i.ytimg.com/vi/N-d3MuOagLg/hqdefault.jpg", link: "https://www.brightonresort.com/conditions#cams" },
      { title: "Explorer Lift", url: "https://i.ytimg.com/vi/vMwQRjlfqtA/hqdefault_live.jpg", fallbackUrl: "https://i.ytimg.com/vi/vMwQRjlfqtA/hqdefault.jpg", link: "https://www.brightonresort.com/conditions#cams" },
      { title: "Majestic Uphill", url: "https://i.ytimg.com/vi/Y4jUF38n3gM/hqdefault_live.jpg", fallbackUrl: "https://i.ytimg.com/vi/Y4jUF38n3gM/hqdefault.jpg", link: "https://www.brightonresort.com/conditions#cams" },
      { title: "Parking Lot", url: "https://i.ytimg.com/vi/4a-3iEM7bHk/hqdefault_live.jpg", fallbackUrl: "https://i.ytimg.com/vi/4a-3iEM7bHk/hqdefault.jpg", link: "https://www.brightonresort.com/conditions#cams" }
    ],
    "Solitude": [
      { title: "Solitude Snow Stake", url: "https://i.ytimg.com/vi/lkEM6EC8NVA/hqdefault_live.jpg", fallbackUrl: "https://i.ytimg.com/vi/lkEM6EC8NVA/hqdefault.jpg", link: "https://www.solitudemountain.com/mountain-and-village/conditions-and-maps" },
      { title: "Powderhorn", url: "https://i.ytimg.com/vi/xNER0JHrqLg/hqdefault_live.jpg", fallbackUrl: "https://i.ytimg.com/vi/xNER0JHrqLg/hqdefault.jpg", link: "https://www.solitudemountain.com/mountain-and-village/conditions-and-maps" },
      { title: "Sunshine Bowl", url: "https://i.ytimg.com/vi/Lnznapxh2xM/hqdefault_live.jpg", fallbackUrl: "https://i.ytimg.com/vi/Lnznapxh2xM/hqdefault.jpg", link: "https://www.solitudemountain.com/mountain-and-village/conditions-and-maps" },
      { title: "Moonbeam Parking Lot", url: "https://i.ytimg.com/vi/ta-4QZbfMXc/hqdefault_live.jpg", fallbackUrl: "https://i.ytimg.com/vi/ta-4QZbfMXc/hqdefault.jpg", link: "https://www.solitudemountain.com/mountain-and-village/conditions-and-maps" }
    ],
    "Park City": [
      { title: "Park City Snow Stake (Canyons)", url: "https://www.skiutah.com/files/blob/webcam/2101381079", link: "https://www.parkcitymountain.com/the-mountain/mountain-conditions/mountain-cams.aspx" },
      { title: "Lookout Cabin", url: getOts("25187", "https://ots-webcams.s3.amazonaws.com/314/25187/2026-12-17_1633/la.jpg"), link: "https://www.parkcitymountain.com/the-mountain/mountain-conditions/mountain-cams.aspx" },
      { title: "High Meadow", url: getOts("25736", "https://ots-webcams.s3.amazonaws.com/314/25736/2026-12-17_1633/la.jpg"), link: "https://www.parkcitymountain.com/the-mountain/mountain-conditions/mountain-cams.aspx" }
    ],
    "Deer Valley": [
      { title: "Deer Valley Snow Stake (Ontario)", url: "https://i.ytimg.com/vi/4vi7EiWba7E/hqdefault_live.jpg", fallbackUrl: "https://i.ytimg.com/vi/4vi7EiWba7E/hqdefault.jpg", link: "https://www.deervalley.com/explore-the-mountain/webcams" },
      { title: "Silver Lake Lodge", url: "https://i.ytimg.com/vi/uE_ent5rC3Y/hqdefault_live.jpg", fallbackUrl: "https://i.ytimg.com/vi/uE_ent5rC3Y/hqdefault.jpg", link: "https://www.deervalley.com/explore-the-mountain/webcams" },
      { title: "Snow Park Lodge", url: "https://i.ytimg.com/vi/E7Hh7Q6qIKk/hqdefault_live.jpg", fallbackUrl: "https://i.ytimg.com/vi/E7Hh7Q6qIKk/hqdefault.jpg", link: "https://www.deervalley.com/explore-the-mountain/webcams" },
      { title: "Flagstaff Mountain", url: "https://i.ytimg.com/vi/iNdfTLilLlU/hqdefault_live.jpg", fallbackUrl: "https://i.ytimg.com/vi/iNdfTLilLlU/hqdefault.jpg", link: "https://www.deervalley.com/explore-the-mountain/webcams" },
      { title: "Empire Canyon Lodge", url: "https://i.ytimg.com/vi/r8qiPv9XCOM/hqdefault_live.jpg", fallbackUrl: "https://i.ytimg.com/vi/r8qiPv9XCOM/hqdefault.jpg", link: "https://www.deervalley.com/explore-the-mountain/webcams" }
    ],
    "Snowbasin": [
      { title: "Snowbasin Snow Stake (~8,000')", url: "https://www.skiutah.com/files/blob/webcam/548931577", link: "https://www.snowbasin.com/the-mountain/web-cams/" },
      { title: "Mt. Ogden (9,570')", url: getOts("23120", "https://ots-webcams.s3.amazonaws.com/403/23120/2026-12-17_1633/la.jpg"), link: "https://www.snowbasin.com/the-mountain/web-cams/" },
      { title: "John Paul Lodge", url: getOts("25715", "https://ots-webcams.s3.amazonaws.com/403/25715/2026-12-17_1633/la.jpg"), link: "https://www.snowbasin.com/the-mountain/web-cams/" },
      { title: "Earl's Plaza", url: getOts("25716", "https://ots-webcams.s3.amazonaws.com/403/25716/2026-12-17_1633/la.jpg"), link: "https://www.snowbasin.com/the-mountain/web-cams/" },
      { title: "Needles Lodge", url: getOts("25717", "https://ots-webcams.s3.amazonaws.com/403/25717/2026-12-17_1633/la.jpg"), link: "https://www.snowbasin.com/the-mountain/web-cams/" }
    ],
    "Powder Mountain": [
      { title: "Powder Mountain Snow Stake", url: getOts("25945", "https://ots-webcams.s3.amazonaws.com/325/25945/2026-12-17_1633/la.jpg"), link: "https://powdermountain.com/conditions#webcams" },
      { title: "Lightning Ridge (8,900')", url: getOts("25620", "https://ots-webcams.s3.amazonaws.com/325/25620/2026-12-17_1633/la.jpg"), link: "https://powdermountain.com/conditions#webcams" },
      { title: "Hidden Lake Express", url: getOts("25621", "https://ots-webcams.s3.amazonaws.com/325/25621/2026-12-17_1534/la.jpg"), link: "https://powdermountain.com/conditions#webcams" },
      { title: "Timberline Base & Lodge", url: getOts("25622", "https://ots-webcams.s3.amazonaws.com/325/25622/2026-12-17_1633/la.jpg"), link: "https://powdermountain.com/conditions#webcams" },
      { title: "Road | SR-158 @ Powder Mtn (MP 11.6)", url: "https://udottraffic.utah.gov/1_devices/sr-158-mp11.gif", link: "https://powdermountain.com/conditions#webcams" },
      { title: "Road | SR-158 Canyon Climb (MP 8.3)", url: "https://www.udottraffic.utah.gov/map/Cctv/166786", link: "https://udottraffic.utah.gov/" }
    ]
  };

  return { resorts };
}
// =========================================================================
// LIVE RESORT LIFT STATUS (All 8 Lift-Served Wasatch Resorts)
// =========================================================================
const LIFT_RESORT_META = [
  { id: "alta", name: "Alta", skiUtahName: "Alta Ski Area", url: "https://www.alta.com/lift-terrain-status" },
  { id: "snowbird", name: "Snowbird", skiUtahName: "Snowbird", url: "https://www.snowbird.com/the-mountain/mountain-report/lift-trail-report/" },
  { id: "brighton", name: "Brighton", skiUtahName: "Brighton", url: "https://www.brightonresort.com/conditions" },
  { id: "solitude", name: "Solitude", skiUtahName: "Solitude Mountain Resort", url: "https://www.solitudemountain.com/mountain-and-village/conditions-and-maps" },
  { id: "park-city", name: "Park City", skiUtahName: "Park City Mountain", url: "https://www.parkcitymountain.com/the-mountain/mountain-conditions/terrain-and-lift-status.aspx" },
  { id: "deer-valley", name: "Deer Valley", skiUtahName: "Deer Valley Resort", url: "https://www.deervalley.com/explore-the-mountain/mountain-report" },
  { id: "snowbasin", name: "Snowbasin", skiUtahName: "Snowbasin Resort", url: "https://www.snowbasin.com/The-Mountain/Mountain-Report" },
  { id: "powder-mountain", name: "Powder Mountain", skiUtahName: "Powder Mountain", url: "https://powdermountain.com/conditions" }
];

async function fetchWithTimeout(url, options = {}, timeoutMs = 5500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: {
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        "Accept": "text/html,application/json,text/plain,*/*",
        "Accept-Language": "en-US,en;q=0.9",
        ...(options.headers || {})
      }
    });
    return resp;
  } finally {
    clearTimeout(timer);
  }
}

function normalizeLiftStatus(raw) {
  const s = String(raw || "").toLowerCase().trim();
  if (!s) return "closed";
  if (s === "open" || s === "lift open" || s === "true" || s === "1" || s.startsWith("open")) return "open";
  if (s.includes("hold") || s.includes("delay") || s.includes("wind") || s.includes("standby")) return "hold";
  if (s.includes("sched") || s.includes("expect")) return "scheduled";
  return "closed";
}

function stripHtmlToText(html) {
  return String(html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/&amp;/g, "&")
    .replace(/&nbsp;/g, " ")
    .replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&mdash;|&#8212;/g, "—")
    .replace(/&ndash;|&#8211;/g, "–")
    .replace(/<[^>]+>/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n+/g, "\n")
    .trim();
}

function extractBalancedJson(str, openIdx) {
  if (openIdx < 0 || str[openIdx] !== "{") return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = openIdx; i < str.length; i++) {
    const ch = str[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
    } else {
      if (ch === '"') inStr = true;
      else if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) return str.slice(openIdx, i + 1);
      }
    }
  }
  return null;
}

function sortAndDedupeLifts(lifts) {
  const seen = new Map();
  for (const l of lifts) {
    const name = String(l.name || "").replace(/\s+/g, " ").trim();
    if (!name || name.length > 60) continue;
    const key = name.toLowerCase();
    if (!seen.has(key)) {
      seen.set(key, {
        name,
        status: normalizeLiftStatus(l.status),
        detail: l.detail ? String(l.detail).trim() : ""
      });
    }
  }
  const rank = { open: 0, hold: 1, scheduled: 2, closed: 3 };
  return Array.from(seen.values()).sort((a, b) => {
    const ra = rank[a.status] ?? 3;
    const rb = rank[b.status] ?? 3;
    if (ra !== rb) return ra - rb;
    return a.name.localeCompare(b.name);
  });
}

function buildLiftEntry(meta, lifts, fallbackOpen = null, fallbackTotal = null, source = "official") {
  const cleanLifts = sortAndDedupeLifts(lifts || []);
  const openCount = cleanLifts.length > 0
    ? cleanLifts.filter(l => l.status === "open").length
    : fallbackOpen;
  const totalCount = cleanLifts.length > 0
    ? cleanLifts.length
    : fallbackTotal;
  return {
    id: meta.id,
    name: meta.name,
    url: meta.url,
    openCount,
    totalCount,
    lifts: cleanLifts,
    source
  };
}

function formatMtnPowderHours(l) {
  if (l.OpenTime && l.CloseTime && typeof l.OpenTime === "string" && typeof l.CloseTime === "string" && !/closed/i.test(l.OpenTime)) {
    return `${l.OpenTime}–${l.CloseTime}`;
  }
  const h = l.Hours;
  if (!h) return "";
  if (typeof h === "string") return /closed/i.test(h) ? "" : h;
  if (typeof h === "object") {
    const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
    const todayKey = days[new Date().getDay()];
    const dayObj = h[todayKey] || h[todayKey.toLowerCase()] || h;
    if (dayObj && typeof dayObj === "object") {
      const o = dayObj.Open || dayObj.open || dayObj.OpenTime;
      const c = dayObj.Close || dayObj.close || dayObj.CloseTime;
      if (typeof o === "string" && typeof c === "string" && o && c && !/closed/i.test(o)) {
        return `${o}–${c}`;
      }
    }
  }
  return "";
}

function extractMtnPowderResortLifts(resortObj) {
  const lifts = [];
  if (!resortObj || typeof resortObj !== "object") return lifts;
  const areas = Array.isArray(resortObj.MountainAreas) ? resortObj.MountainAreas : [];
  for (const area of areas) {
    if (!area || !Array.isArray(area.Lifts)) continue;
    for (const l of area.Lifts) {
      if (!l || !l.Name) continue;
      lifts.push({
        name: l.Name,
        status: l.Status || l.StatusEnglish || "closed",
        detail: formatMtnPowderHours(l)
      });
    }
  }
  return lifts;
}

// Single public Alterra MtnPowder JSON feed (no token needed; covers Solitude & Deer Valley)
async function fetchMtnPowderAllResorts() {
  const map = {};
  try {
    const resp = await fetchWithTimeout("https://mtnpowder.com/feed", {
      headers: { "Accept": "application/json" }
    }, 5500);
    if (!resp.ok) return map;
    const data = await resp.json();
    const list = Array.isArray(data.Resorts) ? data.Resorts : (Array.isArray(data) ? data : []);
    for (const r of list) {
      const rName = String(r.Name || r.ResortName || "").toLowerCase().trim();
      if (!rName || rName.includes("summer")) continue;
      let targetId = null;
      if (rName.includes("solitude")) targetId = "solitude";
      else if (rName.includes("deer valley")) targetId = "deer-valley";
      else if (rName.includes("alta")) targetId = "alta";
      else if (rName.includes("brighton")) targetId = "brighton";
      if (targetId) {
        const lifts = extractMtnPowderResortLifts(r);
        const openCount = r.SnowReport && r.SnowReport.TotalOpenLifts !== undefined ? Number(r.SnowReport.TotalOpenLifts) : null;
        const totalCount = r.SnowReport && r.SnowReport.TotalLifts !== undefined ? Number(r.SnowReport.TotalLifts) : null;
        map[targetId] = { lifts, openCount, totalCount };
      }
    }
  } catch (e) {}
  return map;
}

function matchKnownLiftsInText(text, knownNames) {
  const flat = String(text || "").replace(/\s+/g, " ");
  const lifts = [];
  for (const name of knownNames) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`\\b${escaped}\\b([\\s\\S]{0,180})`, "i");
    const m = flat.match(re);
    if (!m) continue;
    const windowText = m[1];
    const stMatch = windowText.match(/\b(On[- ]?Hold|Scheduled|Expected|Delayed|Open|Closed)\b/i);
    if (stMatch) {
      const hrMatch = windowText.match(/(\d{1,2}:\d{2}\s*[ap]m\s*[—–-]\s*\d{1,2}:\d{2}\s*[ap]m|(?:Closes|Opens)\s+daily\s*@\s*\d{1,2}:\d{2}\s*[ap]m)/i);
      lifts.push({
        name,
        status: stMatch[1],
        detail: hrMatch ? hrMatch[1] : ""
      });
    }
  }
  return lifts;
}

async function parseSnowbirdLifts(meta) {
  const resp = await fetchWithTimeout("https://api.snowbird.com/api/v1/dor/agent-friendly/lifts");
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const md = await resp.text();
  const lifts = [];
  for (const row of md.split("\n")) {
    if (!row.trim().startsWith("|")) continue;
    const cols = row.split("|").map(c => c.trim()).filter((_, idx, arr) => idx > 0 && idx < arr.length - 1);
    if (cols.length < 3) continue;
    if (/^Name$/i.test(cols[0]) || /^[-:]+$/.test(cols[0])) continue;
    const hours = cols[5] && cols[5] !== "N/A" && cols[5] !== "Closed" ? cols[5] : "";
    const notes = cols[6] && cols[6] !== "N/A" ? cols[6] : "";
    lifts.push({ name: cols[0], status: cols[2], detail: [notes, hours].filter(Boolean).join(" • ") });
  }
  return buildLiftEntry(meta, lifts);
}

async function parseAltaLifts(meta) {
  const resp = await fetchWithTimeout(meta.url);
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const html = await resp.text();
  let lifts = [];

  // Strategy 1: Scan embedded script JSON for Alta lift objects (e.g. window.Alta / liftStatus)
  const altaNames = ["Collins", "Wildcat", "Sugarloaf", "Supreme", "Sunnyside", "Albion", "Snowpine"];
  const objMatches = html.matchAll(/\{[^{}]{0,400}?"name"\s*:\s*"(Collins|Wildcat|Sugarloaf|Supreme|Sunnyside|Albion|Snowpine)"[^{}]{0,400}?\}/gi);
  for (const m of objMatches) {
    try {
      const o = JSON.parse(m[0]);
      const st = o.open === true ? "open" : o.open === false ? "closed" : (o.status || (o.closed ? "closed" : null));
      if (o.name && st) lifts.push({ name: o.name, status: st, detail: o.hours || "" });
    } catch (e) {}
  }

  // Strategy 2: Server-rendered text around Alta's lifts
  if (lifts.length === 0) {
    const text = stripHtmlToText(html);
    const startIdx = text.search(/Lift,\s*Run,\s*Grooming|Mountain Operations|Sunnyside/i);
    const endIdx = text.search(/Terrain\s+Status|Gates\s+To\s+Snowbird/i);
    const section = startIdx >= 0
      ? text.slice(startIdx, endIdx > startIdx ? endIdx : startIdx + 3000)
      : text;
    lifts = matchKnownLiftsInText(section, altaNames);
  }

  return buildLiftEntry(meta, lifts);
}


function htmlToReadableLines(html) {
  return String(html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/&amp;/g, "&")
    .replace(/&nbsp;/g, " ")
    .replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&mdash;|&#8212;/g, "—")
    .replace(/&ndash;|&#8211;/g, "–")
    .replace(/<\/?(?:div|p|li|tr|td|th|h[1-6]|section|article|header|footer|ul|ol|dl|dt|dd|br|button)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/\n+/g, "\n")
    .trim()
    .split("\n")
    .map(l => l.trim())
    .filter(Boolean);
}

function parsePeakVisorHtml(html) {
  const lines = htmlToReadableLines(html);
  const startIdx = lines.findIndex(l => /lift status and hours/i.test(l));
  if (startIdx < 0) return [];
  const endIdx = lines.findIndex((l, i) => i > startIdx + 2 && (/^Show all \d+ lifts/i.test(l) || /slopes\s+[\d.]+\s*km/i.test(l) || /^Fresh snow/i.test(l) || /^Snow\s*$/i.test(l)));
  const slice = lines.slice(startIdx + 1, endIdx > startIdx ? endIdx : startIdx + 450);

  const lifts = [];
  const statusOnlyRe = /^(Open|Closed|On hold|Scheduled)$/i;
  const statusPrefixedRe = /^Status\s+(Open|Closed|On hold|Scheduled)$/i;
  const rowPrefixedRe = /^(Open|Closed|On hold)\s+(.+?)(?:\s+(\d{2}:\d{2}[–-]\d{2}:\d{2}))?$/i;
  const hoursRe = /^(?:Opening hours\s+)?(\d{2}:\d{2}[–-]\d{2}:\d{2})$/i;
  const ignoreNameRe = /^(Open|Closed|On hold|Status|Opening hours|Timetable|Start|Open Closed|Show all|\d+\s*(open|total|closed)|All lifts)$/i;

  for (let i = 0; i < slice.length; i++) {
    const line = slice[i];
    if (/^Open\s+Closed/i.test(line) || /^\d+\s+(open|total)/i.test(line) || /^\d+\s+\d+/.test(line)) continue;

    // Pattern 1: "Closed Bonanza Hi-Speed Six-Pack 09:00–16:00"
    const rm = line.match(rowPrefixedRe);
    if (rm && rm[2] && !ignoreNameRe.test(rm[2].trim())) {
      let status = rm[1];
      let detail = rm[3] || "";
      let consumedTo = i;
      for (let j = i + 1; j <= Math.min(i + 4, slice.length - 1); j++) {
        if (rowPrefixedRe.test(slice[j])) break;
        const sp = slice[j].match(statusPrefixedRe);
        if (sp) { status = sp[1]; consumedTo = j; continue; }
        if (/^Status$/i.test(slice[j]) && j + 1 < slice.length && statusOnlyRe.test(slice[j + 1])) {
          status = slice[j + 1];
          consumedTo = j + 1;
          j++;
          continue;
        }
        const hm = slice[j].match(hoursRe);
        if (hm) {
          if (!detail) detail = hm[1];
          consumedTo = j;
        }
      }
      lifts.push({ name: rm[2].trim(), status, detail });
      i = consumedTo;
      continue;
    }

    // Pattern 2: "Status Open" OR "Status" on line i and "Open" on line i+1 -> lift name is just above
    let matchedStatus = null;
    let statusLineIdx = i;
    const sp = line.match(statusPrefixedRe);
    if (sp) {
      matchedStatus = sp[1];
    } else if (/^Status$/i.test(line) && i + 1 < slice.length && statusOnlyRe.test(slice[i + 1])) {
      matchedStatus = slice[i + 1];
      statusLineIdx = i + 1;
    }

    if (matchedStatus && i > 0) {
      // Find lift name looking back 1-2 lines
      let name = null;
      for (let b = i - 1; b >= Math.max(0, i - 2); b--) {
        if (rowPrefixedRe.test(slice[b])) break;
        const cand = slice[b].replace(/\s+\d{2}:\d{2}[–-]\d{2}:\d{2}$/, "").trim();
        if (cand && cand.length <= 55 && !ignoreNameRe.test(cand) && !hoursRe.test(cand) && !/^(Timetable|Start – end)/i.test(cand)) {
          name = cand;
          break;
        }
      }
      if (name) {
        let detail = "";
        for (let j = statusLineIdx + 1; j <= Math.min(statusLineIdx + 3, slice.length - 1); j++) {
          const hm = slice[j].match(hoursRe);
          if (hm) { detail = hm[1]; break; }
          if (/^Opening hours$/i.test(slice[j]) && j + 1 < slice.length) {
            const hm2 = slice[j + 1].match(hoursRe);
            if (hm2) { detail = hm2[1]; break; }
          }
        }
        lifts.push({ name, status: matchedStatus, detail });
      }
    }
  }
  return lifts;
}

async function parsePeakVisorLifts(pvUrl) {
  const resp = await fetchWithTimeout(pvUrl, {}, 4800);
  if (!resp.ok) return [];
  return parsePeakVisorHtml(await resp.text());
}

async function fetchSnoCountryLiftCount(scUrl) {
  try {
    const resp = await fetchWithTimeout(scUrl, {}, 4000);
    if (!resp.ok) return null;
    const text = stripHtmlToText(await resp.text()).replace(/\n/g, " ");
    const m = text.match(/Lifts\s*Open[\s:]*(\d+)\s*\/\s*(\d+)/i);
    if (m) return { open: parseInt(m[1], 10), total: parseInt(m[2], 10) };
  } catch (e) {}
  return null;
}

async function parseBrightonLifts(meta) {
  const [officialRes, pvRes, scRes] = await Promise.allSettled([
    (async () => {
      const resp = await fetchWithTimeout(meta.url, {}, 3800);
      if (!resp.ok) return [];
      const html = await resp.text();
      let lifts = [];
      const objMatches = html.matchAll(/\{[^{}]{0,450}?"(?:name|Name|title)"\s*:\s*"(Crest 6|Crest Express|Explorer|Great Western Express|Majestic|Milly Express|Snake Creek|Snake Creek Express|Caterpillar|Porcupine)"[^{}]{0,450}?\}/gi);
      for (const m of objMatches) {
        try {
          const o = JSON.parse(m[0]);
          const name = o.name || o.Name || o.title;
          const st = o.status || o.Status || (o.isOpen === true ? "open" : o.isOpen === false ? "closed" : null);
          if (name && st) lifts.push({ name, status: st, detail: o.hours || o.Hours || "" });
        } catch (e) {}
      }
      if (lifts.length === 0) {
        const text = stripHtmlToText(html);
        const startIdx = text.search(/Lift\s+Status/i);
        const endIdx = text.search(/Trail\s+Status/i);
        const section = startIdx >= 0 ? text.slice(startIdx, endIdx > startIdx ? endIdx : startIdx + 3500) : text;
        lifts = matchKnownLiftsInText(section, ["Crest 6", "Explorer", "Great Western Express", "Majestic", "Milly Express", "Snake Creek", "Caterpillar", "Porcupine"]);
      }
      return lifts;
    })(),
    parsePeakVisorLifts("https://peakvisor.com/ski/usa/utah/brightonresort/live"),
    fetchSnoCountryLiftCount("https://snocountry.com/snow-report/utah/brighton-resort/")
  ]);

  const official = officialRes.status === "fulfilled" ? officialRes.value : [];
  const pv = pvRes.status === "fulfilled" ? pvRes.value : [];
  const sc = scRes.status === "fulfilled" ? scRes.value : null;

  if (official.length > 0) return buildLiftEntry(meta, official, null, null, "official");
  if (pv.length > 0) return buildLiftEntry(meta, pv, null, null, "peakvisor");
  if (sc) return buildLiftEntry(meta, [], sc.open, sc.total, "snocountry-count");
  return buildLiftEntry(meta, [], null, null, "unavailable");
}

async function parseParkCityLifts(meta) {
  const [officialRes, pvRes, scRes] = await Promise.allSettled([
    (async () => {
      const resp = await fetchWithTimeout(meta.url, {}, 3800);
      if (!resp.ok) return [];
      const html = await resp.text();
      let lifts = [];
      let searchPos = html.length;
      while (searchPos > 0 && lifts.length === 0) {
        const assignIdx = html.lastIndexOf("FR.TerrainStatusFeed", searchPos - 1);
        if (assignIdx < 0) break;
        const eqIdx = html.indexOf("=", assignIdx);
        const braceIdx = eqIdx >= 0 ? html.indexOf("{", eqIdx) : -1;
        if (braceIdx >= 0 && braceIdx - eqIdx < 20) {
          const jsonStr = extractBalancedJson(html, braceIdx);
          if (jsonStr) {
            try {
              const feed = JSON.parse(jsonStr);
              if (Array.isArray(feed.Lifts) && feed.Lifts.length > 0) {
                for (const l of feed.Lifts) {
                  if (l && l.Name) {
                    const openT = l.OpenTime && !String(l.OpenTime).includes("Invalid") ? l.OpenTime : "";
                    const closeT = l.CloseTime && !String(l.CloseTime).includes("Invalid") ? l.CloseTime : "";
                    lifts.push({ name: l.Name, status: l.Status || "closed", detail: openT && closeT ? `${openT} - ${closeT}` : "" });
                  }
                }
              }
            } catch (e) {}
          }
        }
        searchPos = assignIdx;
      }
      return lifts;
    })(),
    parsePeakVisorLifts("https://peakvisor.com/ski-resort/parkcitymountain.html"),
    fetchSnoCountryLiftCount("https://snocountry.com/snow-report/utah/park-city-mountain-resort/")
  ]);

  const official = officialRes.status === "fulfilled" ? officialRes.value : [];
  const pv = pvRes.status === "fulfilled" ? pvRes.value : [];
  const sc = scRes.status === "fulfilled" ? scRes.value : null;

  if (official.length > 0) return buildLiftEntry(meta, official, null, null, "official");
  if (pv.length > 0) return buildLiftEntry(meta, pv, null, null, "peakvisor");
  if (sc) return buildLiftEntry(meta, [], sc.open, sc.total, "snocountry-count");
  return buildLiftEntry(meta, [], null, null, "unavailable");
}

async function parseSnowbasinLifts(meta) {
  const resp = await fetchWithTimeout(meta.url);
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const html = await resp.text();
  const lifts = [];
  const trMatches = html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi);
  for (const tr of trMatches) {
    const tds = Array.from(tr[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)).map(m =>
      stripHtmlToText(m[1]).replace(/\n/g, " ").trim()
    );
    if (tds.length >= 3 && /(Lift Open|Lift Closed|On Hold|Scheduled|Delayed)/i.test(tds[2])) {
      const name = tds[0];
      const status = tds[2].replace(/^Lift\s+/i, "");
      const hours = tds[3] || "";
      if (name && !/^Lift Name$/i.test(name)) {
        lifts.push({ name, status, detail: hours });
      }
    }
  }
  return buildLiftEntry(meta, lifts);
}

async function parsePowderMountainLifts(meta) {
  let lifts = [];
  try {
    const apiResp = await fetchWithTimeout("https://powdermountain.com/api/conditions", {
      headers: { "Accept": "application/json", "Referer": "https://powdermountain.com/conditions" }
    }, 4500);
    if (apiResp.ok) {
      const data = await apiResp.json();
      const walkLifts = (node) => {
        if (!node || typeof node !== "object") return;
        if (Array.isArray(node)) {
          for (const item of node) {
            if (item && typeof item === "object" && (item.name || item.title) && (item.status !== undefined || item.isOpen !== undefined || item.open !== undefined)) {
              const nm = item.name || item.title;
              if (item.trails !== undefined || item.hours !== undefined || /lift|express|ridge|timberline|sundown|sunrise|paradise|dmi|mary|village/i.test(nm)) {
                const st = item.status !== undefined ? item.status : (item.isOpen || item.open ? "open" : "closed");
                lifts.push({ name: nm, status: st, detail: item.hours || "" });
              }
            }
          }
          return;
        }
        for (const [k, v] of Object.entries(node)) {
          if (/lift/i.test(k) && Array.isArray(v)) walkLifts(v);
          else if (v && typeof v === "object") walkLifts(v);
        }
      };
      walkLifts(data);
    }
  } catch (e) {}

  if (lifts.length === 0) {
    const resp = await fetchWithTimeout(meta.url);
    if (resp.ok) {
      const html = await resp.text();
      const btnMatches = html.matchAll(/<button[^>]*aria-controls="lift-\d+"[^>]*>([\s\S]*?)<\/button>/gi);
      for (const m of btnMatches) {
        const lines = stripHtmlToText(m[1]).split("\n").map(l => l.trim()).filter(Boolean);
        const statusLine = lines.find(l => /^(Open|Closed|On Hold|Scheduled|Delayed|Hold)$/i.test(l));
        const nameLine = lines.find(l => l !== statusLine && !/^\d{1,2}:\d{2}\s*[AP]M/i.test(l));
        const hoursLine = lines.find(l => /\d{1,2}:\d{2}\s*[AP]M/i.test(l)) || "";
        if (nameLine && statusLine) {
          lifts.push({ name: nameLine, status: statusLine, detail: hoursLine });
        }
      }
    }
  }
  return buildLiftEntry(meta, lifts);
}

async function fetchSkiUtahLiftCounts() {
  const counts = {};
  try {
    const resp = await fetchWithTimeout("https://www.skiutah.com/snowreport", {}, 4500);
    if (!resp.ok) return counts;
    const text = stripHtmlToText(await resp.text()).replace(/\n/g, " ");
    for (const meta of LIFT_RESORT_META) {
      const re = new RegExp(meta.skiUtahName + "[\\s\\S]{0,2200}?(\\d+)\\s*(?:\\/|of)\\s*(\\d+)\\s*lifts?", "i");
      const m = text.match(re);
      if (m) {
        counts[meta.id] = { open: parseInt(m[1], 10), total: parseInt(m[2], 10) };
      }
    }
  } catch (e) {}
  return counts;
}

async function fetchLiftStatus() {
  const [mtnPowderRes, altaRes, snowbirdRes, brightonRes, parkCityRes, snowbasinRes, powMowRes, skiUtahRes] = await Promise.allSettled([
    fetchMtnPowderAllResorts(),
    parseAltaLifts(LIFT_RESORT_META[0]),
    parseSnowbirdLifts(LIFT_RESORT_META[1]),
    parseBrightonLifts(LIFT_RESORT_META[2]),
    parseParkCityLifts(LIFT_RESORT_META[4]),
    parseSnowbasinLifts(LIFT_RESORT_META[6]),
    parsePowderMountainLifts(LIFT_RESORT_META[7]),
    fetchSkiUtahLiftCounts()
  ]);

  const mtnPowder = mtnPowderRes.status === "fulfilled" ? mtnPowderRes.value : {};
  const skiUtahCounts = skiUtahRes.status === "fulfilled" ? skiUtahRes.value : {};

  const directById = {
    "alta": altaRes.status === "fulfilled" ? altaRes.value : null,
    "snowbird": snowbirdRes.status === "fulfilled" ? snowbirdRes.value : null,
    "brighton": brightonRes.status === "fulfilled" ? brightonRes.value : null,
    "park-city": parkCityRes.status === "fulfilled" ? parkCityRes.value : null,
    "snowbasin": snowbasinRes.status === "fulfilled" ? snowbasinRes.value : null,
    "powder-mountain": powMowRes.status === "fulfilled" ? powMowRes.value : null
  };

  const resorts = {};
  for (const meta of LIFT_RESORT_META) {
    const direct = directById[meta.id];
    const mp = mtnPowder[meta.id];
    const su = skiUtahCounts[meta.id] || { open: null, total: null };

    if (direct && direct.lifts && direct.lifts.length > 0) {
      resorts[meta.id] = direct;
    } else if (mp && mp.lifts && mp.lifts.length > 0) {
      resorts[meta.id] = buildLiftEntry(meta, mp.lifts, mp.openCount, mp.totalCount, "mtnpowder");
    } else if (mp && typeof mp.totalCount === "number" && mp.totalCount > 0) {
      resorts[meta.id] = buildLiftEntry(meta, [], mp.openCount, mp.totalCount, "mtnpowder-count");
    } else if (su.total !== null) {
      resorts[meta.id] = buildLiftEntry(meta, [], su.open, su.total, "skiutah-count");
    } else {
      resorts[meta.id] = buildLiftEntry(meta, [], null, null, "unavailable");
    }
  }

  return { updated: new Date().toISOString(), resorts };
}
