package io.ionic.starter;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.security.cert.Certificate;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

import javax.net.ssl.HostnameVerifier;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSession;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

public class PinnedHttpClient {

    public static class PinnedSecurityException extends IOException {
        private final String errorCode;

        public PinnedSecurityException(String errorCode, String message, Throwable cause) {
            super(message, cause);
            this.errorCode = errorCode;
        }

        public PinnedSecurityException(String errorCode, String message) {
            super(message);
            this.errorCode = errorCode;
        }

        public String getErrorCode() {
            return errorCode;
        }
    }

    public static class ResponseData {
        public final int status;
        public final String body;
        public final Map<String, String> headers;

        public ResponseData(int status, String body, Map<String, String> headers) {
            this.status = status;
            this.body = body;
            this.headers = headers;
        }
    }

    public static byte[] decodeFingerprintHex(String rawFingerprint) throws PinnedSecurityException {
        if (rawFingerprint == null || rawFingerprint.trim().isEmpty()) {
            throw new PinnedSecurityException(
                    "CERT_UNPINNED",
                    "Certificate fingerprint is required for HTTPS connections."
            );
        }

        String hex = rawFingerprint.replace(":", "").replace(" ", "").trim().toUpperCase(Locale.US);
        if (!hex.matches("^[0-9A-F]{64}$")) {
            throw new PinnedSecurityException(
                    "CERT_UNPINNED",
                    "Invalid SHA-256 certificate fingerprint format."
            );
        }

        byte[] bytes = new byte[32];
        for (int i = 0; i < 32; i++) {
            bytes[i] = (byte) Integer.parseInt(hex.substring(i * 2, i * 2 + 2), 16);
        }
        return bytes;
    }

    public static String formatFingerprint(byte[] digest) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < digest.length; i++) {
            if (i > 0) sb.append(':');
            sb.append(String.format(Locale.US, "%02X", digest[i] & 0xFF));
        }
        return sb.toString();
    }

    public static byte[] computeSha256Bytes(X509Certificate cert) throws CertificateException {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            return md.digest(cert.getEncoded());
        } catch (Exception e) {
            throw new CertificateException("Failed to compute certificate SHA-256 fingerprint.", e);
        }
    }

    public static SSLContext createPinnedSslContext(final byte[] expectedSha256) throws Exception {
        TrustManager[] trustManagers = new TrustManager[]{
                new X509TrustManager() {
                    @Override
                    public void checkClientTrusted(X509Certificate[] chain, String authType) throws CertificateException {
                        throw new CertificateException("Client certificates are not supported.");
                    }

                    @Override
                    public void checkServerTrusted(X509Certificate[] chain, String authType) throws CertificateException {
                        if (chain == null || chain.length == 0 || chain[0] == null) {
                            throw new CertificateException("CERT_INVALID: Empty server certificate chain.");
                        }
                        X509Certificate leaf = chain[0];
                        try {
                            leaf.checkValidity();
                        } catch (java.security.cert.CertificateExpiredException | java.security.cert.CertificateNotYetValidException e) {
                            throw new CertificateException("CERT_EXPIRED: Server TLS certificate is expired or not yet valid.", e);
                        }

                        byte[] actual = computeSha256Bytes(leaf);
                        if (!MessageDigest.isEqual(actual, expectedSha256)) {
                            throw new CertificateException(
                                    "CERT_MISMATCH: Server certificate fingerprint (" + formatFingerprint(actual) + ") does not match pinned fingerprint."
                            );
                        }
                    }

                    @Override
                    public X509Certificate[] getAcceptedIssuers() {
                        return new X509Certificate[0];
                    }
                }
        };

        SSLContext sslContext = SSLContext.getInstance("TLSv1.2");
        sslContext.init(null, trustManagers, new SecureRandom());
        return sslContext;
    }

    public static HostnameVerifier createPinnedHostnameVerifier(final byte[] expectedSha256) {
        return new HostnameVerifier() {
            @Override
            public boolean verify(String hostname, SSLSession session) {
                try {
                    Certificate[] peerCerts = session.getPeerCertificates();
                    if (peerCerts == null || peerCerts.length == 0 || !(peerCerts[0] instanceof X509Certificate)) {
                        return false;
                    }
                    X509Certificate leaf = (X509Certificate) peerCerts[0];
                    leaf.checkValidity();
                    byte[] actual = computeSha256Bytes(leaf);
                    return MessageDigest.isEqual(actual, expectedSha256);
                } catch (Exception e) {
                    return false;
                }
            }
        };
    }

    public static ResponseData execute(
            String urlString,
            String method,
            Map<String, String> headers,
            String body,
            int timeoutMs,
            String expectedFingerprint,
            boolean allowCleartext,
            boolean isDebugBuild
    ) throws IOException {
        URL url = new URL(urlString);
        String scheme = url.getProtocol() == null ? "" : url.getProtocol().toLowerCase(Locale.US);

        if ("http".equals(scheme)) {
            if (!isDebugBuild || !allowCleartext) {
                throw new PinnedSecurityException(
                        "CLEARTEXT_BLOCKED",
                        "Cleartext HTTP is disabled. Pair using HTTPS with certificate pinning."
                );
            }
        } else if (!"https".equals(scheme)) {
            throw new PinnedSecurityException("UNSUPPORTED_SCHEME", "Unsupported URL scheme: " + scheme);
        }

        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        conn.setConnectTimeout(Math.max(timeoutMs, 1000));
        conn.setReadTimeout(Math.max(timeoutMs, 1000));
        conn.setInstanceFollowRedirects(false);
        conn.setRequestMethod(method == null ? "GET" : method.toUpperCase(Locale.US));

        if ("https".equals(scheme)) {
            byte[] expectedBytes = decodeFingerprintHex(expectedFingerprint);
            HttpsURLConnection httpsConn = (HttpsURLConnection) conn;
            try {
                SSLContext sslContext = createPinnedSslContext(expectedBytes);
                httpsConn.setSSLSocketFactory(sslContext.getSocketFactory());
                httpsConn.setHostnameVerifier(createPinnedHostnameVerifier(expectedBytes));
            } catch (PinnedSecurityException pse) {
                throw pse;
            } catch (Exception e) {
                throw new PinnedSecurityException("TLS_INIT_FAILED", "Failed to initialize pinned TLS context.", e);
            }
        }

        if (headers != null) {
            for (Map.Entry<String, String> entry : headers.entrySet()) {
                if (entry.getKey() != null && entry.getValue() != null) {
                    conn.setRequestProperty(entry.getKey(), entry.getValue());
                }
            }
        }

        if (body != null && !body.isEmpty() && !"GET".equalsIgnoreCase(conn.getRequestMethod())) {
            conn.setDoOutput(true);
            byte[] payload = body.getBytes(StandardCharsets.UTF_8);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(payload);
                os.flush();
            } catch (IOException ioe) {
                throw wrapTlsError(ioe);
            }
        }

        int status;
        try {
            status = conn.getResponseCode();
        } catch (IOException ioe) {
            throw wrapTlsError(ioe);
        }

        InputStream stream = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
        String responseBody = readStream(stream);

        Map<String, String> responseHeaders = new HashMap<>();
        Map<String, List<String>> rawHeaders = conn.getHeaderFields();
        if (rawHeaders != null) {
            for (Map.Entry<String, List<String>> entry : rawHeaders.entrySet()) {
                if (entry.getKey() != null && entry.getValue() != null && !entry.getValue().isEmpty()) {
                    responseHeaders.put(entry.getKey().toLowerCase(Locale.US), entry.getValue().get(0));
                }
            }
        }

        conn.disconnect();
        return new ResponseData(status, responseBody, Collections.unmodifiableMap(responseHeaders));
    }

    private static IOException wrapTlsError(IOException ioe) {
        Throwable cur = ioe;
        boolean sawTlsFailure = false;
        String lastMessage = ioe.getMessage() == null ? "" : ioe.getMessage();

        while (cur != null) {
            String msg = cur.getMessage() == null ? "" : cur.getMessage();
            if (msg.contains("CERT_MISMATCH")) {
                return new PinnedSecurityException("CERT_MISMATCH", msg, ioe);
            }
            if (msg.contains("CERT_EXPIRED")
                    || cur instanceof java.security.cert.CertificateExpiredException
                    || cur instanceof java.security.cert.CertificateNotYetValidException) {
                return new PinnedSecurityException("CERT_EXPIRED", "Server TLS certificate is expired or not yet valid.", ioe);
            }
            if (cur instanceof CertificateException
                    || cur instanceof javax.net.ssl.SSLHandshakeException
                    || cur instanceof javax.net.ssl.SSLPeerUnverifiedException) {
                sawTlsFailure = true;
                if (!msg.isEmpty()) {
                    lastMessage = msg;
                }
            }
            cur = cur.getCause();
        }

        if (sawTlsFailure) {
            return new PinnedSecurityException("CERT_INVALID", "TLS certificate verification failed: " + lastMessage, ioe);
        }
        return ioe;
    }

    private static String readStream(InputStream stream) throws IOException {
        if (stream == null) {
            return "";
        }
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        byte[] buf = new byte[4096];
        int read;
        while ((read = stream.read(buf)) != -1) {
            baos.write(buf, 0, read);
        }
        return baos.toString(StandardCharsets.UTF_8.name());
    }
}
