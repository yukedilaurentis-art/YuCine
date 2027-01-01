export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const proxy = (target) => {
      const init = { method: request.method, headers: new Headers(request.headers), redirect: 'manual' };
      if (request.method !== 'GET' && request.method !== 'HEAD') init.body = request.body;
      return fetch(target, init);
    };
    if (url.pathname.startsWith('/api/')) {
      return proxy('https://yucine-production.up.railway.app' + url.pathname + url.search);
    }
    // Firebase Auth no mesmo domínio: handler/iframe do login Google servidos
    // a partir de yucine-yuapps.pages.dev (authDomain = próprio host), para o
    // sessionStorage não ser particionado no iOS ("missing initial state").
    if (url.pathname.startsWith('/__/auth/') || url.pathname === '/__/firebase/init.json') {
      return proxy('https://gen-lang-client-0722806825.firebaseapp.com' + url.pathname + url.search);
    }
    return env.ASSETS.fetch(request);
  }
};
