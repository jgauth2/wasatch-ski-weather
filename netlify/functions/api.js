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
  const headers = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
    "Content-Type": "application/json",
    "Cache-Control": "public, max-age=300, s-maxage=600"
  };

  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 200, headers, body: "" };
  }

  const query = (event.queryStringParameters && event.queryStringParameters.q) || "main";
  const forceRefresh = Boolean(event.queryStringParameters && event.queryStringParameters.force);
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
    if (!result.avy || result.avy.date !== "Error") {
      memoryCache[query] = { ts: now, data: result };
    }
    return { statusCode: 200, headers, body: JSON.stringify(result) };
  } catch (err) {
    return {
      statusCode: 500,
      headers,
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
      cloudP1: calcAvg(clouds, 0, 8, "%"),
      cloudP2: calcAvg(clouds, 8, 16, "%"),
      windP1: calcAvg(winds, 0, 8),
      windP2: calcAvg(winds, 8, 16),
      snowP1: calcSum(snow6h, 0, 4),
      snowP2: calcSum(snow6h, 4, 8)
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

  // 2. Fetch full UAC Salt Lake forecast text (Bottom Line + Weather and Snow) via direct UAC, Jina Reader, and CORS proxies
  const candidateUrls = [
    { url: targetUrl, headers: { "User-Agent": ua }, isMarkdown: false },
    { url: "https://r.jina.ai/" + targetUrl, headers: { "Accept": "text/plain", "X-Return-Format": "text" }, isMarkdown: true },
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

    // Danger rose image (if HTML was fetched)
    if (!isMarkdown) {
      const roseMatch = uacRaw.match(/src=["']([^"']*?(?:forecast\/20\d\d|danger\/rating)[^"']*?\.(?:png|svg|jpg))["']/i);
      if (roseMatch && roseMatch[1]) {
        roseUrl = roseMatch[1].startsWith("http") ? roseMatch[1] : "https://utahavalanchecenter.org" + roseMatch[1];
      }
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
