const axios = require('axios');

// Shared client for the sibling apps (Review Dashboard, JanPrayas, grievance
// bot). Optional login: if credentials are configured we fetch a bearer token,
// cache it, and transparently re-login once on a 401.
function createUpstream({ base, user, pass, loginPath, tokenField, loginBody, timeout = 8000 }) {
  const http = axios.create({ baseURL: base, timeout, headers: { Accept: 'application/json' } });
  let token = null;

  async function login() {
    const { data } = await http.post(loginPath, loginBody ? loginBody(user, pass) : { username: user, password: pass });
    token = data?.[tokenField];
    if (!token) throw new Error('login returned no token');
    return token;
  }

  async function get(path, params, { anonymous = false } = {}) {
    const hasCreds = Boolean(user && pass) && !anonymous;
    const run = async () => {
      if (hasCreds && !token) await login();
      return http.get(path, { params, headers: hasCreds && token ? { Authorization: `Bearer ${token}` } : {} });
    };
    try {
      return (await run()).data;
    } catch (err) {
      if (err.response?.status === 401 && hasCreds) {
        token = null;
        return (await run()).data;
      }
      throw err;
    }
  }

  return { get, hasCreds: Boolean(user && pass), base };
}

function isJson(d) {
  return d !== null && typeof d === 'object';
}

module.exports = { createUpstream, isJson };
