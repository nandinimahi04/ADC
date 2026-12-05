package io.ionic.starter;

import org.junit.After;
import org.junit.Before;
import org.junit.Test;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.KeyStore;
import java.security.cert.X509Certificate;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;

import javax.net.ssl.KeyManagerFactory;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLServerSocket;
import javax.net.ssl.SSLSocket;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

public class PinnedHttpClientTest {

    private File tempDir;

    @Before
    public void setUp() throws Exception {
        tempDir = Files.createTempDirectory("adc-pinned-tls-test-").toFile();
    }

    @After
    public void tearDown() {
        if (tempDir != null && tempDir.exists()) {
            File[] files = tempDir.listFiles();
            if (files != null) {
                for (File f : files) {
                    f.delete();
                }
            }
            tempDir.delete();
        }
    }

    private static class CertFixture {
        final File p12File;
        final String password = "changeit";
        final String fingerprint;

        CertFixture(File p12File, String fingerprint) {
            this.p12File = p12File;
            this.fingerprint = fingerprint;
        }
    }

    private CertFixture generateKeystore(String name, String startDateOffset, int validityDays) throws Exception {
        File p12 = new File(tempDir, name + ".p12");
        String keytool = System.getProperty("java.home") + File.separator + "bin" + File.separator + "keytool";

        ProcessBuilder pb = new ProcessBuilder(
                keytool,
                "-genkeypair",
                "-alias", "server",
                "-keyalg", "RSA",
                "-keysize", "2048",
                "-storetype", "PKCS12",
                "-keystore", p12.getAbsolutePath(),
                "-storepass", "changeit",
                "-keypass", "changeit",
                "-dname", "CN=127.0.0.1, O=ADC Test",
                "-startdate", startDateOffset,
                "-validity", String.valueOf(validityDays)
        );
        pb.redirectErrorStream(true);
        Process proc = pb.start();
        int exit = proc.waitFor();
        if (exit != 0) {
            throw new IllegalStateException("keytool failed with exit code " + exit);
        }

        KeyStore ks = KeyStore.getInstance("PKCS12");
        try (FileInputStream fis = new FileInputStream(p12)) {
            ks.load(fis, "changeit".toCharArray());
        }
        X509Certificate cert = (X509Certificate) ks.getCertificate("server");
        String fp = PinnedHttpClient.formatFingerprint(PinnedHttpClient.computeSha256Bytes(cert));
        return new CertFixture(p12, fp);
    }

    private SSLServerSocket startTlsServer(CertFixture fixture, AtomicBoolean receivedHttpRequest) throws Exception {
        KeyStore ks = KeyStore.getInstance("PKCS12");
        try (FileInputStream fis = new FileInputStream(fixture.p12File)) {
            ks.load(fis, fixture.password.toCharArray());
        }
        KeyManagerFactory kmf = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm());
        kmf.init(ks, fixture.password.toCharArray());

        SSLContext ctx = SSLContext.getInstance("TLSv1.2");
        ctx.init(kmf.getKeyManagers(), null, null);

        SSLServerSocket server = (SSLServerSocket) ctx.getServerSocketFactory().createServerSocket(
                0, 10, InetAddress.getByName("127.0.0.1")
        );

        Thread t = new Thread(() -> {
            while (!server.isClosed()) {
                try (SSLSocket socket = (SSLSocket) server.accept()) {
                    BufferedReader reader = new BufferedReader(
                            new InputStreamReader(socket.getInputStream(), StandardCharsets.UTF_8)
                    );
                    String line = reader.readLine();
                    if (line != null && !line.isEmpty()) {
                        receivedHttpRequest.set(true);
                        while ((line = reader.readLine()) != null && !line.isEmpty()) {
                            // drain headers
                        }
                        byte[] body = "{\"success\":true}".getBytes(StandardCharsets.UTF_8);
                        OutputStream out = socket.getOutputStream();
                        out.write(("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: " + body.length + "\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
                        out.write(body);
                        out.flush();
                    }
                } catch (Exception ignored) {
                    // Expected when handshake fails or server closes
                }
            }
        });
        t.setDaemon(true);
        t.start();
        return server;
    }

    @Test
    public void pinnedCertificateAllowsValidConnectionAndRejectsMismatchBeforeSendingToken() throws Exception {
        CertFixture cert1 = generateKeystore("cert1", "-1d", 30);
        CertFixture cert2 = generateKeystore("cert2", "-1d", 30);

        AtomicBoolean receivedHttp = new AtomicBoolean(false);
        try (SSLServerSocket server = startTlsServer(cert1, receivedHttp)) {
            String url = "https://127.0.0.1:" + server.getLocalPort() + "/system/info";
            Map<String, String> headers = new HashMap<>();
            headers.put("Authorization", "Bearer top-secret-token");

            // 1. Exact matching fingerprint succeeds
            PinnedHttpClient.ResponseData ok = PinnedHttpClient.execute(
                    url, "GET", headers, null, 5000, cert1.fingerprint, false, false
            );
            assertEquals(200, ok.status);
            assertTrue(ok.body.contains("true"));
            assertTrue(receivedHttp.get());

            // 2. Mismatched fingerprint fails BEFORE sending Authorization header
            receivedHttp.set(false);
            try {
                PinnedHttpClient.execute(
                        url, "GET", headers, null, 5000, cert2.fingerprint, false, false
                );
                fail("Expected PinnedSecurityException on fingerprint mismatch");
            } catch (PinnedHttpClient.PinnedSecurityException pse) {
                assertEquals("CERT_MISMATCH", pse.getErrorCode());
                assertFalse("Auth token must never be transmitted on cert mismatch", receivedHttp.get());
            }
        }
    }

    @Test
    public void rejectsExpiredCertificateAndUnpinnedAndCleartextInRelease() throws Exception {
        CertFixture expiredCert = generateKeystore("expired", "-10d", 2);
        AtomicBoolean receivedHttp = new AtomicBoolean(false);

        try (SSLServerSocket server = startTlsServer(expiredCert, receivedHttp)) {
            String url = "https://127.0.0.1:" + server.getLocalPort() + "/system/info";

            // 1. Expired cert rejected even if fingerprint matches
            try {
                PinnedHttpClient.execute(
                        url, "GET", Collections.emptyMap(), null, 5000, expiredCert.fingerprint, false, false
                );
                fail("Expected CERT_EXPIRED");
            } catch (PinnedHttpClient.PinnedSecurityException pse) {
                assertEquals("CERT_EXPIRED", pse.getErrorCode());
                assertFalse(receivedHttp.get());
            }

            // 2. Missing fingerprint rejected
            try {
                PinnedHttpClient.execute(
                        url, "GET", Collections.emptyMap(), null, 5000, "", false, false
                );
                fail("Expected CERT_UNPINNED");
            } catch (PinnedHttpClient.PinnedSecurityException pse) {
                assertEquals("CERT_UNPINNED", pse.getErrorCode());
            }
        }

        // 3. Cleartext HTTP blocked in non-debug (production) build even if allowCleartext=true
        try {
            PinnedHttpClient.execute(
                    "http://192.168.1.50:5000/system/info",
                    "GET",
                    Collections.emptyMap(),
                    null,
                    5000,
                    null,
                    true,
                    false
            );
            fail("Expected CLEARTEXT_BLOCKED");
        } catch (PinnedHttpClient.PinnedSecurityException pse) {
            assertEquals("CLEARTEXT_BLOCKED", pse.getErrorCode());
        }
    }
}
