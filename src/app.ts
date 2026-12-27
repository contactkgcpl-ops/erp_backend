import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import rateLimit from 'express-rate-limit';
import { env } from './config/env';
import routes from './routes';
import { createApiDocsRouter, getDiscoveredEndpoints } from './docs/apiDocs';
import { errorHandler } from './middleware/error.middleware';

export const app = express();

// Trust reverse proxy headers (required on Render / Vercel / Cloudflare for rate-limit & IP logging)
app.set('trust proxy', 1);
// Disable weak ETags so dynamic JSON responses (dashboards/tasks/projects) are never cached as stale 304
app.set('etag', false);

const allowedOrigins = env.CORS_ORIGIN.split(',').map((o) => o.trim()).filter(Boolean);

// Prevent browser/proxy caching of dynamic API responses
app.use('/api', (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
});

// Security Middlewares
app.use(helmet());
app.use(cors({
  origin: (origin, callback) => {
    if (!origin || allowedOrigins.includes('*') || allowedOrigins.includes(origin)) {
      callback(null, true);
    } else {
      callback(new Error(`CORS blocked for origin: ${origin}`));
    }
  },
  credentials: true
}));

// Request Logging
if (env.NODE_ENV !== 'test') {
  app.use(morgan('dev'));
}

// Rate Limiting
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 500,
  standardHeaders: true,
  legacyHeaders: false
});
app.use('/api', limiter);

// Body Parsing
app.use(express.json({ limit: '15mb' }));
app.use(express.urlencoded({ extended: true, limit: '15mb' }));

// Root API Directory Info
app.get('/', (req, res) => {
  const origin = `${req.protocol}://${req.get('host')}`;
  res.json({
    service: 'Enterprise ERP REST API',
    status: 'RUNNING',
    docsUrl: `${origin}/api-docs`,
    openApiUrl: `${origin}/api-docs/openapi.json`,
    apiIndexUrl: `${origin}/api/v1`,
    healthUrl: `${origin}/health`
  });
});

// Interactive API Docs (Swagger-style Explorer + OpenAPI JSON)
app.use('/api-docs', createApiDocsRouter());
app.get('/docs', (_req, res) => {
  res.redirect('/api-docs');
});

// Health Check
app.get('/health', (req, res) => {
  res.json({
    status: 'HEALTHY',
    service: 'Enterprise ERP REST API',
    timestamp: new Date().toISOString()
  });
});

// Versioned API Index
app.get('/api/v1', (_req, res) => {
  const endpoints = getDiscoveredEndpoints();
  res.json({
    success: true,
    service: 'Enterprise ERP REST API v1',
    docsUrl: '/api-docs',
    openApiUrl: '/api-docs/openapi.json',
    totalEndpoints: endpoints.length,
    endpoints
  });
});

// Mount Versioned API Routes
app.use('/api/v1', routes);

// Global Error Handler
app.use(errorHandler);

