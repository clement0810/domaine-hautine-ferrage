import { clipPolyline } from "./vendor/lineclip/index.js";

export const MAP_CENTER = Object.freeze({
  longitude: 4.9790,
  latitude: 50.1666,
});

export const MAP_BOUNDS = Object.freeze({
  west: 4.95611,
  south: 50.1518,
  east: 5.00187,
  north: 50.1815,
});

function imageryTileBounds(bounds, zoom) {
  const tileCount = 2 ** zoom;
  const tileX = (longitude) => (longitude + 180) / 360 * tileCount;
  const tileY = (latitude) => (1 - Math.asinh(Math.tan(latitude * Math.PI / 180)) / Math.PI) / 2 * tileCount;
  const longitude = (tile) => tile / tileCount * 360 - 180;
  const latitude = (tile) => Math.atan(Math.sinh(Math.PI * (1 - 2 * tile / tileCount))) * 180 / Math.PI;
  return [
    longitude(Math.floor(tileX(bounds.west))),
    latitude(Math.ceil(tileY(bounds.south))),
    longitude(Math.ceil(tileX(bounds.east))),
    latitude(Math.floor(tileY(bounds.north))),
  ];
}

function featureCollectionBounds(featureCollection) {
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;

  const visitCoordinates = (coordinates) => {
    if (!Array.isArray(coordinates)) return;
    if (typeof coordinates[0] === "number" && typeof coordinates[1] === "number") {
      west = Math.min(west, coordinates[0]);
      south = Math.min(south, coordinates[1]);
      east = Math.max(east, coordinates[0]);
      north = Math.max(north, coordinates[1]);
      return;
    }
    for (const coordinate of coordinates) visitCoordinates(coordinate);
  };

  for (const feature of featureCollection.features) {
    visitCoordinates(feature.geometry?.coordinates);
  }

  if (![west, south, east, north].every(Number.isFinite)) {
    return [[MAP_BOUNDS.west, MAP_BOUNDS.south], [MAP_BOUNDS.east, MAP_BOUNDS.north]];
  }
  return [[west, south], [east, north]];
}

function getPointLabels(featureCollection) {
  return featureCollection.features.flatMap((feature) => {
    const name = feature.properties?.name;
    if (typeof name !== "string" || !name.trim()) return [];
    if (feature.geometry?.type === "Point") {
      return [{ name: name.trim(), coordinates: feature.geometry.coordinates }];
    }
    if (feature.geometry?.type === "MultiPoint") {
      return feature.geometry.coordinates.map((coordinates) => ({ name: name.trim(), coordinates }));
    }
    return [];
  });
}

const statusElement = document.querySelector("#map-status");
const setStatus = (message) => {
  statusElement.textContent = message;
};
const featureSheet = document.querySelector("#feature-bottom-sheet");
const featureSheetTitle = document.querySelector("#bottom-sheet-title");
const featureSheetContent = document.querySelector("#bottom-sheet-content");
const featureSheetGrabber = document.querySelector(".bottom-sheet-grabber");
const featureSheetHeader = document.querySelector(".bottom-sheet-header");

function featureSheetHeightLimits() {
  const minimum = featureSheetGrabber.offsetHeight + featureSheetHeader.offsetHeight + 24;
  const bottom = parseFloat(getComputedStyle(featureSheet).bottom) || 0;
  const maximum = Math.max(minimum, Math.min(window.innerHeight * 0.8, window.innerHeight - bottom - 12));
  return { minimum, maximum };
}

function resizeFeatureSheet(height) {
  const { minimum, maximum } = featureSheetHeightLimits();
  const nextHeight = Math.max(minimum, Math.min(maximum, height));
  featureSheet.style.setProperty("--sheet-height", `${nextHeight}px`);
}

new ResizeObserver(() => {
  const { minimum, maximum } = featureSheetHeightLimits();
  const value = (featureSheet.offsetHeight - minimum) / (maximum - minimum || 1) * 100;
  featureSheetGrabber.setAttribute("aria-valuenow", String(Math.round(Math.max(0, Math.min(100, value)))));
}).observe(featureSheet);

let sheetDrag = null;
featureSheetGrabber.addEventListener("pointerdown", (event) => {
  if (event.button !== 0) return;
  sheetDrag = { pointerId: event.pointerId, startY: event.clientY, height: featureSheet.getBoundingClientRect().height };
  featureSheetGrabber.setPointerCapture(event.pointerId);
});
featureSheetGrabber.addEventListener("pointermove", (event) => {
  if (sheetDrag?.pointerId !== event.pointerId) return;
  resizeFeatureSheet(sheetDrag.height + sheetDrag.startY - event.clientY);
});
featureSheetGrabber.addEventListener("lostpointercapture", () => { sheetDrag = null; });
featureSheetGrabber.addEventListener("keydown", (event) => {
  if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
  event.preventDefault();
  resizeFeatureSheet(featureSheet.getBoundingClientRect().height + (event.key === "ArrowUp" ? 40 : -40));
});

const weatherElements = {
  banner: document.querySelector("#weather-banner"),
  updated: document.querySelector("#weather-updated"),
  error: document.querySelector("#weather-error"),
  icon: document.querySelector("#current-icon"),
  temperature: document.querySelector("#current-temperature"),
  description: document.querySelector("#current-description"),
  wind: document.querySelector("#current-wind"),
  direction: document.querySelector("#current-direction"),
  sunrise: document.querySelector("#sunrise"),
  sunset: document.querySelector("#sunset"),
  dawn: document.querySelector("#dawn"),
  twilight: document.querySelector("#twilight"),
  hourly: document.querySelector("#hourly-forecast"),
  forecast: document.querySelector("#forecast-table-body"),
};

const weatherUrl = "https://api.open-meteo.com/v1/forecast?latitude=50.1666&longitude=4.9790&current=temperature_2m,weather_code,wind_speed_10m,wind_direction_10m&hourly=temperature_2m,weather_code,wind_speed_10m,rain&daily=sunrise,sunset,temperature_2m_max,temperature_2m_min,weather_code&timezone=Europe%2FBrussels&forecast_days=3";
const weatherCacheKey = "hautine_weather_cache";
const stationFeedUrl = "https://raw.githubusercontent.com/clement0810/domaine-hautine-ferrage/wind-observations/latest.json";
const stationCacheKey = "hautine_station_observations";
const stationNames = { IHOUYE10: "Hour", IHOUYE15: "Herhet" };
const mapDataUrls = {
  current: "./data/hunting-data.geojson",
  "battue-2026-12-19": "./data/Posts_19_12.geojson",
};
const mapDataCache = new Map();
let selectedMapId = "battue-2026-12-19";
const viewMenu = document.querySelector("#view-menu");
const viewMenuToggle = document.querySelector("#view-menu-toggle");
const viewMenuPanel = document.querySelector("#view-menu-panel");
const downloadMapButton = document.querySelector("#download-map");
const updateAppButton = document.querySelector("#update-app");
const printLabelsElement = document.querySelector("#print-map-labels");
let updateRequested = false;

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (updateRequested) window.location.reload();
  });
}

updateAppButton.addEventListener("click", async () => {
  updateAppButton.disabled = true;
  updateAppButton.removeAttribute("title");
  updateAppButton.textContent = "Controleren…";

  if (!("serviceWorker" in navigator)) {
    updateAppButton.disabled = false;
    updateAppButton.textContent = "Niet beschikbaar";
    updateAppButton.title = "Deze browser ondersteunt geen app-updates.";
    return;
  }

  const serviceWorkerContainer = navigator.serviceWorker;
  const currentController = serviceWorkerContainer.controller;
  updateRequested = true;

  try {
    const registration = await serviceWorkerContainer.ready;
    await registration.update();
    const installingWorker = registration.installing ?? registration.waiting;

    if (installingWorker) {
      updateAppButton.textContent = "Installeren…";
      installingWorker.addEventListener("statechange", () => {
        if (installingWorker.state !== "redundant") return;
        updateRequested = false;
        updateAppButton.disabled = false;
        updateAppButton.textContent = "Opnieuw proberen";
        updateAppButton.title = "De update kon niet worden geïnstalleerd.";
        console.error("Service worker update installation failed.");
      });
      return;
    }

    if (registration.active && registration.active !== currentController) {
      window.location.reload();
      return;
    }

    updateRequested = false;
    updateAppButton.disabled = false;
    updateAppButton.textContent = "App is actueel";
    window.setTimeout(() => {
      if (updateAppButton.textContent === "App is actueel") updateAppButton.textContent = "App bijwerken";
    }, 4000);
  } catch (error) {
    updateRequested = false;
    updateAppButton.disabled = false;
    updateAppButton.textContent = "Opnieuw proberen";
    updateAppButton.title = `Updatecontrole mislukt: ${error.message}`;
    console.error("App update check failed:", error);
  }
});

function setViewMenuOpen(isOpen) {
  viewMenuToggle.setAttribute("aria-expanded", String(isOpen));
  viewMenuToggle.setAttribute("aria-label", isOpen ? "Menu sluiten" : "Menu openen");
  viewMenuPanel.hidden = !isOpen;
}

viewMenuToggle.addEventListener("click", () => {
  setViewMenuOpen(viewMenuToggle.getAttribute("aria-expanded") !== "true");
});
for (const option of viewMenuPanel.querySelectorAll("[data-view-option]")) {
  option.addEventListener("click", () => selectView(option.dataset.viewOption));
}
document.addEventListener("pointerdown", (event) => {
  if (!viewMenu.contains(event.target)) setViewMenuOpen(false);
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && viewMenuToggle.getAttribute("aria-expanded") === "true") {
    setViewMenuOpen(false);
    viewMenuToggle.focus();
  }
});

function normalizeMapFeature(feature, mapId) {
  const properties = { ...(feature.properties ?? {}) };
  if (mapId === "battue-2026-12-19") {
    if (feature.geometry?.type === "Point") {
      const sourceName = properties.name || properties.Name || properties.Stand;
      if (sourceName !== undefined && sourceName !== null) {
        properties.name = String(sourceName).trim();
        properties.type = /^parking\b/i.test(properties.name) ? "parking" : "stand";
      }
      if (properties.type === "stand") properties.marker_color = "#eab308";
      else if (properties.type === "parking") properties.marker_color = "#2563eb";
      else properties.marker_color ??= properties["marker-color"];
    } else if (feature.geometry?.type === "LineString") {
      const sourceName = properties.name ?? properties.Name;
      if (typeof sourceName === "string") {
        properties.name = sourceName.trim();
        if (properties.name === "Chemin 4x4") properties.type = "battue_4x4";
        else if (properties.name === "Schietlijn") properties.type = "battue_shooting_line";
        else if (properties.name === "Direction Rabbateurs") {
          properties.type = "beater_direction";
          properties.visibility ??= true;
        }
      }
    }
  }
  return {
    ...feature,
    properties: {
      ...properties,
      marker_color: properties.marker_color ?? markerColorForFeature({ ...feature, properties }),
    },
  };
}

function loadMapData(mapId) {
  if (!mapDataCache.has(mapId)) {
    const request = fetch(mapDataUrls[mapId])
      .then((response) => {
        if (!response.ok) throw new Error(`Locatiegegevens ophalen mislukt (${response.status})`);
        return response.json();
      })
      .then(async (featureCollection) => {
        let features = featureCollection.features;
        if (mapId === "battue-2026-12-19") {
          const directionsResponse = await fetch("./data/direction_rabatteurs.geojson");
          if (!directionsResponse.ok) throw new Error(`Directions des rabatteurs ophalen mislukt (${directionsResponse.status})`);
          const directions = await directionsResponse.json();
          features = [
            ...features.filter((feature) => {
              const properties = feature.properties ?? {};
              const name = String(properties.name ?? properties.Name ?? "").trim();
              return feature.geometry?.type !== "LineString" || name !== "Direction Rabbateurs";
            }),
            ...directions.features,
          ];
        }
        return {
          ...featureCollection,
          features: features.map((feature) => normalizeMapFeature(feature, mapId)),
        };
      });
    mapDataCache.set(mapId, request);
    request.catch(() => {
      if (mapDataCache.get(mapId) === request) mapDataCache.delete(mapId);
    });
  }
  return mapDataCache.get(mapId);
}

function describeWeather(code) {
  if (code === 0) return "Onbewolkt";
  if (code === 1) return "Overwegend helder";
  if (code === 2) return "Gedeeltelijk bewolkt";
  if (code === 3) return "Bewolkt";
  if (code === 45 || code === 48) return "Mist";
  if (code >= 51 && code <= 57) return "Motregen";
  if (code >= 61 && code <= 67) return "Regen";
  if (code >= 71 && code <= 77) return "Sneeuw";
  if (code >= 80 && code <= 82) return "Regenbuien";
  if (code === 85 || code === 86) return "Sneeuwbuien";
  if (code >= 95 && code <= 99) return "Onweer";
  return "Weerbeeld onbekend";
}

function getWeatherSvg(code, isNight = false) {
  let iconClass;
  let paths;

  if (code === 0 || code === 1) {
    if (isNight) {
      iconClass = "weather-svg-moon";
      paths = '<path d="M20.3 15.1A8.5 8.5 0 0 1 8.9 3.7 8.6 8.6 0 1 0 20.3 15.1Z"/>';
    } else {
      iconClass = "weather-svg-sun";
      paths = '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42"/>';
    }
  } else if (code === 2 || code === 3) {
    iconClass = "weather-svg-cloud";
    paths = '<path d="M7 18h10.5a4.5 4.5 0 0 0 .4-9A6.5 6.5 0 0 0 5.2 10.5 3.8 3.8 0 0 0 7 18Z"/>';
  } else if (code === 45 || code === 48) {
    iconClass = "weather-svg-fog";
    paths = '<path d="M7 13h10.5a4.5 4.5 0 0 0 .4-9A6.5 6.5 0 0 0 5.2 5.5 3.8 3.8 0 0 0 7 13Zm-3 4h16m-14 3h12"/>';
  } else if ((code >= 71 && code <= 77) || code === 85 || code === 86) {
    iconClass = "weather-svg-snow";
    paths = '<path d="M7 12h10.5a4.5 4.5 0 0 0 .4-9A6.5 6.5 0 0 0 5.2 4.5 3.8 3.8 0 0 0 7 12Zm1 4v5m-2.2-3.8 4.4 2.6m0-2.6-4.4 2.6m10.2-3.8v5m-2.2-3.8 4.4 2.6m0-2.6-4.4 2.6"/>';
  } else if (code >= 95 && code <= 99) {
    iconClass = "weather-svg-storm";
    paths = '<path d="M7 13h10.5a4.5 4.5 0 0 0 .4-9A6.5 6.5 0 0 0 5.2 5.5 3.8 3.8 0 0 0 7 13Zm5-1-3 5h3l-1 5 5-7h-3l2-3"/>';
  } else {
    iconClass = "weather-svg-rain";
    paths = '<path d="M7 12h10.5a4.5 4.5 0 0 0 .4-9A6.5 6.5 0 0 0 5.2 4.5 3.8 3.8 0 0 0 7 12Zm1 3-1 2m6-2-1 2m6-2-1 2m-9 3-1 1m6-1-1 1"/>';
  }

  return `<svg class="weather-svg ${iconClass}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
}

function windDirection(degrees) {
  if (!Number.isFinite(degrees)) return "Onbekend";
  const directions = ["N", "NNO", "NO", "ONO", "O", "OZO", "ZO", "ZZO", "Z", "ZZW", "ZW", "WZW", "W", "WNW", "NW", "NNW"];
  return directions[Math.round(degrees / 22.5) % directions.length];
}

function markerColorForFeature(feature) {
  const properties = feature.properties ?? {};
  if (properties.type === "parking") return "#708238";
  if (properties.type === "stand") {
    if (properties.color === "yellow") return "#eab308";
    if (properties.color === "blue") return "#055AA2";
    const name = String(properties.name ?? "").trim().toUpperCase();
    if (name.endsWith("L")) return "#eab308";
    if (name.endsWith("H")) return "#22c55e";
  }
  return "#ef4444";
}

const EARTH_RADIUS_METERS = 6371008.8;
const MAX_WIND_AGE_MS = 3 * 60 * 60 * 1000;

function readCachedWind() {
  try {
    const stored = JSON.parse(localStorage.getItem(weatherCacheKey));
    const data = stored?.data ?? stored;
    const direction = data?.current?.wind_direction_10m;
    const speed = data?.current?.wind_speed_10m;
    const fetchedAt = stored?.timestamp ?? data?.fetched_at ?? null;
    const validTime = data?.current?.time;
    const offsetSeconds = data?.utc_offset_seconds;
    const validAt = typeof validTime === "string" && Number.isFinite(offsetSeconds)
      ? Date.parse(`${validTime}Z`) - offsetSeconds * 1000 : NaN;
    const fetchedTime = Date.parse(fetchedAt);
    const now = Date.now();
    const isFresh = Number.isFinite(validAt) && Number.isFinite(fetchedTime)
      && now - validAt >= -15 * 60 * 1000 && now - validAt <= MAX_WIND_AGE_MS
      && now - fetchedTime >= -15 * 60 * 1000 && now - fetchedTime <= MAX_WIND_AGE_MS;
    const hasDirection = Number.isFinite(direction) && direction >= 0 && direction <= 360;
    return {
      from: hasDirection ? direction : null,
      to: hasDirection ? (direction + 180) % 360 : null,
      speed: Number.isFinite(speed) && speed >= 0 ? speed : null,
      fetchedAt,
      validAt,
      isFresh,
    };
  } catch {
    return { from: null, to: null, speed: null, fetchedAt: null, validAt: NaN, isFresh: false };
  }
}

function destinationPoint(longitude, latitude, bearingDegrees, distanceMeters) {
  const angularDistance = distanceMeters / EARTH_RADIUS_METERS;
  const bearing = bearingDegrees * Math.PI / 180;
  const latitude1 = latitude * Math.PI / 180;
  const longitude1 = longitude * Math.PI / 180;
  const latitude2 = Math.asin(
    Math.sin(latitude1) * Math.cos(angularDistance)
      + Math.cos(latitude1) * Math.sin(angularDistance) * Math.cos(bearing),
  );
  const longitude2 = longitude1 + Math.atan2(
    Math.sin(bearing) * Math.sin(angularDistance) * Math.cos(latitude1),
    Math.cos(angularDistance) - Math.sin(latitude1) * Math.sin(latitude2),
  );
  return [longitude2 * 180 / Math.PI, latitude2 * 180 / Math.PI];
}

function createScentConeGeometry(coordinates, downwindBearing, radiusMeters = 100) {
  const [longitude, latitude] = coordinates;
  const origin = [longitude, latitude];

  function sectorFeature(sector, startBearing, arcWidth, arcSegments) {
    const ring = [origin];
    for (let segment = 0; segment <= arcSegments; segment += 1) {
      const bearing = startBearing + arcWidth * segment / arcSegments;
      ring.push(destinationPoint(longitude, latitude, bearing, radiusMeters));
    }
    ring.push(origin);
    return {
      type: "Feature",
      properties: { sector },
      geometry: { type: "Polygon", coordinates: [ring] },
    };
  }

  return {
    type: "FeatureCollection",
    features: [
      downwindBearing === null
        ? sectorFeature("uncertain", 0, 360, 72)
        : sectorFeature("hazard", downwindBearing - 15, 30, 12),
    ],
  };
}

const EMPTY_SCENT_CONE = { type: "FeatureCollection", features: [] };
function clearScentCone() {
  map.getSource("scent-cone-source")?.setData(EMPTY_SCENT_CONE);
}

function showScentCone(feature, wind) {
  const coordinates = feature.geometry.coordinates;
  map.getSource("scent-cone-source")?.setData(createScentConeGeometry(coordinates, wind.to));
}

function shiftTime(time, minutes) {
  if (!time) return "--";
  const [hour, minute] = time.split("T")[1].split(":").map(Number);
  const shiftedMinutes = (hour * 60 + minute + minutes + 1440) % 1440;
  return `${String(Math.floor(shiftedMinutes / 60)).padStart(2, "0")}:${String(shiftedMinutes % 60).padStart(2, "0")}`;
}

function formatForecastDate(date) {
  return new Intl.DateTimeFormat("nl-BE", { weekday: "long", day: "numeric", month: "short", timeZone: "Europe/Brussels" }).format(new Date(`${date}T12:00:00`));
}

function isNightAt(time, daily) {
  if (!time || !daily?.time || !daily?.sunrise || !daily?.sunset) return false;
  const date = time.slice(0, 10);
  const dayIndex = daily.time.indexOf(date);
  if (dayIndex < 0 || !daily.sunrise[dayIndex] || !daily.sunset[dayIndex]) return false;
  return time < daily.sunrise[dayIndex] || time >= daily.sunset[dayIndex];
}

function renderWeather(data, fetchedAt, offline = false) {
  const current = data.current;
  const hourly = data.hourly;
  const daily = data.daily;
  const currentCode = Number(current.weather_code);
  const currentWeather = describeWeather(currentCode);
  weatherElements.icon.innerHTML = getWeatherSvg(currentCode, isNightAt(current.time, daily));
  weatherElements.temperature.textContent = `${Math.round(current.temperature_2m)}°C`;
  weatherElements.description.textContent = currentWeather;
  weatherElements.wind.textContent = `${Math.round(current.wind_speed_10m)} km/u`;
  weatherElements.direction.textContent = `${windDirection(current.wind_direction_10m)} (${Math.round(current.wind_direction_10m)}°)`;
  weatherElements.sunrise.textContent = daily.sunrise?.[0]?.slice(-5) ?? "--";
  weatherElements.sunset.textContent = daily.sunset?.[0]?.slice(-5) ?? "--";
  weatherElements.dawn.textContent = shiftTime(daily.sunrise?.[0], -30);
  weatherElements.twilight.textContent = shiftTime(daily.sunset?.[0], 30);
  weatherElements.updated.textContent = `Bijgewerkt: ${new Intl.DateTimeFormat("nl-BE", { dateStyle: "medium", timeStyle: "short" }).format(new Date(fetchedAt))}`;

  weatherElements.hourly.replaceChildren();
  const currentHour = current.time.slice(0, 13);
  const exactStart = hourly.time.findIndex((time) => time.slice(0, 13) === currentHour);
  const startIndex = exactStart >= 0
    ? exactStart
    : hourly.time.findIndex((time) => time >= current.time);
  const endIndex = Math.min(startIndex + 12, hourly.time.length - 1);
  for (let index = startIndex; startIndex >= 0 && index <= endIndex; index += 1) {
    const time = hourly.time[index];
    const item = document.createElement("article");
    item.className = "hourly-item";
    item.setAttribute("role", "listitem");
    const timeLabel = document.createElement("span");
    timeLabel.className = "hourly-time";
    timeLabel.textContent = time.slice(11, 16);
    const icon = document.createElement("span");
    icon.className = "hourly-icon";
    icon.setAttribute("role", "img");
    icon.setAttribute("aria-label", describeWeather(Number(hourly.weather_code[index])));
    icon.innerHTML = getWeatherSvg(Number(hourly.weather_code[index]), isNightAt(time, daily));
    const temperature = document.createElement("strong");
    temperature.className = "hourly-temperature";
    temperature.textContent = `${Math.round(hourly.temperature_2m[index])}°`;
    const wind = document.createElement("span");
    wind.className = "hourly-wind";
    wind.textContent = `${Math.round(hourly.wind_speed_10m[index])} km/u`;
    item.append(timeLabel, icon, temperature, wind);
    const rainAmount = Number(hourly.rain?.[index] ?? 0);
    if (rainAmount > 0) {
      const rain = document.createElement("span");
      rain.className = "hourly-rain";
      rain.textContent = `${rainAmount.toLocaleString("nl-BE", { maximumFractionDigits: 1 })} mm`;
      item.append(rain);
    }
    weatherElements.hourly.append(item);
  }

  weatherElements.forecast.replaceChildren();
  for (let index = 1; index <= 2; index += 1) {
    const tableRow = document.createElement("tr");
    const day = document.createElement("strong");
    day.textContent = formatForecastDate(daily.time[index]);
    const dayCell = document.createElement("th");
    dayCell.scope = "row";
    dayCell.append(day);

    const weatherCell = document.createElement("td");
    weatherCell.className = "forecast-weather";
    const weatherCode = Number(daily.weather_code[index]);
    const weatherIcon = document.createElement("span");
    weatherIcon.className = "weather-pictogram";
    weatherIcon.innerHTML = getWeatherSvg(weatherCode);
    weatherCell.append(weatherIcon, describeWeather(weatherCode));

    const temperaturesCell = document.createElement("td");
    temperaturesCell.textContent = `${Math.round(daily.temperature_2m_max[index])}° / ${Math.round(daily.temperature_2m_min[index])}°C`;

    const dailyWinds = hourly.time
      .map((time, hourIndex) => time.startsWith(daily.time[index]) ? Number(hourly.wind_speed_10m[hourIndex]) : NaN)
      .filter(Number.isFinite);
    const windCell = document.createElement("td");
    windCell.className = "forecast-wind";
    windCell.textContent = dailyWinds.length
      ? `max. ${Math.round(Math.max(...dailyWinds))} km/u`
      : "Onbekend";

    tableRow.append(dayCell, weatherCell, temperaturesCell, windCell);
    weatherElements.forecast.append(tableRow);
  }

  weatherElements.banner.hidden = !offline;
  if (offline) {
    const timestamp = new Intl.DateTimeFormat("nl-BE", { dateStyle: "medium", timeStyle: "short" }).format(new Date(fetchedAt));
    weatherElements.banner.textContent = `Offline modus: Toont opgeslagen gegevens van ${timestamp}`;
  }
  weatherElements.error.hidden = true;
}

async function loadWeather() {
  try {
    const response = await fetch(weatherUrl);
    if (!response.ok) throw new Error(`Weerbericht ophalen mislukt (${response.status})`);
    const data = await response.json();
    data.fetched_at = new Date().toISOString();
    localStorage.setItem(weatherCacheKey, JSON.stringify(data));
    renderWeather(data, data.fetched_at);
  } catch (error) {
    try {
      const cached = JSON.parse(localStorage.getItem(weatherCacheKey));
      const cachedData = cached?.data ?? cached;
      const fetchedAt = cached?.timestamp ?? cached?.fetched_at;
      if (!cachedData?.current || !cachedData?.hourly || !cachedData?.daily || !fetchedAt) {
        throw new Error("Geen opgeslagen weerbericht gevonden.");
      }
      renderWeather(cachedData, fetchedAt, true);
    } catch (cacheError) {
      weatherElements.error.textContent = `Weer niet beschikbaar. ${cacheError.message || error.message}`;
      weatherElements.error.hidden = false;
    }
  }
}

async function loadStationObservations() {
  const status = document.querySelector("#station-status");
  const list = document.querySelector("#station-observations");
  status.textContent = "Waarnemingen ophalen...";
  let snapshot;
  let cached = false;
  try {
    const response = await fetch(stationFeedUrl, { cache: "no-store", signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error(`Station feed HTTP ${response.status}`);
    snapshot = await response.json();
    if (!Array.isArray(snapshot.observations) || !Number.isFinite(Date.parse(snapshot.generated_at))) throw new Error("Invalid station feed");
    try { localStorage.setItem(stationCacheKey, JSON.stringify(snapshot)); } catch (error) { console.warn("Station cache unavailable:", error); }
  } catch (error) {
    try { snapshot = JSON.parse(localStorage.getItem(stationCacheKey)); } catch { snapshot = null; }
    cached = true;
  }
  list.replaceChildren();
  const observations = Array.isArray(snapshot?.observations) ? snapshot.observations : [];
  const generated = Date.parse(snapshot?.generated_at);
  status.textContent = observations.length
    ? `${cached ? "Opgeslagen snapshot" : "Snapshot"}: ${Number.isFinite(generated) ? new Intl.DateTimeFormat("nl-BE", { dateStyle: "medium", timeStyle: "short" }).format(new Date(generated)) : "onbekend"} · Weather Underground`
    : "Nog niet gesynchroniseerd. De collector verschijnt nadat GitHub Actions de eerste keer heeft gedraaid.";
  for (const stationId of Object.keys(stationNames)) {
    const observation = observations.find(entry => entry?.station_id === stationId);
    const item = document.createElement("li");
    const name = document.createElement("strong");
    name.textContent = stationNames[stationId];
    const detail = document.createElement("span");
    const time = Date.parse(observation?.observed_at);
    const age = Date.now() - time;
    const validSpeed = Number.isFinite(observation?.wind_speed_kmh) && observation.wind_speed_kmh >= 0 && observation.wind_speed_kmh <= 250;
    const direction = observation?.wind_from_degrees;
    const validDirection = Number.isFinite(direction) && direction >= 0 && direction < 360;
    if (!observation) {
      detail.textContent = "Nog niet gesynchroniseerd";
    } else if (!Number.isFinite(time) || !validSpeed || observation.status === "unavailable") {
      detail.textContent = "Niet beschikbaar bij laatste synchronisatie";
    } else {
      const freshness = observation.status !== "recent" || age > 30 * 60 * 1000 || age < -5 * 60 * 1000 ? "verouderd of onzeker" : "recent";
      const directionText = validDirection && observation.wind_speed_kmh >= 5 ? `uit ${windDirection(direction)} (${Math.round(direction)}°)` : "richting onzeker";
      const observedAt = new Intl.DateTimeFormat("nl-BE", { dateStyle: "medium", timeStyle: "short" }).format(new Date(time));
      detail.textContent = `${Math.round(observation.wind_speed_kmh)} km/u · ${directionText} · ${observedAt} · ${freshness}`;
    }
    item.append(name, detail);
    list.append(item);
  }
}

function selectView(view) {
  const showWeather = view === "weather";
  downloadMapButton.hidden = showWeather;
  if (!showWeather) selectedMapId = view;
  for (const option of viewMenuPanel.querySelectorAll("[data-view-option]")) {
    if (option.dataset.viewOption === view) option.setAttribute("aria-current", "page");
    else option.removeAttribute("aria-current");
  }
  setViewMenuOpen(false);
  document.querySelector("#map").hidden = showWeather;
  document.querySelector("#weather-panel").hidden = !showWeather;
  if (showWeather) {
    hideFeatureSheet();
    loadWeather();
    loadStationObservations();
  } else {
    map?.resize();
    if (featuresLoaded) void loadSelectedMapData();
  }
}

function refreshVisibleStationObservations() {
  if (!document.hidden && !document.querySelector("#weather-panel").hidden) {
    loadStationObservations();
  }
}

setInterval(refreshVisibleStationObservations, 10 * 60 * 1000);
document.addEventListener("visibilitychange", refreshVisibleStationObservations);

const protocol = new globalThis.pmtiles.Protocol();
const maplibregl = globalThis.maplibregl;
maplibregl.addProtocol("pmtiles", protocol.tile);

const mapViewStorageKey = "hautine_map_view";
let printBounds = [[MAP_BOUNDS.west, MAP_BOUNDS.south], [MAP_BOUNDS.east, MAP_BOUNDS.north]];
let printLabelFeatures = [];
let printCamera;
let savedMapView;
try {
  const view = JSON.parse(localStorage.getItem(mapViewStorageKey));
  if (view?.mapId === selectedMapId &&
      Number.isFinite(view.longitude) && view.longitude >= -180 && view.longitude <= 180 &&
      Number.isFinite(view.latitude) && Math.abs(view.latitude) <= 85 &&
      Number.isFinite(view.zoom) && view.zoom >= 12 && view.zoom <= 17) {
    savedMapView = view;
  }
} catch (error) {
  console.warn("Saved map view unavailable:", error);
}

const archiveUrl = new URL("./data/hautine_full.pmtiles", document.baseURI).href;
const map = new maplibregl.Map({
  container: "map",
  center: savedMapView ? [savedMapView.longitude, savedMapView.latitude] : [MAP_CENTER.longitude, MAP_CENTER.latitude],
  zoom: savedMapView?.zoom ?? 12,
  minZoom: 12,
  maxZoom: 17,
  attributionControl: false,
  style: {
    version: 8,
    sources: {
      territory: {
        type: "raster",
        url: `pmtiles://${archiveUrl}`,
        tileSize: 256,
        attribution: "© SPW Wallonie",
      },
    },
    layers: [{ id: "territory-imagery", type: "raster", source: "territory" }],
  },
});

let mapViewSaveTimer;
function saveMapView() {
  clearTimeout(mapViewSaveTimer);
  mapViewSaveTimer = undefined;
  if (printCamera) return;
  const center = map.getCenter().wrap();
  try {
    localStorage.setItem(mapViewStorageKey, JSON.stringify({
      mapId: selectedMapId,
      longitude: center.lng,
      latitude: center.lat,
      zoom: map.getZoom(),
    }));
  } catch (error) {
    console.warn("Map view could not be saved:", error);
  }
}

map.on("move", () => {
  if (mapViewSaveTimer === undefined) mapViewSaveTimer = setTimeout(saveMapView, 500);
});
map.on("moveend", saveMapView);
window.addEventListener("pagehide", saveMapView);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) saveMapView();
});

let printLayerVisibility;
let printDotRadius;
let printMapSize;

function layoutPrintLabels() {
  printLabelsElement.replaceChildren();
  const mapContainer = map.getContainer();
  const mapWidth = mapContainer.clientWidth;
  const mapHeight = mapContainer.clientHeight;
  if (!mapWidth || !mapHeight || !printLabelFeatures.length) return;

  const measureCanvas = document.createElement("canvas");
  const measureContext = measureCanvas.getContext("2d");
  measureContext.font = "700 13.333px system-ui, sans-serif";

  const labels = printLabelFeatures.map((feature, index) => {
    const point = map.project(feature.coordinates);
    const width = Math.ceil(measureContext.measureText(feature.name).width + 10);
    return {
      ...feature,
      index,
      point,
      width,
      height: 20,
      isParking: /^parking\b/i.test(feature.name),
    };
  }).sort((a, b) => Number(a.isParking) - Number(b.isParking) || a.index - b.index);

  const placed = [];
  const gap = 3;
  for (const label of labels) {
    const { x, y } = label.point;
    const candidates = [
      { left: x - label.width / 2, top: y + 9 },
      { left: x - label.width / 2, top: y - label.height - 9 },
      { left: x + 9, top: y - label.height / 2 },
      { left: x - label.width - 9, top: y - label.height / 2 },
      { left: x + 8, top: y + 8 },
      { left: x - label.width - 8, top: y + 8 },
      { left: x + 8, top: y - label.height - 8 },
      { left: x - label.width - 8, top: y - label.height - 8 },
    ].map((candidate) => ({
      ...candidate,
      right: candidate.left + label.width,
      bottom: candidate.top + label.height,
    }));

    const isInBounds = (candidate) => candidate.left >= 2 && candidate.top >= 2
      && candidate.right <= mapWidth - 2 && candidate.bottom <= mapHeight - 2;
    const overlapsLabel = (candidate) => placed.some((other) =>
      candidate.left < other.right + gap && candidate.right + gap > other.left
      && candidate.top < other.bottom + gap && candidate.bottom + gap > other.top);
    const overlapsMarker = (candidate) => labels.some((other) => {
      if (other.index === label.index) return false;
      const nearestX = Math.max(candidate.left, Math.min(other.point.x, candidate.right));
      const nearestY = Math.max(candidate.top, Math.min(other.point.y, candidate.bottom));
      return Math.hypot(other.point.x - nearestX, other.point.y - nearestY) < 9;
    });
    const position = candidates.find((candidate) => isInBounds(candidate)
      && !overlapsLabel(candidate) && !overlapsMarker(candidate))
      ?? candidates.find(isInBounds)
      ?? candidates[0];
    const element = document.createElement("span");
    element.className = "print-map-label";
    element.textContent = label.name;
    element.style.left = `${position.left}px`;
    element.style.top = `${position.top}px`;
    printLabelsElement.append(element);
    placed.push(position);
  }
}

function hideExcludedPrintLayers() {
  if (printLayerVisibility) return;
  printCamera = {
    center: map.getCenter(),
    zoom: map.getZoom(),
    bearing: map.getBearing(),
    pitch: map.getPitch(),
  };
  printLayerVisibility = new Map();
  for (const layerId of ["hautine-waterways", "hautine-tracks"]) {
    if (!map.getLayer(layerId)) continue;
    const visibility = map.getLayoutProperty(layerId, "visibility");
    printLayerVisibility.set(layerId, visibility);
    map.setLayoutProperty(layerId, "visibility", "none");
  }
  if (map.getLayer("hunting-dots")) {
    printDotRadius = map.getPaintProperty("hunting-dots", "circle-radius");
    map.setPaintProperty("hunting-dots", "circle-radius", 5);
  }
  if (map.getLayer("hunting-labels")) {
    printLayerVisibility.set("hunting-labels", map.getLayoutProperty("hunting-labels", "visibility"));
    map.setLayoutProperty("hunting-labels", "visibility", "none");
  }
  const mapContainer = map.getContainer();
  printMapSize = { width: mapContainer.style.width, height: mapContainer.style.height };
  mapContainer.style.width = "410mm";
  mapContainer.style.height = "287mm";
  map.resize();
  map.fitBounds(
    printBounds,
    { padding: { top: 36, right: 36, bottom: 96, left: 36 }, bearing: 0, pitch: 0, duration: 0 },
  );
  layoutPrintLabels();
}

function restorePrintLayers() {
  if (!printLayerVisibility) return;
  for (const [layerId, visibility] of printLayerVisibility) {
    if (map.getLayer(layerId)) map.setLayoutProperty(layerId, "visibility", visibility ?? "visible");
  }
  if (printDotRadius !== undefined && map.getLayer("hunting-dots")) {
    map.setPaintProperty("hunting-dots", "circle-radius", printDotRadius);
  }
  printLayerVisibility = undefined;
  printDotRadius = undefined;
  const camera = printCamera;
  printCamera = undefined;
  if (camera) map.jumpTo(camera);
  if (printMapSize) {
    const mapContainer = map.getContainer();
    mapContainer.style.width = printMapSize.width;
    mapContainer.style.height = printMapSize.height;
  }
  printMapSize = undefined;
  map.resize();
  printLabelsElement.replaceChildren();
}

window.addEventListener("beforeprint", hideExcludedPrintLayers);
window.addEventListener("afterprint", restorePrintLayers);

const themeToggle = document.querySelector("#theme-toggle");
const themeStorageKey = "hautine_dark_mode";
let darkMode = false;
try {
  darkMode = localStorage.getItem(themeStorageKey) === "true";
} catch (error) {
  console.warn("Theme preference unavailable:", error);
}

function applyTheme() {
  document.body.classList.toggle("dark-mode", darkMode);
  const label = darkMode ? "Nachtmodus uitschakelen" : "Nachtmodus inschakelen";
  themeToggle.setAttribute("aria-label", label);
  themeToggle.setAttribute("aria-pressed", String(darkMode));
  themeToggle.title = label;
  themeToggle.firstElementChild.textContent = darkMode ? "☀" : "☾";
  document.querySelector('meta[name="theme-color"]').content = "#09090b";
  if (map.getLayer("territory-imagery")) {
    map.setPaintProperty("territory-imagery", "raster-brightness-max", darkMode ? 0.35 : 1);
  }
}

themeToggle.addEventListener("click", () => {
  darkMode = !darkMode;
  try {
    localStorage.setItem(themeStorageKey, String(darkMode));
  } catch (error) {
    console.warn("Theme preference could not be saved:", error);
  }
  applyTheme();
});
applyTheme();
map.on("style.load", applyTheme);

map.addControl(new maplibregl.NavigationControl({ showCompass: true }), "top-right");
map.addControl(new maplibregl.GeolocateControl({
  positionOptions: { enableHighAccuracy: true },
  trackUserLocation: true,
  showAccuracyCircle: true,
}), "top-right");
map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-right");

const layerMenu = document.querySelector(".layer-menu");
for (const eventType of ["pointerdown", "pointerup", "mousedown", "mouseup", "touchstart", "touchend", "click", "dblclick", "wheel"]) {
  layerMenu.addEventListener(eventType, (event) => event.stopPropagation());
}

let featuresLoaded = false;
async function loadSelectedMapData() {
  const requestedMapId = selectedMapId;
  try {
    const featureCollection = await loadMapData(requestedMapId);
    if (!featuresLoaded || selectedMapId !== requestedMapId) return;
    map.getSource("hunting-data").setData(featureCollection);
    printBounds = featureCollectionBounds(featureCollection);
    printLabelFeatures = getPointLabels(featureCollection);
    hideFeatureSheet();
    setStatus(`Kaart gereed · ${featureCollection.features.length} locaties`);
  } catch (error) {
    console.error("Feature load error:", error);
    if (selectedMapId === requestedMapId) {
      setStatus(`Locaties laden mislukt: ${error.message}`);
    }
  }
}

map.on("error", (event) => {
  console.error("Map error:", event.error);
  if (!featuresLoaded) {
    setStatus(`Kaart laden mislukt: ${event.error?.message ?? "controleer de verbinding en kaartbestanden"}`);
  }
});

function hideFeatureSheet() {
  featureSheet.classList.remove("is-open");
  featureSheet.setAttribute("aria-hidden", "true");
  featureSheet.style.removeProperty("--sheet-height");
  featureSheetContent.replaceChildren();
  featureSheetTitle.textContent = "";
  clearScentCone();
}

document.querySelector("#bottom-sheet-close").addEventListener("click", (event) => {
  event.stopPropagation();
  hideFeatureSheet();
});

function showFeatureSheet(event) {
  const feature = event.features?.[0];
  if (!feature) return;

  const properties = feature.properties ?? {};
  const isStand = properties.type === "stand" && feature.geometry?.type === "Point";
  const isParking = properties.type === "parking" && feature.geometry?.type === "Point";
  if (!isStand && !isParking) {
    hideFeatureSheet();
    return;
  }

  const wind = isStand ? readCachedWind() : null;
  if (isStand) showScentCone(feature, wind);
  else clearScentCone();

  featureSheetTitle.textContent = properties.name ?? "Locatie";
  const standSuffix = String(properties.name ?? "").trim().toUpperCase().slice(-1);
  featureSheetTitle.dataset.standClass = isParking ? "parking"
    : ["yellow", "blue"].includes(properties.color) ? properties.color
      : ["H", "L"].includes(standSuffix) ? standSuffix : "mirador";
  featureSheetContent.replaceChildren();
  const content = featureSheetContent;
  const type = document.createElement("div");
  type.className = "bottom-sheet-type";
  const standName = String(properties.name ?? "").trim().toUpperCase();
  const isBattuePost = isStand && (standName.endsWith("H") || standName.endsWith("L"));
  type.textContent = isParking ? "Parkeerplaats" : isBattuePost ? "Battue Post" : "Jachtpost / mirador";
  content.append(type);

  if (isStand && properties.description) {
    const description = document.createElement("p");
    description.className = "bottom-sheet-type";
    description.textContent = properties.description;
    content.append(description);
  }

  if (isStand) {
    const terrainInfo = document.createElement("p");
    terrainInfo.className = "bottom-sheet-type";
    content.append(terrainInfo);
    fetch("./data/terrain-summary.json")
      .then((response) => {
        if (!response.ok) throw new Error(`Terrein ophalen mislukt (${response.status})`);
        return response.json();
      })
      .then((terrain) => {
        const [longitude, latitude] = feature.geometry.coordinates;
        const point = terrain.points?.find((entry) => entry.name === properties.name && entry.type === properties.type
          && Math.abs(entry.coordinates[0] - longitude) < 0.00001 && Math.abs(entry.coordinates[1] - latitude) < 0.00001);
        if (Number.isFinite(point?.combined?.elevation_m)) {
          terrainInfo.textContent = `Terreinhoogte: ${Math.round(point.combined.elevation_m)} m · SPW Wallonie (CC BY 4.0)`;
        }
      })
      .catch((error) => console.warn("Terrain data unavailable:", error));
  }

  if (properties.type === "stand" && properties.image) {
    const image = document.createElement("img");
    image.className = "stand-photo";
    image.src = properties.image;
    image.alt = `${properties.name ?? "Stand"} view`;
    image.addEventListener("error", () => image.remove(), { once: true });
    content.append(image);
  }

  if (isStand) {
    const adviceSection = document.createElement("section");
    adviceSection.className = "wind-advice";
    const adviceHeading = document.createElement("h3");
    adviceHeading.className = "wind-advice-heading";
    adviceHeading.textContent = "Wind & Geuradvies";
    const windSummary = document.createElement("p");
    windSummary.className = "wind-advice-reading";
    const speedText = wind.speed === null ? "snelheid onbekend" : `${Math.round(wind.speed)} km/u`;
    windSummary.textContent = wind.from === null
      ? "Geen windverwachting beschikbaar."
      : `Open-Meteo verwachting: wind uit ${windDirection(wind.from)} (${Math.round(wind.from)}°), ${speedText}`;
    const drift = document.createElement("p");
    drift.className = "wind-advice-drift";
    const formatTime = (time) => Number.isFinite(time)
      ? new Intl.DateTimeFormat("nl-BE", { dateStyle: "medium", timeStyle: "short" }).format(new Date(time)) : "onbekend";
    drift.textContent = `Geldig: ${formatTime(wind.validAt)} · Opgehaald: ${formatTime(Date.parse(wind.fetchedAt))}`;
    const recommendation = document.createElement("p");
    recommendation.className = "wind-advice-recommendation";
    if (wind.from === null) {
      recommendation.textContent = "Windrichting onbekend: de gele cirkel toont geen windrichting of veilige zone. Controleer de wind ter plaatse.";
    } else if (!wind.isFresh) {
      recommendation.textContent = "De rode richting is een oude of ongedateerde verwachting en kan sterk afwijken. Ververs de meteo en controleer ter plaatse.";
    } else if (wind.speed === null) {
      recommendation.textContent = "Windsnelheid onbekend; de rode richting is onzeker. Controleer de wind ter plaatse.";
    } else if (wind.speed < 5) {
      recommendation.textContent = "Weinig wind: de rode richting en geurverspreiding zijn erg onzeker. Controleer de wind ter plaatse.";
    } else {
      recommendation.textContent = `Rood toont indicatief de richting naar ${windDirection(wind.to)} (30°, 100 m), geen veilige grens. Wind en geur kunnen lokaal afwijken; controleer ter plaatse.`;
    }
    adviceSection.append(adviceHeading, windSummary, drift, recommendation);
    content.append(adviceSection);
  }

  if (isParking) {
    const [longitude, latitude] = feature.geometry.coordinates;
    const coordinates = `${latitude},${longitude}`;
    const googleMapsUrl = new URL("https://www.google.com/maps/search/");
    googleMapsUrl.searchParams.set("api", "1");
    googleMapsUrl.searchParams.set("query", coordinates);

    const navigationOptions = document.createElement("div");
    navigationOptions.className = "navigation-options";
    const prompt = document.createElement("span");
    prompt.className = "navigation-options-title";
    prompt.textContent = "Navigeer met Google Maps";
    navigationOptions.append(prompt);

    const link = document.createElement("a");
    link.className = "navigation-option";
    link.href = googleMapsUrl.href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = "Open route";
    navigationOptions.append(link);
    content.append(navigationOptions);
  }

  featureSheet.setAttribute("aria-hidden", "false");
  featureSheet.classList.add("is-open");
}

map.on("load", async () => {
  map.resize();
  try {
    setStatus("Kaart geladen. Locaties ophalen...");
    const initialMapId = selectedMapId;
    const featureCollection = await loadMapData(initialMapId);
    printBounds = featureCollectionBounds(featureCollection);
    printLabelFeatures = getPointLabels(featureCollection);

    map.addSource("hautine-paths", {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
      attribution: "© OpenStreetMap contributors",
    });
    fetch("./data/paths.geojson")
      .then((response) => {
        if (!response.ok) throw new Error(`Wegen ophalen mislukt (${response.status})`);
        return response.json();
      })
      .then((paths) => {
        const bounds = imageryTileBounds(MAP_BOUNDS, 13);
        paths.features = paths.features.flatMap((feature) => {
          const geometry = feature.geometry;
          const lines = geometry?.type === "LineString" ? [geometry.coordinates]
            : geometry?.type === "MultiLineString" ? geometry.coordinates : [];
          const clipped = lines.flatMap((line) => line.length > 1 ? clipPolyline(line, bounds) : []);
          if (!clipped.length) return [];
          return [{
            ...feature,
            geometry: clipped.length === 1
              ? { type: "LineString", coordinates: clipped[0] }
              : { type: "MultiLineString", coordinates: clipped },
          }];
        });
        map.getSource("hautine-paths").setData(paths);
      })
      .catch((error) => console.error("Path load error:", error));
    const isWaterway = ["any", ["has", "waterway"], ["==", ["get", "natural"], "water"], ["has", "water"]];
    const isRailway = ["in", ["get", "railway"], ["literal", ["rail", "light_rail", "tram", "narrow_gauge", "subway", "funicular", "preserved"]]];
    const isTrack = ["any",
      ["in", ["get", "highway"], ["literal", ["track", "path", "footway", "cycleway", "bridleway", "steps"]]],
      ["in", ["get", "surface"], ["literal", ["unpaved", "dirt", "earth", "ground", "mud", "grass", "gravel", "fine_gravel", "sand"]]],
    ];
    map.addLayer({
      id: "hautine-waterways",
      type: "line",
      source: "hautine-paths",
      filter: isWaterway,
      paint: { "line-color": "#3b82f6", "line-opacity": 0.6, "line-width": 2 },
    });
    map.addLayer({
      id: "hautine-railways",
      type: "line",
      source: "hautine-paths",
      filter: ["all", ["!", isWaterway], isRailway],
      paint: { "line-color": "#111827", "line-opacity": 0.7, "line-width": 2.5, "line-dasharray": [4, 4] },
    });
    map.addLayer({
      id: "hautine-roads",
      type: "line",
      source: "hautine-paths",
      filter: ["all", ["!", isWaterway], ["!", isRailway], ["has", "highway"], ["!", isTrack]],
      paint: { "line-color": "#f8fafc", "line-opacity": 0.7, "line-width": 3 },
    });
    map.addLayer({
      id: "hautine-tracks",
      type: "line",
      source: "hautine-paths",
      filter: ["all", ["!", isWaterway], ["!", isRailway], ["has", "highway"], isTrack],
      paint: { "line-color": "#d97706", "line-opacity": 0.65, "line-width": 2, "line-dasharray": [3, 2] },
    });
    for (const checkbox of document.querySelectorAll("[data-map-layer]")) {
      map.setLayoutProperty(checkbox.dataset.mapLayer, "visibility", checkbox.checked ? "visible" : "none");
      checkbox.addEventListener("change", () => {
        map.setLayoutProperty(checkbox.dataset.mapLayer, "visibility", checkbox.checked ? "visible" : "none");
      });
      checkbox.disabled = false;
    }
    map.addSource("hunting-data", { type: "geojson", data: featureCollection });
    map.addSource("scent-cone-source", { type: "geojson", data: EMPTY_SCENT_CONE });
    map.addLayer({
      id: "scent-hazard-layer",
      type: "fill",
      source: "scent-cone-source",
      paint: { "fill-color": ["match", ["get", "sector"], "uncertain", "rgba(234, 179, 8, 0.15)", "rgba(239, 68, 68, 0.25)"] },
    });
    map.addLayer({
      id: "scent-hazard-outline",
      type: "line",
      source: "scent-cone-source",
      paint: { "line-color": ["match", ["get", "sector"], "uncertain", "#eab308", "#ef4444"], "line-width": 2, "line-dasharray": [2, 1.5] },
    });
    map.addLayer({
      id: "shooting-zone-fill",
      type: "fill",
      source: "hunting-data",
      filter: ["==", ["get", "type"], "shooting_zone"],
      paint: { "fill-color": "#d6764f", "fill-opacity": 0.2 },
    });
    map.addLayer({
      id: "shooting-zone-outline",
      type: "line",
      source: "hunting-data",
      filter: ["==", ["get", "type"], "shooting_zone"],
      paint: { "line-color": ["coalesce", ["get", "stroke"], "#a64b34"], "line-width": 2 },
    });
    map.addLayer({
      id: "approach-routes",
      type: "line",
      source: "hunting-data",
      filter: ["==", ["get", "type"], "approach_route"],
      paint: { "line-color": "#315940", "line-width": 4, "line-dasharray": [1.5, 1] },
    });
    map.addLayer({
      id: "battue-directions",
      type: "line",
      source: "hunting-data",
      filter: ["all", ["==", ["get", "type"], "beater_direction"], ["==", ["get", "visibility"], true]],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": "#ea580c", "line-opacity": 0.95, "line-width": 3, "line-dasharray": [1, 2] },
    });
    map.addLayer({
      id: "battue-chemin-4x4",
      type: "line",
      source: "hunting-data",
      filter: ["==", ["get", "type"], "battue_4x4"],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": "#f59e0b", "line-width": 3.5, "line-dasharray": [2, 1.5] },
    });
    map.addLayer({
      id: "battue-schietlijn",
      type: "line",
      source: "hunting-data",
      filter: ["==", ["get", "type"], "battue_shooting_line"],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": "#ef233c", "line-width": 3 },
    });
    map.addLayer({
      id: "hunting-dots",
      type: "circle",
      source: "hunting-data",
      filter: ["in", ["geometry-type"], ["literal", ["Point", "MultiPoint"]]],
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 12, 5, 17, 9],
        "circle-color": ["get", "marker_color"],
        "circle-stroke-color": "#f9f7ef",
        "circle-stroke-width": 2,
      },
    });

    map.addLayer({
      id: "hunting-labels",
      type: "symbol",
      source: "hunting-data",
      minzoom: 14,
      filter: ["in", ["geometry-type"], ["literal", ["Point", "MultiPoint"]]],
      layout: {
        "text-field": ["coalesce", ["get", "name"], ""],
        "text-font": ["Open Sans Regular"],
        "text-size": ["interpolate", ["linear"], ["zoom"], 14, 11, 17, 14],
        "text-offset": [0, 1.15],
        "text-anchor": "top",
        "text-optional": true,
      },
      paint: {
        "text-color": "#202b25",
        "text-halo-color": "#f9f7ef",
        "text-halo-width": 1.5,
      },
    });

    for (const layerId of ["hunting-dots", "hunting-labels", "approach-routes", "shooting-zone-fill", "shooting-zone-outline", "battue-chemin-4x4", "battue-schietlijn"]) {
      map.on("mouseenter", layerId, () => { map.getCanvas().style.cursor = "pointer"; });
      map.on("mouseleave", layerId, () => { map.getCanvas().style.cursor = ""; });
    }

    map.on("click", (event) => {
      const features = map.queryRenderedFeatures(event.point, {
        layers: ["hunting-dots", "hunting-labels"],
      });
      const pointFeature = features.find((feature) => ["stand", "parking"].includes(feature.properties?.type));
      if (pointFeature) showFeatureSheet({ features: [pointFeature], lngLat: event.lngLat });
      else hideFeatureSheet();
    });

    featuresLoaded = true;
    setStatus(`Kaart gereed · ${featureCollection.features.length} locaties`);
    if (selectedMapId !== initialMapId) void loadSelectedMapData();
  } catch (error) {
    console.error("Feature load error:", error);
    setStatus(`Locaties laden mislukt: ${error.message}`);
  }
});