// =========================================================================
// ИСПРАВЛЕННАЯ ВЕРСИЯ. Основные исправления (см. пояснение в чате):
// 1000) Экранирование HTML для данных из OSM (name, website) — защита от XSS.
// 2) Отказ от инъекции имени в inline onclick — используется делегирование
//    событий через data-атрибут с числовым индексом (safe by construction).
// 3) Экранирование кавычек при построении Overpass QL запроса (инъекция).
// 4) Единый префикс id для рейтинга (poi_...), чтобы оценка не терялась
//    в зависимости от того, откуда найден ресторан — поиск или GPS.
// 5) Санитизация ссылок на сайт (только http/https, автодобавление схемы).
// 6) Защита от element.tags === undefined.
// 7) Общая функция рендера карточки/маркера — убрано дублирование кода
//    между performSearch() и loadNearbyRestaurants().
// =========================================================================

// РЕАЛЬНЫЕ блюда знаменитых ресторанов Еревана + популярные традиционные блюда
const TRADITIONAL_ARMENIAN_DISHES = [
  "Традиционный Хоровац (Шашлык из свинины)",
  "Фирменная Долма в виноградных листьях",
  "Хачапури по-аджарски на дровах",
  "Нежный суп Спас на мацуне",
  "Сочная Кюфта с домашним маслом",
  "Ариса с курицей",
  "Хрустящий Лахмаджо с зеленью и лимоном",
  "Ишхан (севанская форель) на гриле"
];

// Умная функция сопоставления реального меню
function getSignatureDish(name, index) {
  const cleanName = (name || '').toLowerCase();

  if (cleanName.includes("dolmama") || cleanName.includes("долмама")) {
    return "Легендарная Хашлама по-домашнему";
  }
  if (cleanName.includes("lavash") || cleanName.includes("лаваш")) {
    return "Фирменная сладкая Гата и свежий Лаваш";
  }
  if (cleanName.includes("tavern yerevan") || cleanName.includes("пандок ереван") || cleanName.includes("yerevan tavern")) {
    return "Традиционный Хоровац и каша Ариса";
  }
  if (cleanName.includes("sherep") || cleanName.includes("шереп")) {
    return "Мясное ассорти на углях от шеф-повара";
  }
  if (cleanName.includes("zhingyalov hats") || cleanName.includes("женгялов хац")) {
    return "Оригинальный карабахский Женгялов Хац с зеленью";
  }
  if (cleanName.includes("mer taghe") || cleanName.includes("мер таге")) {
    return "Знаменитый тонкий Лахмаджо";
  }
  if (cleanName.includes("renommee") || cleanName.includes("реноме")) {
    return "Стерлядь с овощами и армянской зеленью (haute cuisine)";
  }

  if (cleanName.includes("pizza") || cleanName.includes("пицца")) {
    return "Пицца на тонком тесте из дровяной печи";
  }
  if (cleanName.includes("burger") || cleanName.includes("бургер")) {
    return "Сочный Бургер с картофельными дольками";
  }
  if (cleanName.includes("khinkali") || cleanName.includes("хинкали")) {
    return "Классические Хинкали с говядиной и зеленью";
  }

  return TRADITIONAL_ARMENIAN_DISHES[index % TRADITIONAL_ARMENIAN_DISHES.length];
}

// ------------------- Безопасность / утилиты -------------------

// Экранирование произвольного текста перед вставкой в innerHTML.
// Использует DOM, поэтому надёжно покрывает все спецсимволы (<, >, &, ", ').
function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str == null ? '' : String(str);
  return div.innerHTML;
}

// Безопасное экранирование спецсимволов для regex И для кавычки,
// которая используется как ограничитель строки в Overpass QL.
function escapeRegex(string) {
  return string.replace(/[-\/\\^$*+?.()|[\]{}"]/g, '\\$&');
}

// Проверяет и нормализует ссылку на сайт. Возвращает null, если ссылка
// небезопасна (например, javascript:) или некорректна.
function sanitizeWebsiteUrl(rawUrl) {
  if (!rawUrl) return null;
  let candidate = rawUrl.trim();
  if (!candidate) return null;
  if (!/^https?:\/\//i.test(candidate)) {
    candidate = 'https://' + candidate;
  }
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
  } catch (e) {
    return null;
  }
  return null;
}

// Единый способ формирования id для рейтинга — не зависит от того,
// найден ресторан через поиск или через GPS, поэтому оценка не теряется.
function makePoiId(lat, lng) {
  return `poi_${lat.toFixed(6)}_${lng.toFixed(6)}`;
}

// Реестр найденных точек для безопасной привязки кнопки "Проложить путь"
// в попапах Leaflet — вместо небезопасной подстановки имени в onclick.
let poiRegistry = [];

document.addEventListener('click', (e) => {
  const btn = e.target.closest('.build-route-btn');
  if (!btn) return;
  const idx = parseInt(btn.getAttribute('data-poi-index'), 10);
  const rest = poiRegistry[idx];
  if (rest) buildRoute(rest.lat, rest.lng, rest.name);
});

// Координаты Еревана по умолчанию
let userLat = 40.179186;
let userLng = 44.499103;

const map = L.map('map').setView([userLat, userLng], 13);
L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png').addTo(map);

let userMarker = null;
let restaurantMarkers = [];
let currentRouteLine = null;
let hasLoadedRestaurants = false;

// Функция подсчета расстояния
function calculateDistance(lat1, lon1, lat2, lon2) {
  const R = 6371e3;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
            Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

// Инициализация звёздного рейтинга с сохранением в память устройства
function initStars(container, restId) {
  const stars = container.querySelectorAll('.star');
  const ratingValueEl = container.querySelector('.rating-value');

  const stored = localStorage.getItem(restId);
  const currentRating = stored !== null ? parseFloat(stored) : 4.0;
  highlightStars(stars, currentRating);

  stars.forEach(star => {
    star.addEventListener('click', (e) => {
      e.stopPropagation();
      const myVote = parseInt(star.getAttribute('data-value'), 10);

      localStorage.setItem(restId, myVote.toFixed(1));
      localStorage.setItem(`${restId}_voted`, 'true');

      highlightStars(stars, myVote);
      ratingValueEl.textContent = `${myVote.toFixed(1)} (Ваша оценка)`;
    });
  });
}

function highlightStars(stars, rating) {
  stars.forEach(star => {
    const val = parseInt(star.getAttribute('data-value'), 10);
    if (val <= Math.round(rating)) {
      star.classList.add('active');
    } else {
      star.classList.remove('active');
    }
  });
}

// ------------------- Общий рендер карточки + маркера -------------------
// Используется и для результатов поиска, и для ближайших заведений по GPS,
// чтобы не дублировать (и не рассинхронизировать) логику и фиксы.
function renderRestaurantEntry(rest, index, listEl) {
  const distText = rest.distance > 1000
    ? `${(rest.distance / 1000).toFixed(1)} км`
    : `${Math.round(rest.distance)} м`;

  const restId = makePoiId(rest.lat, rest.lng);
  const savedRating = localStorage.getItem(restId) || (3.5 + (index % 2) * 0.7).toFixed(1);
  const userHasRated = localStorage.getItem(`${restId}_voted`) === 'true';

  const signatureDish = getSignatureDish(rest.name, index);
  const safeName = escapeHtml(rest.name);
  const safeDish = escapeHtml(signatureDish);
  const safeDistText = escapeHtml(distText);
  const safeRating = escapeHtml(savedRating);

  const safeWebsite = sanitizeWebsiteUrl(rest.website);
  const websiteButtonHtml = safeWebsite
    ? `<a href="${escapeHtml(safeWebsite)}" target="_blank" rel="noopener noreferrer" class="web-btn active-web" onclick="event.stopPropagation();">🌐 Веб-сайт</a>`
    : `<span class="web-btn disabled-web">Нет веб-сайта</span>`;

  const card = document.createElement('div');
  card.className = 'restaurant-card';
  card.innerHTML = `
    <div class="restaurant-info">
      <div class="name">${safeName}</div>
      <div style="font-size: 13px; color: #d97706; margin-top: 4px; font-weight: 500;">👑 Фирменное блюдо: ${safeDish}</div>
      <div style="font-size: 11px; color: #6b7280; margin-top: 4px; margin-bottom: 8px;">📍 Координаты: ${rest.lat.toFixed(6)}, ${rest.lng.toFixed(6)}</div>

      <div style="margin-bottom: 8px;">
        ${websiteButtonHtml}
      </div>

      <div class="rating-container" data-id="${restId}">
        <span class="star" data-value="1">★</span>
        <span class="star" data-value="2">★</span>
        <span class="star" data-value="3">★</span>
        <span class="star" data-value="4">★</span>
        <span class="star" data-value="5">★</span>
        <span class="rating-value">${safeRating} ${userHasRated ? '(Ваша оценка)' : ''}</span>
      </div>
    </div>
    <div class="distance-tag">🏃 ${safeDistText}</div>
  `;

  initStars(card.querySelector('.rating-container'), restId);

  card.addEventListener('click', (e) => {
    if (!e.target.classList.contains('star') && !e.target.classList.contains('web-btn')) {
      buildRoute(rest.lat, rest.lng, rest.name);
    }
  });

  listEl.appendChild(card);

  const popupWebsiteHtml = safeWebsite
    ? `<br><a href="${escapeHtml(safeWebsite)}" target="_blank" rel="noopener noreferrer" style="display:inline-block; margin-top:5px; color:#2563eb; font-weight:bold; text-decoration:none;">🌐 Перейти на сайт</a>`
    : `<br><span style="color:#9ca3af; font-size:11px;">(Сайта нет)</span>`;

  // Индекс в реестре — единственное, что попадает в атрибут, поэтому
  // инъекция через имя ресторана здесь исключена.
  const poiIndex = poiRegistry.push(rest) - 1;

  const rMarker = L.marker([rest.lat, rest.lng]).addTo(map)
    .bindPopup(`
      <div style="text-align: center; font-family: sans-serif; width: 140px;">
        <b>${safeName}</b><br>
        ⭐ Рейтинг: ${safeRating}<br>
        👑 Блюдо: ${safeDish}<br>
        До вас: ${safeDistText}
        ${popupWebsiteHtml}<br>
        <button class="build-route-btn" data-poi-index="${poiIndex}" style="margin-top:5px; padding:3px 8px; font-size:11px; cursor:pointer;">Проложить путь</button>
      </div>
    `);

  rMarker.on('click', () => {
    buildRoute(rest.lat, rest.lng, rest.name);
  });

  restaurantMarkers.push(rMarker);
}

// Ищет через Overpass, проверяя сразу несколько тегов, где может быть
// название (не только "name" — многие заведения в Армении подписаны
// в OSM через name:en/name:ru/brand/alt_name, а сам "name" — на армянском).
async function searchOverpass(query) {
  const safeQuery = escapeRegex(query);

  const overpassQuery = `
    [out:json][timeout:25];
    nwr[~"^(name|name:en|name:ru|name:hy|brand|alt_name|operator)$"~"${safeQuery}",i](around:30000, ${userLat}, ${userLng});
    out center;
  `;

  const url = `https://overpass.openstreetmap.fr/api/interpreter?data=${encodeURIComponent(overpassQuery)}`;

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Overpass: ошибка сервера ${response.status}`);
  }

  const data = await response.json();
  console.log('Overpass ответ:', data);

  const results = [];
  (data.elements || []).forEach((element) => {
    const rLat = element.lat || (element.center && element.center.lat);
    const rLng = element.lon || (element.center && element.center.lon);
    if (rLat === undefined || rLng === undefined || isNaN(rLat) || isNaN(rLng)) return;

    const tags = element.tags || {};
    const name = tags.name || tags['name:en'] || tags['name:ru'] || tags.brand || 'Заведение без названия';
    const dist = calculateDistance(userLat, userLng, rLat, rLng);
    const website = tags.website || tags["contact:website"] || null;

    results.push({ name, lat: rLat, lng: rLng, distance: dist, website });
  });

  return results;
}

// Резервный поиск через Nominatim (геокодер OSM) — находит по частичному
// совпадению названия там, где Overpass промахнулся мимо нужного тега.
async function searchNominatim(query) {
  const nomUrl = `https://nominatim.openstreetmap.org/search?format=jsonv2&extratags=1&limit=10&q=${encodeURIComponent(query + ' Yerevan Armenia')}`;

  const response = await fetch(nomUrl, { headers: { 'Accept': 'application/json' } });
  if (!response.ok) {
    throw new Error(`Nominatim: ошибка сервера ${response.status}`);
  }

  const data = await response.json();
  console.log('Nominatim ответ:', data);

  return data.map((item) => {
    const rLat = parseFloat(item.lat);
    const rLng = parseFloat(item.lon);
    const name = item.name || (item.display_name ? item.display_name.split(',')[0] : query);
    const website = (item.extratags && item.extratags.website) || null;
    return {
      name,
      lat: rLat,
      lng: rLng,
      distance: calculateDistance(userLat, userLng, rLat, rLng),
      website
    };
  }).filter(r => !isNaN(r.lat) && !isNaN(r.lng));
}

// Поиск по названию
async function performSearch() {
  const query = document.getElementById('search-input').value.trim();
  if (!query) return;

  const listEl = document.getElementById('restaurants-list');
  const statusEl = document.getElementById('status');

  statusEl.style.display = 'block';
  statusEl.textContent = '🔍 Ищем в базе данных...';
  listEl.innerHTML = '';

  restaurantMarkers.forEach(m => map.removeLayer(m));
  restaurantMarkers = [];
  poiRegistry = [];

  let results = [];
  let hadError = false;

  try {
    results = await searchOverpass(query);
  } catch (err) {
    console.error('Overpass search failed:', err);
    hadError = true;
  }

  if (results.length === 0) {
    statusEl.textContent = '🔍 Дополнительный поиск...';
    try {
      results = await searchNominatim(query);
      hadError = false;
    } catch (err) {
      console.error('Nominatim search failed:', err);
      hadError = true;
    }
  }

  statusEl.style.display = 'none';

  if (hadError && results.length === 0) {
    statusEl.style.display = 'block';
    statusEl.textContent = '❌ Не удалось выполнить поиск. Попробуйте еще раз.';
    return;
  }

  if (results.length === 0) {
    listEl.innerHTML = '<div class="status-msg">❌ Ничего не найдено. Попробуйте ввести название иначе (например: Dargett, Lavash, Tavern).</div>';
    return;
  }

  results.sort((a, b) => a.distance - b.distance);
  results.forEach((rest, index) => renderRestaurantEntry(rest, index, listEl));

  if (restaurantMarkers.length > 0) {
    const group = new L.featureGroup(restaurantMarkers);
    map.fitBounds(group.getBounds().pad(0.1));
  }
}

// ПОСТРОЕНИЕ МАРШРУТОВ НА КАРТЕ ЧЕРЕЗ OSRM
async function buildRoute(destLat, destLng, destName) {
  if (!userLat || !userLng) {
    alert("Сначала определите свое местоположение!");
    return;
  }

  if (currentRouteLine) {
    map.removeLayer(currentRouteLine);
    currentRouteLine = null;
  }

  const routeInfoEl = document.getElementById('route-info');
  routeInfoEl.style.display = 'block';
  routeInfoEl.innerHTML = '⏳ Прокладываем путь...';

  const carUrl = `https://router.project-osrm.org/route/v1/driving/${userLng},${userLat};${destLng},${destLat}?overview=full&geometries=geojson`;

  try {
    const response = await fetch(carUrl);
    if (!response.ok) throw new Error("Не удалось построить маршрут");

    const data = await response.json();

    if (!data.routes || data.routes.length === 0) {
      routeInfoEl.innerHTML = '❌ Маршрут не найден.';
      return;
    }

    const carRoute = data.routes[0];
    const distanceMeters = carRoute.distance;

    const carDistanceKm = (distanceMeters / 1000).toFixed(1);
    const carDurationMin = Math.round(carRoute.duration / 60);

    const walkingSpeedMps = 1.25;
    const footDurationSeconds = distanceMeters / walkingSpeedMps;
    const footDurationMin = Math.round(footDurationSeconds / 60);

    let footTimeText = '';
    if (footDurationMin >= 60) {
      const hours = Math.floor(footDurationMin / 60);
      const mins = footDurationMin % 60;
      footTimeText = `${hours} ч. ${mins} мин.`;
    } else {
      footTimeText = `${footDurationMin} мин.`;
    }

    routeInfoEl.innerHTML = `
      📍 До <b>${escapeHtml(destName)}</b> осталось:
      <br>🚗 <b>На машине:</b> ${carDistanceKm} км (~<b>${carDurationMin} мин.</b>)
      <br>🚶 <b>Пешком:</b> ${carDistanceKm} км (~<b>${footTimeText}</b>)
    `;

    const coordinates = carRoute.geometry.coordinates.map(coord => [coord[1], coord[0]]);

    currentRouteLine = L.polyline(coordinates, {
      color: '#2563eb',
      weight: 6,
      opacity: 0.8
    }).addTo(map);

    map.fitBounds(currentRouteLine.getBounds(), { padding: [50, 50] });

  } catch (err) {
    routeInfoEl.innerHTML = '❌ Ошибка при расчете маршрутов.';
    console.error(err);
  }
}

// ЗАГРУЗКА РЕСТОРАНОВ ПО GPS РЯДОМ
function loadNearbyRestaurants(uLat, uLng) {
  document.getElementById('status').textContent = 'Ищем заведения в радиусе 2 км...';

  const overpassQuery = `[out:json];nwr["amenity"~"restaurant|cafe|pub|fast_food"](around:2000,${uLat},${uLng});out body center;`;
  const url = `https://overpass.openstreetmap.fr/api/interpreter?data=${encodeURIComponent(overpassQuery)}`;

  fetch(url)
    .then(res => res.text())
    .then(text => {
      if (text.trim().startsWith('<')) {
        throw new Error('Ошибочный формат ответа сервера.');
      }

      const data = JSON.parse(text);
      document.getElementById('status').style.display = 'none';
      const listEl = document.getElementById('restaurants-list');
      listEl.innerHTML = '';

      restaurantMarkers.forEach(m => map.removeLayer(m));
      restaurantMarkers = [];
      poiRegistry = [];

      if (!data.elements || data.elements.length === 0) {
        listEl.innerHTML = '<div class="status-msg">Заведения поблизости не найдены.</div>';
        return;
      }

      const restaurants = [];

      data.elements.forEach(element => {
        const rLat = element.lat || (element.center && element.center.lat);
        const rLng = element.lon || (element.center && element.center.lon);

        if (rLat === undefined || rLng === undefined || isNaN(rLat) || isNaN(rLng)) {
          console.warn("Пропущено заведение без координат:", element);
          return;
        }

        const tags = element.tags || {};
        const name = tags.name || 'Заведение без названия';
        const dist = calculateDistance(uLat, uLng, rLat, rLng);
        const website = tags.website || tags["contact:website"] || null;

        restaurants.push({ name, lat: rLat, lng: rLng, distance: dist, website });
      });

      restaurants.sort((a, b) => a.distance - b.distance);
      restaurants.slice(0, 15).forEach((rest, index) => renderRestaurantEntry(rest, index, listEl));
    })
    .catch(err => {
      document.getElementById('status').textContent = '⚠️ Проблема с базой данных ресторанов. Пробуем резерв...';
      console.error(err);
    });
}

// Включаем непрерывный GPS
navigator.geolocation.watchPosition((pos) => {
  userLat = pos.coords.latitude;
  userLng = pos.coords.longitude;

  document.getElementById('my-coords').innerHTML =
    `📍 Мои координаты: <b>${userLat.toFixed(6)}, ${userLng.toFixed(6)}</b>`;

  if (!userMarker) {
    userMarker = L.marker([userLat, userLng]).addTo(map).bindPopup("Вы здесь").openPopup();
    map.setView([userLat, userLng], 15);
  } else {
    userMarker.setLatLng([userLat, userLng]);
  }

  if (!hasLoadedRestaurants) {
    loadNearbyRestaurants(userLat, userLng);
    hasLoadedRestaurants = true;
  }
}, (err) => {
  document.getElementById('status').textContent = '⚠️ Разрешите доступ к GPS.';
}, {
  enableHighAccuracy: true,
  maximumAge: 1000,
  timeout: 10000
});

// Функция сброса маршрута и поиска
function cancelRouteAndSearch() {
  if (currentRouteLine) {
    map.removeLayer(currentRouteLine);
    currentRouteLine = null;
  }

  const routeInfoEl = document.getElementById('route-info');
  routeInfoEl.style.display = 'none';
  routeInfoEl.innerHTML = '';

  document.getElementById('search-input').value = '';
  map.setView([userLat, userLng], 15);
  loadNearbyRestaurants(userLat, userLng);
}

document.getElementById('search-input').addEventListener('keypress', function (e) {
  if (e.key === 'Enter') {
    performSearch();
  }
});

// Делает функцию доступной глобально — на случай, если кнопка поиска
// вызывается через атрибут onclick="performSearch()" прямо в HTML.
window.performSearch = performSearch;
window.cancelRouteAndSearch = cancelRouteAndSearch;
window.buildRoute = buildRoute;

// Подстраховка: если в разметке есть кнопка поиска с id="search-btn"
// (или классом .search-btn), навешиваем обработчик клика и на неё —
// это самая частая причина, почему поиск "не работает": кнопка есть,
// а обработчик на неё не был назначен.
const searchButton = document.getElementById('search-btn') || document.querySelector('.search-btn');
if (searchButton) {
  searchButton.addEventListener('click', performSearch);
}