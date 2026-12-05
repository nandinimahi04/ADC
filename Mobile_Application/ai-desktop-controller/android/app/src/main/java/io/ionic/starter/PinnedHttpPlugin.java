package io.ionic.starter;

import android.content.pm.ApplicationInfo;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.HashMap;
import java.util.Iterator;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(name = "PinnedHttp")
public class PinnedHttpPlugin extends Plugin {

    private final ExecutorService executor = Executors.newCachedThreadPool();

    private boolean isDebugBuild() {
        return (getContext().getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
    }

    @PluginMethod
    public void request(PluginCall call) {
        final String url = call.getString("url");
        final String method = call.getString("method", "GET");
        final String body = call.getString("body", null);
        final String expectedFingerprint = call.getString("expectedFingerprint", null);
        final boolean allowCleartext = Boolean.TRUE.equals(call.getBoolean("allowCleartext", false));
        final int timeoutMs = call.getInt("timeoutMs", 15000);
        final JSObject headersObj = call.getObject("headers", new JSObject());

        if (url == null || url.trim().isEmpty()) {
            call.reject("url is required", "INVALID_REQUEST");
            return;
        }

        final Map<String, String> headers = new HashMap<>();
        if (headersObj != null) {
            Iterator<String> keys = headersObj.keys();
            while (keys.hasNext()) {
                String k = keys.next();
                String v = headersObj.getString(k);
                if (v != null) {
                    headers.put(k, v);
                }
            }
        }

        final boolean debugBuild = isDebugBuild();

        executor.execute(() -> {
            try {
                PinnedHttpClient.ResponseData res = PinnedHttpClient.execute(
                        url,
                        method,
                        headers,
                        body,
                        timeoutMs,
                        expectedFingerprint,
                        allowCleartext,
                        debugBuild
                );

                JSObject out = new JSObject();
                out.put("status", res.status);
                out.put("body", res.body);

                JSObject outHeaders = new JSObject();
                for (Map.Entry<String, String> entry : res.headers.entrySet()) {
                    outHeaders.put(entry.getKey(), entry.getValue());
                }
                out.put("headers", outHeaders);
                call.resolve(out);
            } catch (PinnedHttpClient.PinnedSecurityException pse) {
                call.reject(pse.getMessage(), pse.getErrorCode(), pse);
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "Network request failed", "NETWORK_ERROR", e);
            }
        });
    }
}
