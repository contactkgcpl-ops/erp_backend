import { Router, Request, Response } from 'express';
import { apiModules } from '../routes';
import { authenticateToken } from '../middleware/auth.middleware';

export interface DiscoveredEndpoint {
  method: string;
  path: string;
  tag: string;
  requiresAuth: boolean;
  pathParams: string[];
}

interface ExpressLayer {
  name?: string;
  handle?: unknown;
  regexp?: RegExp & { fast_slash?: boolean };
  route?: {
    path?: string | string[];
    methods?: Record<string, boolean>;
    stack?: Array<{ handle?: unknown; name?: string }>;
  };
}

interface RouterLike {
  stack?: ExpressLayer[];
}

function joinPaths(...parts: string[]): string {
  const cleaned = parts
    .map((part) => part.trim())
    .filter((part) => part && part !== '/')
    .map((part) => part.replace(/^\/+|\/+$/g, ''));
  return '/' + cleaned.join('/');
}

function extractPathParams(fullPath: string): string[] {
  const matches = fullPath.match(/:([A-Za-z0-9_]+)/g) || [];
  return matches.map((m) => m.slice(1));
}

function toOpenApiPath(expressPath: string): string {
  return expressPath.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
}

function collectRouterEndpoints(
  router: RouterLike,
  basePath: string,
  tag: string,
  inheritedAuth: boolean,
  out: DiscoveredEndpoint[]
): void {
  const stack = router?.stack || [];
  let currentAuth = inheritedAuth;

  for (const layer of stack) {
    if (layer.handle === authenticateToken) {
      currentAuth = true;
      continue;
    }

    if (layer.route && layer.route.path) {
      const routePaths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
      const routeStack = layer.route.stack || [];
      const routeHasAuth = currentAuth || routeStack.some((s) => s.handle === authenticateToken);
      const methods = Object.entries(layer.route.methods || {})
        .filter(([, enabled]) => Boolean(enabled))
        .map(([method]) => method.toUpperCase());

      for (const routePath of routePaths) {
        const fullPath = joinPaths(basePath, routePath);
        for (const method of methods) {
          out.push({
            method,
            path: fullPath,
            tag,
            requiresAuth: routeHasAuth,
            pathParams: extractPathParams(fullPath)
          });
        }
      }
      continue;
    }

    // Handle nested Express routers if a module defines sub-routers
    if (layer.name === 'router' && layer.handle && typeof layer.handle === 'function') {
      const nestedRouter = layer.handle as RouterLike;
      const nestedPrefix = extractMountPrefix(layer.regexp);
      collectRouterEndpoints(nestedRouter, joinPaths(basePath, nestedPrefix), tag, currentAuth, out);
    }
  }
}

function extractMountPrefix(regexp?: RegExp & { fast_slash?: boolean }): string {
  if (!regexp || regexp.fast_slash) return '';
  const match = regexp.source.match(/^\^\\\/([^\\(]+)/);
  return match ? `/${match[1].replace(/\\\//g, '/')}` : '';
}

/**
 * Introspects all registered Express API modules under /api/v1.
 */
export function getDiscoveredEndpoints(): DiscoveredEndpoint[] {
  const endpoints: DiscoveredEndpoint[] = [
    {
      method: 'GET',
      path: '/health',
      tag: 'System',
      requiresAuth: false,
      pathParams: []
    },
    {
      method: 'GET',
      path: '/api/v1',
      tag: 'System',
      requiresAuth: false,
      pathParams: []
    }
  ];

  for (const mod of apiModules) {
    collectRouterEndpoints(mod.router as unknown as RouterLike, joinPaths('/api/v1', mod.prefix), mod.tag, false, endpoints);
  }

  return endpoints;
}

/**
 * Builds an OpenAPI 3.0.3 specification document from discovered Express routes.
 */
export function buildOpenApiSpec(serverOrigin?: string) {
  const endpoints = getDiscoveredEndpoints();
  const paths: Record<string, Record<string, unknown>> = {};

  for (const ep of endpoints) {
    const oaPath = toOpenApiPath(ep.path);
    if (!paths[oaPath]) {
      paths[oaPath] = {};
    }

    const parameters = ep.pathParams.map((param) => ({
      name: param,
      in: 'path',
      required: true,
      schema: { type: 'string' }
    }));

    const operation: Record<string, unknown> = {
      tags: [ep.tag],
      summary: `${ep.method} ${ep.path}`,
      parameters,
      responses: {
        '200': { description: 'Successful response' },
        ...(ep.requiresAuth ? { '401': { description: 'Unauthorized - Bearer token required' } } : {})
      }
    };

    if (ep.requiresAuth) {
      operation.security = [{ bearerAuth: [] }];
    }

    if (['POST', 'PUT', 'PATCH'].includes(ep.method)) {
      operation.requestBody = {
        required: false,
        content: {
          'application/json': {
            schema: { type: 'object' }
          }
        }
      };
    }

    paths[oaPath][ep.method.toLowerCase()] = operation;
  }

  return {
    openapi: '3.0.3',
    info: {
      title: 'Enterprise ERP REST API',
      version: '1.0.0',
      description: 'Auto-generated interactive API directory for all ERP backend endpoints.'
    },
    servers: serverOrigin ? [{ url: serverOrigin }] : [{ url: '/' }],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT'
        }
      }
    },
    paths
  };
}

const DOCS_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>ERP REST API Docs</title>
  <link rel="stylesheet" href="/api-docs/style.css" />
</head>
<body>
  <header class="topbar">
    <div class="topbar-inner">
      <div>
        <h1>Enterprise ERP REST API</h1>
        <p class="subtitle">Live interactive endpoint directory &bull; OpenAPI 3.0.3</p>
      </div>
      <div class="topbar-actions">
        <a class="btn btn-secondary" href="/api-docs/openapi.json" target="_blank" rel="noopener">OpenAPI JSON</a>
        <a class="btn btn-secondary" href="/api/v1" target="_blank" rel="noopener">Routes JSON</a>
      </div>
    </div>
  </header>

  <main class="container">
    <section class="panel auth-panel">
      <div class="auth-grid">
        <div>
          <label class="label" for="tokenInput">Bearer Token (JWT)</label>
          <div class="row">
            <input id="tokenInput" type="text" class="input" placeholder="Paste JWT token or use Quick Login..." />
            <button id="saveTokenBtn" class="btn btn-primary" type="button">Set Token</button>
            <button id="clearTokenBtn" class="btn btn-secondary" type="button">Clear</button>
          </div>
        </div>
        <form id="quickLoginForm" class="quick-login">
          <label class="label">Quick Login (/api/v1/auth/login)</label>
          <div class="row">
            <input id="loginEmail" type="email" class="input" placeholder="Email" required />
            <input id="loginPassword" type="password" class="input" placeholder="Password" required />
            <button class="btn btn-primary" type="submit">Login</button>
          </div>
          <div id="loginStatus" class="status-text"></div>
        </form>
      </div>
    </section>

    <section class="panel filter-panel">
      <div class="filter-row">
        <input id="searchInput" type="search" class="input search-input" placeholder="Search path or module (e.g. /products, /orders, /auth)..." />
        <div id="methodFilters" class="method-filters">
          <button class="pill active" data-method="ALL" type="button">ALL</button>
          <button class="pill" data-method="GET" type="button">GET</button>
          <button class="pill" data-method="POST" type="button">POST</button>
          <button class="pill" data-method="PUT" type="button">PUT</button>
          <button class="pill" data-method="PATCH" type="button">PATCH</button>
          <button class="pill" data-method="DELETE" type="button">DELETE</button>
        </div>
      </div>
      <div id="statsBar" class="stats-bar">Loading endpoints...</div>
    </section>

    <section id="groupsContainer" class="groups"></section>
  </main>

  <script src="/api-docs/app.js"></script>
</body>
</html>`;

const DOCS_CSS = `
* { box-sizing: border-box; }
body {
  margin: 0;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  background: #f8fafc;
  color: #0f172a;
}
.topbar {
  background: #ffffff;
  border-bottom: 1px solid #e2e8f0;
  padding: 16px 24px;
}
.topbar-inner {
  max-width: 1180px;
  margin: 0 auto;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
}
h1 { margin: 0; font-size: 20px; font-weight: 700; }
.subtitle { margin: 4px 0 0; font-size: 13px; color: #64748b; }
.topbar-actions { display: flex; gap: 8px; }
.container { max-width: 1180px; margin: 20px auto; padding: 0 16px 48px; }
.panel {
  background: #ffffff;
  border: 1px solid #e2e8f0;
  border-radius: 10px;
  padding: 16px;
  margin-bottom: 16px;
}
.auth-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
  gap: 16px;
}
.label { display: block; font-size: 12px; font-weight: 600; color: #475569; margin-bottom: 6px; }
.row { display: flex; gap: 8px; flex-wrap: wrap; }
.input {
  flex: 1;
  min-width: 140px;
  padding: 8px 10px;
  border: 1px solid #cbd5e1;
  border-radius: 6px;
  font-size: 13px;
}
.btn {
  padding: 8px 14px;
  border-radius: 6px;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  text-decoration: none;
  border: 1px solid transparent;
  display: inline-flex;
  align-items: center;
}
.btn-primary { background: #2563eb; color: #ffffff; }
.btn-primary:hover { background: #1d4ed8; }
.btn-secondary { background: #f1f5f9; color: #0f172a; border-color: #cbd5e1; }
.btn-secondary:hover { background: #e2e8f0; }
.status-text { margin-top: 6px; font-size: 12px; color: #475569; }
.filter-row { display: flex; gap: 12px; flex-wrap: wrap; align-items: center; }
.search-input { min-width: 260px; }
.method-filters { display: flex; gap: 6px; flex-wrap: wrap; }
.pill {
  padding: 6px 12px;
  border-radius: 999px;
  border: 1px solid #cbd5e1;
  background: #ffffff;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.pill.active { background: #0f172a; color: #ffffff; border-color: #0f172a; }
.stats-bar { margin-top: 10px; font-size: 12px; color: #64748b; }
.group-card {
  background: #ffffff;
  border: 1px solid #e2e8f0;
  border-radius: 10px;
  margin-bottom: 14px;
  overflow: hidden;
}
.group-header {
  width: 100%;
  background: #f8fafc;
  border: 0;
  border-bottom: 1px solid #e2e8f0;
  padding: 12px 16px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  cursor: pointer;
  font-size: 15px;
  font-weight: 700;
  color: #0f172a;
}
.group-count { font-size: 12px; font-weight: 600; color: #64748b; }
.endpoint-item { border-bottom: 1px solid #f1f5f9; }
.endpoint-item:last-child { border-bottom: 0; }
.endpoint-summary {
  width: 100%;
  background: #ffffff;
  border: 0;
  padding: 10px 16px;
  display: flex;
  align-items: center;
  gap: 12px;
  cursor: pointer;
  text-align: left;
}
.endpoint-summary:hover { background: #f8fafc; }
.method-badge {
  min-width: 64px;
  text-align: center;
  padding: 3px 8px;
  border-radius: 5px;
  font-size: 11px;
  font-weight: 700;
  color: #ffffff;
}
.method-GET { background: #2563eb; }
.method-POST { background: #16a34a; }
.method-PUT { background: #d97706; }
.method-PATCH { background: #7c3aed; }
.method-DELETE { background: #dc2626; }
.endpoint-path { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 13px; color: #0f172a; flex: 1; }
.auth-tag {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 999px;
  background: #fef3c7;
  color: #92400e;
  font-weight: 600;
}
.public-tag {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 999px;
  background: #dcfce7;
  color: #166534;
  font-weight: 600;
}
.endpoint-try {
  padding: 12px 16px 16px;
  background: #f8fafc;
  border-top: 1px solid #e2e8f0;
  display: none;
}
.endpoint-try.open { display: block; }
.try-grid { display: grid; gap: 10px; }
.textarea {
  width: 100%;
  min-height: 92px;
  padding: 8px 10px;
  border: 1px solid #cbd5e1;
  border-radius: 6px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
}
.response-box {
  margin-top: 10px;
  background: #0f172a;
  color: #e2e8f0;
  border-radius: 6px;
  padding: 10px 12px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 320px;
  overflow: auto;
}
`;

const DOCS_JS = `
(function () {
  var state = {
    endpoints: [],
    method: 'ALL',
    query: '',
    token: localStorage.getItem('erp_docs_token') || localStorage.getItem('erp_token') || ''
  };

  var tokenInput = document.getElementById('tokenInput');
  var saveTokenBtn = document.getElementById('saveTokenBtn');
  var clearTokenBtn = document.getElementById('clearTokenBtn');
  var quickLoginForm = document.getElementById('quickLoginForm');
  var loginStatus = document.getElementById('loginStatus');
  var searchInput = document.getElementById('searchInput');
  var methodFilters = document.getElementById('methodFilters');
  var statsBar = document.getElementById('statsBar');
  var groupsContainer = document.getElementById('groupsContainer');

  tokenInput.value = state.token;

  saveTokenBtn.addEventListener('click', function () {
    state.token = tokenInput.value.trim();
    if (state.token) {
      localStorage.setItem('erp_docs_token', state.token);
      loginStatus.textContent = 'Bearer token saved for test requests.';
    }
  });

  clearTokenBtn.addEventListener('click', function () {
    state.token = '';
    tokenInput.value = '';
    localStorage.removeItem('erp_docs_token');
    loginStatus.textContent = 'Token cleared.';
  });

  quickLoginForm.addEventListener('submit', function (e) {
    e.preventDefault();
    var email = document.getElementById('loginEmail').value.trim();
    var password = document.getElementById('loginPassword').value;
    loginStatus.textContent = 'Signing in...';

    fetch('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email, password: password })
    })
      .then(function (r) { return r.json().then(function (d) { return { status: r.status, body: d }; }); })
      .then(function (res) {
        var token = res.body && res.body.data && res.body.data.accessToken;
        if (token) {
          state.token = token;
          tokenInput.value = token;
          localStorage.setItem('erp_docs_token', token);
          loginStatus.textContent = 'Signed in! JWT token loaded.';
        } else {
          loginStatus.textContent = 'Login failed (' + res.status + '): ' + (res.body && res.body.message ? res.body.message : 'Check credentials');
        }
      })
      .catch(function (err) {
        loginStatus.textContent = 'Error: ' + err.message;
      });
  });

  searchInput.addEventListener('input', function () {
    state.query = searchInput.value.trim().toLowerCase();
    render();
  });

  methodFilters.addEventListener('click', function (e) {
    var btn = e.target.closest('button[data-method]');
    if (!btn) return;
    state.method = btn.getAttribute('data-method');
    var buttons = methodFilters.querySelectorAll('.pill');
    buttons.forEach(function (b) { b.classList.remove('active'); });
    btn.classList.add('active');
    render();
  });

  function render() {
    var filtered = state.endpoints.filter(function (ep) {
      if (state.method !== 'ALL' && ep.method !== state.method) return false;
      if (state.query) {
        var text = (ep.path + ' ' + ep.tag + ' ' + ep.method).toLowerCase();
        if (text.indexOf(state.query) === -1) return false;
      }
      return true;
    });

    var groups = {};
    var order = [];
    filtered.forEach(function (ep) {
      if (!groups[ep.tag]) {
        groups[ep.tag] = [];
        order.push(ep.tag);
      }
      groups[ep.tag].push(ep);
    });

    statsBar.textContent = 'Showing ' + filtered.length + ' of ' + state.endpoints.length + ' endpoints across ' + order.length + ' modules';
    groupsContainer.innerHTML = '';

    order.forEach(function (tag) {
      var card = document.createElement('div');
      card.className = 'group-card';

      var header = document.createElement('button');
      header.type = 'button';
      header.className = 'group-header';

      var titleSpan = document.createElement('span');
      titleSpan.textContent = tag;
      var countSpan = document.createElement('span');
      countSpan.className = 'group-count';
      countSpan.textContent = groups[tag].length + ' endpoints';
      header.appendChild(titleSpan);
      header.appendChild(countSpan);

      var list = document.createElement('div');
      header.addEventListener('click', function () {
        list.hidden = !list.hidden;
      });

      groups[tag].forEach(function (ep) {
        var item = document.createElement('div');
        item.className = 'endpoint-item';

        var summary = document.createElement('button');
        summary.type = 'button';
        summary.className = 'endpoint-summary';

        var badge = document.createElement('span');
        badge.className = 'method-badge method-' + ep.method;
        badge.textContent = ep.method;

        var pathEl = document.createElement('span');
        pathEl.className = 'endpoint-path';
        pathEl.textContent = ep.path;

        var authEl = document.createElement('span');
        authEl.className = ep.requiresAuth ? 'auth-tag' : 'public-tag';
        authEl.textContent = ep.requiresAuth ? 'Auth Required' : 'Public';

        summary.appendChild(badge);
        summary.appendChild(pathEl);
        summary.appendChild(authEl);

        var tryBox = document.createElement('div');
        tryBox.className = 'endpoint-try';

        summary.addEventListener('click', function () {
          tryBox.classList.toggle('open');
        });

        var tryGrid = document.createElement('div');
        tryGrid.className = 'try-grid';

        var paramInputs = {};
        if (ep.pathParams && ep.pathParams.length > 0) {
          ep.pathParams.forEach(function (param) {
            var lbl = document.createElement('label');
            lbl.className = 'label';
            lbl.textContent = 'Path Param :' + param;
            var inp = document.createElement('input');
            inp.type = 'text';
            inp.className = 'input';
            inp.placeholder = 'Enter ' + param;
            paramInputs[param] = inp;
            tryGrid.appendChild(lbl);
            tryGrid.appendChild(inp);
          });
        }

        var queryLbl = document.createElement('label');
        queryLbl.className = 'label';
        queryLbl.textContent = 'Query String (optional, e.g. page=1&limit=20)';
        var queryInp = document.createElement('input');
        queryInp.type = 'text';
        queryInp.className = 'input';
        queryInp.placeholder = 'key=value&...';
        tryGrid.appendChild(queryLbl);
        tryGrid.appendChild(queryInp);

        var bodyTextarea = null;
        if (ep.method === 'POST' || ep.method === 'PUT' || ep.method === 'PATCH') {
          var bodyLbl = document.createElement('label');
          bodyLbl.className = 'label';
          bodyLbl.textContent = 'JSON Request Body';
          bodyTextarea = document.createElement('textarea');
          bodyTextarea.className = 'textarea';
          bodyTextarea.value = '{}';
          tryGrid.appendChild(bodyLbl);
          tryGrid.appendChild(bodyTextarea);
        }

        var execBtn = document.createElement('button');
        execBtn.type = 'button';
        execBtn.className = 'btn btn-primary';
        execBtn.textContent = 'Execute ' + ep.method;

        var responseBox = document.createElement('pre');
        responseBox.className = 'response-box';
        responseBox.hidden = true;

        execBtn.addEventListener('click', function () {
          var targetPath = ep.path;
          Object.keys(paramInputs).forEach(function (key) {
            var val = paramInputs[key].value.trim();
            targetPath = targetPath.replace(':' + key, encodeURIComponent(val || key));
          });
          var qs = queryInp.value.trim().replace(/^\\?/, '');
          if (qs) targetPath += '?' + qs;

          var headers = {};
          if (state.token) {
            headers['Authorization'] = 'Bearer ' + state.token;
          }
          var options = { method: ep.method, headers: headers };

          if (bodyTextarea) {
            headers['Content-Type'] = 'application/json';
            options.body = bodyTextarea.value;
          }

          responseBox.hidden = false;
          responseBox.textContent = 'Sending request to ' + targetPath + '...';
          var startedAt = Date.now();

          fetch(targetPath, options)
            .then(function (res) {
              var elapsed = Date.now() - startedAt;
              return res.text().then(function (text) {
                var formatted = text;
                try {
                  formatted = JSON.stringify(JSON.parse(text), null, 2);
                } catch (_err) {}
                responseBox.textContent = 'HTTP ' + res.status + ' (' + elapsed + ' ms)\\n\\n' + formatted;
              });
            })
            .catch(function (err) {
              responseBox.textContent = 'Request failed: ' + err.message;
            });
        });

        tryGrid.appendChild(execBtn);
        tryBox.appendChild(tryGrid);
        tryBox.appendChild(responseBox);

        item.appendChild(summary);
        item.appendChild(tryBox);
        list.appendChild(item);
      });

      card.appendChild(header);
      card.appendChild(list);
      groupsContainer.appendChild(card);
    });
  }

  fetch('/api-docs/routes.json')
    .then(function (r) { return r.json(); })
    .then(function (data) {
      state.endpoints = data.endpoints || [];
      render();
    })
    .catch(function (err) {
      statsBar.textContent = 'Failed to load API routes: ' + err.message;
    });
})();
`;

/**
 * Router serving the interactive API docs UI, OpenAPI 3.0.3 JSON, and raw routes list.
 */
export function createApiDocsRouter(): Router {
  const router = Router();

  router.get('/', (_req: Request, res: Response) => {
    res.type('text/html').send(DOCS_HTML);
  });

  router.get('/style.css', (_req: Request, res: Response) => {
    res.type('text/css').send(DOCS_CSS);
  });

  router.get('/app.js', (_req: Request, res: Response) => {
    res.type('application/javascript').send(DOCS_JS);
  });

  router.get('/routes.json', (_req: Request, res: Response) => {
    const endpoints = getDiscoveredEndpoints();
    res.json({
      success: true,
      total: endpoints.length,
      endpoints
    });
  });

  router.get('/openapi.json', (req: Request, res: Response) => {
    const origin = `${req.protocol}://${req.get('host')}`;
    res.json(buildOpenApiSpec(origin));
  });

  return router;
}
