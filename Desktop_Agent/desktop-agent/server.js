try {
    require('dotenv').config({ quiet: true });
} catch {
    // .env loading is optional
}

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const express = require('express');
const cors = require('cors');

const {
    checkDatabaseHealth,
    closeDatabase
} = require('./src/services/database.service');

const {
    initializeAuthSession
} = require('./src/services/auth.service');

const { initializeLocalAdmin } = require('./src/services/local-admin.service');
const { dataDirectory } = require('./src/services/database.service');
const { requireLocalhost, requireTls } = require('./src/middleware/auth.middleware');

const {
    getCpuAndTempInfoAsync,
    getBatteryInfoAsync,
    getMemoryInfo
} = require('./src/config/device.config');

const {
    lanOnlyGuard,
    securityHeaders,
    corsOriginValidator,
    sanitizeRequestBody
} = require('./src/middleware/security.middleware');

const {
    generalLimiter
} = require('./src/middleware/rate-limit.middleware');

const { resolveTlsConfiguration } = require('./src/utils/tls.util');
const { safeLogError } = require('./src/utils/logger.util');

const app = express();
const PORT = Number(process.env.PORT) || 5000;
const tlsConfig = resolveTlsConfiguration();

app.disable('x-powered-by');

// ============================================================
// SECURITY HEADERS, LAN-ONLY GUARD, CORS & RATE LIMITING
// ============================================================

app.use(securityHeaders);
app.use(lanOnlyGuard);

app.use(
    cors({
        origin: corsOriginValidator,
        methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
        allowedHeaders: ['Content-Type', 'Authorization'],
        credentials: false,
        optionsSuccessStatus: 204
    })
);

app.use(generalLimiter);

// ============================================================
// BODY PARSING & SANITIZATION
// ============================================================

app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false, limit: '1mb' }));
app.use(sanitizeRequestBody);

// ============================================================
// ROUTES
// ============================================================

const pairingRoutes = require('./src/routes/pairing.routes');
const systemRoutes = require('./src/routes/system.routes');
const applicationRoutes = require('./src/routes/application.routes');
const deviceRoutes = require('./src/routes/device.routes');
const localRoutes = require('./src/routes/local.routes');
const logsRoutes = require('./src/routes/logs.routes');
const settingsRoutes = require('./src/routes/settings.routes');
const adminRoutes = require('./src/routes/admin.routes');
const fileRoutes = require('./src/routes/file.routes');
const inputRoutes = require('./src/routes/input.routes');
const confirmationRoutes = require('./src/routes/confirmation.routes');
const localAuthRoutes = require('./src/routes/local-auth.routes');
const aiRoutes = require('./src/routes/ai.routes');
const browserRoutes = require('./src/routes/browser.routes');
const clipboardRoutes = require('./src/routes/clipboard.routes');

app.use('/pair', pairingRoutes);
app.use('/system', systemRoutes);
app.use('/application', applicationRoutes);
app.use('/device', deviceRoutes);
app.use('/local', localRoutes);
app.use('/logs', logsRoutes);
app.use('/settings', settingsRoutes);
app.use('/admin', adminRoutes);
app.use('/files', fileRoutes);
app.use('/input', inputRoutes);
app.use('/confirm', confirmationRoutes);
app.use('/local-auth', localAuthRoutes);
app.use('/ai', aiRoutes);
app.use('/browser', browserRoutes);
app.use('/clipboard', clipboardRoutes);

// ============================================================
// DESKTOP UI HOSTING (loopback + HTTPS only)
// ============================================================
// The built Angular Desktop UI is served from the agent's own HTTPS origin,
// so the UI never talks to the agent over plain HTTP or across origins.

const UI_DIRECTORY = path.resolve(
    process.env.ADC_UI_DIR || path.join(__dirname, '..', 'desktop-ui', 'dist', 'desktop-ui', 'browser')
);

const uiRouter = express.Router();
uiRouter.use(requireLocalhost);
uiRouter.use(requireTls);
uiRouter.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.set(
        'Content-Security-Policy',
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
        "img-src 'self' data:; font-src 'self' data:; connect-src 'self'; " +
        "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
    );
    next();
});
uiRouter.use(express.static(UI_DIRECTORY, { index: 'index.html', redirect: false }));
uiRouter.get(/.*/, (req, res) => {
    const indexFile = path.join(UI_DIRECTORY, 'index.html');
    if (!fs.existsSync(indexFile)) {
        return res.status(404).json({
            success: false,
            message: 'Desktop UI is not built. Run "npm run build" in Desktop_Agent/desktop-ui.'
        });
    }
    return res.sendFile(indexFile);
});
app.use('/ui', uiRouter);

// ============================================================
// ROOT STATUS ENDPOINT
// ============================================================

function sendAgentStatus(req, res) {
    const uptimeSeconds = Math.floor(process.uptime());

    res.json({
        success: true,
        message: 'AI Desktop Controller - Desktop Agent is running',
        port: PORT,
        transport: {
            protocol: tlsConfig.protocol,
            encrypted: tlsConfig.encrypted,
            fingerprint: tlsConfig.fingerprint || null,
            lanOnly: process.env.ADC_ALLOW_EXTERNAL !== 'true'
        },
        uptimeSeconds,
        startedAt: new Date(Date.now() - uptimeSeconds * 1000).toISOString()
    });
}

app.get('/', sendAgentStatus);
// Same public status under a path that does not collide with Desktop UI hosting.
app.get('/status', sendAgentStatus);

// ============================================================
// HEALTH CHECK
// ============================================================

app.get('/health', async (req, res) => {
    res.set(
        'Cache-Control',
        'no-store, no-cache, must-revalidate, proxy-revalidate'
    );

    try {
        const dbHealthy = checkDatabaseHealth();
        const [cpu, battery] = await Promise.all([
            getCpuAndTempInfoAsync(),
            getBatteryInfoAsync()
        ]);
        const memory = getMemoryInfo();

        const transport = {
            protocol: tlsConfig.protocol,
            encrypted: tlsConfig.encrypted,
            lanOnly: process.env.ADC_ALLOW_EXTERNAL !== 'true'
        };

        if (!dbHealthy) {
            return res.status(503).json({
                success: false,
                status: 'unhealthy',
                database: 'unhealthy',
                transport,
                cpu,
                battery,
                memory,
                timestamp: new Date().toISOString()
            });
        }

        return res.status(200).json({
            success: true,
            status: 'healthy',
            database: 'healthy',
            transport,
            cpu,
            battery,
            memory,
            timestamp: new Date().toISOString()
        });
    } catch (error) {
        safeLogError('[HEALTH CHECK ERROR]', error);

        return res.status(503).json({
            success: false,
            status: 'unhealthy',
            cpu: {
                utilization: null,
                temperature: null,
                unit: '°C'
            },
            timestamp: new Date().toISOString()
        });
    }
});

// ============================================================
// 404 HANDLER
// ============================================================

app.use((req, res) => {
    return res.status(404).json({
        success: false,
        message: 'Endpoint not found',
        path: req.originalUrl
    });
});

// ============================================================
// ERROR HANDLER
// ============================================================

app.use((error, req, res, next) => {
    if (res.headersSent) {
        return next(error);
    }

    if (error && error.type === 'entity.parse.failed') {
        return res.status(400).json({
            success: false,
            message: 'Invalid JSON request body'
        });
    }

    if (error && error.type === 'entity.too.large') {
        return res.status(413).json({
            success: false,
            message: 'Request body is too large'
        });
    }

    safeLogError('[SERVER ERROR]', error);

    const statusCode =
        (error && Number.isInteger(error.statusCode) && error.statusCode) || 500;

    return res.status(statusCode).json({
        success: false,
        message: (error && error.message) || 'Internal server error'
    });
});

// ============================================================
// SERVER CREATION & CRASH / RESTART RECOVERY
// ============================================================

function createServerInstance() {
    if (tlsConfig.enabled) {
        return https.createServer(tlsConfig.options, app);
    }
    return http.createServer(app);
}

let activeServer = null;
let isShuttingDown = false;

function gracefulShutdown(signal, exitCode = 0) {
    if (isShuttingDown) {
        return;
    }
    isShuttingDown = true;

    console.log(`[AGENT] Received ${signal}. Closing server and database cleanly...`);

    const finalize = () => {
        closeDatabase();
        process.exit(exitCode);
    };

    if (activeServer) {
        const forceTimer = setTimeout(finalize, 5000);
        if (typeof forceTimer.unref === 'function') {
            forceTimer.unref();
        }
        activeServer.close(() => {
            clearTimeout(forceTimer);
            finalize();
        });
    } else {
        finalize();
    }
}

if (require.main === module) {
    // Enforce TLS in production server startup unless explicitly overridden.
    const runtimeTlsConfig = resolveTlsConfiguration({ enforceProductionTls: true });
    if (!runtimeTlsConfig.enabled) {
        console.warn(`[SECURITY WARNING] ${runtimeTlsConfig.reason}`);
    }

    if (runtimeTlsConfig.enabled) {
        // Desktop UI launch links always use the HTTPS origin; never HTTP.
        initializeLocalAdmin({ dataDirectory, origin: `https://localhost:${PORT}` });
    }

    const recoveredSession = initializeAuthSession();
    if (recoveredSession) {
        console.log(
            `[AGENT] Restored active paired session for device: ${recoveredSession.deviceName}`
        );
    }

    activeServer = createServerInstance();

    activeServer.on('error', (error) => {
        safeLogError('[SERVER FATAL ERROR]', error);
        closeDatabase();
        process.exit(1);
    });

    process.on('SIGINT', () => gracefulShutdown('SIGINT', 0));
    process.on('SIGTERM', () => gracefulShutdown('SIGTERM', 0));

    process.on('uncaughtException', (error) => {
        safeLogError('[UNCAUGHT EXCEPTION]', error);
        gracefulShutdown('uncaughtException', 1);
    });

    process.on('unhandledRejection', (reason) => {
        safeLogError('[UNHANDLED REJECTION]', reason);
    });

    activeServer.listen(PORT, '0.0.0.0', () => {
        console.log('');
        console.log('==========================================');
        console.log('   AI DESKTOP CONTROLLER - DESKTOP AGENT');
        console.log('==========================================');
        console.log(`Server running on port ${PORT}`);
        console.log(
            `Transport: ${tlsConfig.enabled ? 'HTTPS (TLSv1.2+ encrypted)' : 'HTTP (unencrypted local LAN transport)'}`
        );
        console.log(
            `Network:   ${process.env.ADC_ALLOW_EXTERNAL === 'true' ? 'External allowed' : 'LAN-only enforced'}`
        );
        console.log(`Local: ${tlsConfig.protocol}://localhost:${PORT}`);
        console.log(
            runtimeTlsConfig.enabled
                ? 'Desktop UI: run "npm run open-ui" on this laptop (HTTPS, single-use sign-in link)'
                : 'Desktop UI: disabled - it requires HTTPS. Configure the TLS certificate (see README).'
        );
        console.log('==========================================');
        console.log('');
    });
}

module.exports = app;
module.exports.createServerInstance = createServerInstance;
