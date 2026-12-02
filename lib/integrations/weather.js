const axios = require('axios');
const { istDate, istTime } = require('../util');

const AQI_LABELS = ['', 'Good', 'Fair', 'Moderate', 'Poor', 'Very poor'];
const kmh = ms => Math.round((ms || 0) * 3.6);

function mode(arr) {
  const c = {};
  arr.forEach(x => { c[x] = (c[x] || 0) + 1; });
  return Object.entries(c).sort((a, b) => b[1] - a[1])[0]?.[0] || '';
}

function createWeather(env = process.env) {
  async function fetchWeather() {
    const key = env.OPENWEATHER_API_KEY;
    if (!key) { const e = new Error('OPENWEATHER_API_KEY not set'); e.code = 'NOT_CONFIGURED'; throw e; }
    const lat = env.WEATHER_LAT || '18.8990', lon = env.WEATHER_LON || '81.3478';
    const q = { lat, lon, appid: key, units: 'metric' };
    const get = path => axios.get(`https://api.openweathermap.org/data/2.5/${path}`, { params: q, timeout: 8000 }).then(r => r.data);

    const [cur, fc, air] = await Promise.allSettled([get('weather'), get('forecast'), get('air_pollution')]);
    if (cur.status !== 'fulfilled') throw new Error(`weather unavailable: ${cur.reason?.message}`);
    const c = cur.value;

    const slots = fc.status === 'fulfilled' ? fc.value.list || [] : [];
    const hourly = slots.slice(0, 8).map(s => ({
      time: istTime(s.dt * 1000), temp: Math.round(s.main.temp), pop: Math.round((s.pop || 0) * 100),
      condition: s.weather?.[0]?.main || '',
    }));
    const byDay = {};
    slots.forEach(s => { (byDay[istDate(new Date(s.dt * 1000))] ||= []).push(s); });
    const daily = Object.entries(byDay).slice(0, 5).map(([date, list]) => ({
      date,
      weekday: new Date(date + 'T12:00:00Z').toLocaleDateString('en-IN', { weekday: 'short', timeZone: 'UTC' }),
      min: Math.round(Math.min(...list.map(s => s.main.temp_min))),
      max: Math.round(Math.max(...list.map(s => s.main.temp_max))),
      pop: Math.round(Math.max(...list.map(s => s.pop || 0)) * 100),
      condition: mode(list.map(s => s.weather?.[0]?.main).filter(Boolean)),
    }));

    const aqiIdx = air.status === 'fulfilled' ? air.value.list?.[0]?.main?.aqi : null;
    return {
      city: c.name || env.WEATHER_CITY || 'Dantewada',
      temp: Math.round(c.main.temp),
      feelsLike: Math.round(c.main.feels_like),
      tempMin: Math.round(c.main.temp_min),
      tempMax: Math.round(c.main.temp_max),
      condition: c.weather?.[0]?.main || '',
      description: c.weather?.[0]?.description || '',
      humidity: c.main.humidity,
      windKmh: kmh(c.wind?.speed),
      visibilityKm: Math.round((c.visibility || 10000) / 1000),
      pressure: c.main.pressure,
      sunrise: c.sys?.sunrise ? istTime(c.sys.sunrise * 1000) : '',
      sunset: c.sys?.sunset ? istTime(c.sys.sunset * 1000) : '',
      aqi: aqiIdx ? { index: aqiIdx, label: AQI_LABELS[aqiIdx] } : null,
      rainToday: daily[0] ? daily[0].pop : null,
      hourly, daily,
    };
  }
  return { fetchWeather };
}

module.exports = { createWeather };
