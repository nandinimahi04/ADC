package io.ionic.starter;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;

import androidx.lifecycle.Lifecycle;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;

import java.util.ArrayList;
import java.util.regex.Pattern;

/**
 * On-device speech-to-text for the AI chat microphone button.
 *
 * Privacy rules:
 * - Only the on-device recogniser is used (SpeechRecognizer.createOnDeviceSpeechRecognizer,
 *   Android 12+). The network-capable SpeechRecognizer.createSpeechRecognizer() and the
 *   RecognizerIntent activity are never used, so there is no fallback to a cloud recogniser:
 *   if the phone has no on-device recogniser, voice input reports "unavailable".
 * - This class opens no network connections and never stores or logs audio or text. The
 *   recognised text is returned only to the app's WebView.
 * - The microphone is used only between an explicit start() (the user's tap) and the end of
 *   that one utterance: result, error, stop(), cancel(), the app being paused or destroyed,
 *   or the MAX_SESSION_MS watchdog.
 *
 * Threading: all recogniser and session state is touched on the main thread only.
 */
@CapacitorPlugin(
        name = "LocalSpeech",
        permissions = {
                @Permission(alias = LocalSpeechPlugin.MICROPHONE, strings = { Manifest.permission.RECORD_AUDIO })
        }
)
public class LocalSpeechPlugin extends Plugin {

    static final String MICROPHONE = "microphone";
    private static final int MAX_TEXT_CHARS = 500;
    /** Hard upper bound for one session, even if the WebView stops responding (JS stops at 30 s). */
    private static final long MAX_SESSION_MS = 45_000;
    private static final Pattern LANGUAGE_TAG = Pattern.compile("^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,2}$");

    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable watchdog = () -> finishWithError("CANCELLED", "Voice input stopped after the maximum listening time.");

    // Main thread only.
    private SpeechRecognizer recognizer;
    private PluginCall activeCall;

    @PluginMethod
    public void isAvailable(PluginCall call) {
        String reason = unavailableReason();
        JSObject result = new JSObject();
        result.put("available", reason == null);
        result.put("reason", reason == null ? "" : reason);
        call.resolve(result);
    }

    /** Listens for one utterance; resolves with { text } when recognition finishes. */
    @PluginMethod
    public void start(PluginCall call) {
        String reason = unavailableReason();
        if (reason != null) {
            call.reject("On-device speech recognition is not available (" + reason + ").", "UNAVAILABLE");
            return;
        }
        if (getPermissionState(MICROPHONE) != PermissionState.GRANTED) {
            call.reject("Microphone permission has not been granted.", "PERMISSION_DENIED");
            return;
        }
        String language = call.getString("language");
        if (language != null && !LANGUAGE_TAG.matcher(language).matches()) {
            call.reject("Invalid language tag.", "ERROR");
            return;
        }
        main.post(() -> startOnMainThread(call, language));
    }

    /** Stops listening; the words heard so far are recognised and start() resolves. */
    @PluginMethod
    public void stop(PluginCall call) {
        main.post(() -> {
            if (recognizer != null) {
                recognizer.stopListening();
            }
        });
        call.resolve();
    }

    /** Stops listening and discards the result; start() rejects with CANCELLED. */
    @PluginMethod
    public void cancel(PluginCall call) {
        main.post(() -> finishWithError("CANCELLED", "Voice input was cancelled."));
        call.resolve();
    }

    @Override
    protected void handleOnPause() {
        // Lifecycle callbacks run on the main thread. Never keep the microphone open in the background.
        finishWithError("CANCELLED", "Voice input stopped because the app was paused.");
        super.handleOnPause();
    }

    @Override
    protected void handleOnDestroy() {
        finishWithError("CANCELLED", "Voice input stopped because the app was closed.");
        super.handleOnDestroy();
    }

    // ------------------------------------------------------------------

    private String unavailableReason() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
            return "android_version";
        }
        if (!getContext().getPackageManager().hasSystemFeature(PackageManager.FEATURE_MICROPHONE)) {
            return "no_microphone";
        }
        if (!SpeechRecognizer.isOnDeviceRecognitionAvailable(getContext())) {
            return "no_on_device_recognizer";
        }
        return null;
    }

    private void startOnMainThread(PluginCall call, String language) {
        if (activeCall != null) {
            call.reject("Already listening.", "BUSY");
            return;
        }
        // The app may have been paused between start() and this point: never start in the background.
        if (!getActivity().getLifecycle().getCurrentState().isAtLeast(Lifecycle.State.RESUMED)) {
            call.reject("Voice input stopped because the app was paused.", "CANCELLED");
            return;
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
            call.reject("On-device speech recognition needs Android 12 or newer.", "UNAVAILABLE");
            return;
        }

        activeCall = call;
        try {
            SpeechRecognizer session = SpeechRecognizer.createOnDeviceSpeechRecognizer(getContext());
            recognizer = session;
            session.setRecognitionListener(new SessionListener(session));

            Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
            intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
            // Redundant with the on-device recogniser, kept as an explicit statement of intent.
            intent.putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true);
            intent.putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, getContext().getPackageName());
            if (language != null) {
                intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, language);
            }

            main.postDelayed(watchdog, MAX_SESSION_MS);
            session.startListening(intent);
        } catch (RuntimeException error) {
            finishWithError("ERROR", "Could not start speech recognition.");
        }
    }

    private void emitState(String state) {
        JSObject data = new JSObject();
        data.put("state", state);
        notifyListeners("state", data);
    }

    /** Ends the session with a result. Main thread only. */
    private void finishWithText(String text) {
        PluginCall call = activeCall;
        activeCall = null;
        releaseRecognizer();
        if (call == null) {
            return;
        }
        emitState("idle");
        String cleaned = text == null ? "" : text.trim();
        if (cleaned.isEmpty()) {
            call.reject("No speech was recognised.", "NO_SPEECH");
            return;
        }
        if (cleaned.length() > MAX_TEXT_CHARS) {
            cleaned = cleaned.substring(0, MAX_TEXT_CHARS);
        }
        JSObject result = new JSObject();
        result.put("text", cleaned);
        call.resolve(result);
    }

    /** Ends the session with an error (or does nothing if none is running). Main thread only. */
    private void finishWithError(String code, String message) {
        PluginCall call = activeCall;
        activeCall = null;
        releaseRecognizer();
        if (call != null) {
            emitState("idle");
            call.reject(message, code);
        }
    }

    /** Stops the watchdog and releases the recogniser (and with it the microphone). */
    private void releaseRecognizer() {
        main.removeCallbacks(watchdog);
        if (recognizer != null) {
            SpeechRecognizer old = recognizer;
            recognizer = null;
            try {
                old.cancel();
            } catch (RuntimeException ignored) {
                // already stopped
            }
            try {
                old.destroy();
            } catch (RuntimeException ignored) {
                // already released
            }
        }
    }

    private static String firstResult(Bundle bundle) {
        if (bundle == null) {
            return "";
        }
        ArrayList<String> matches = bundle.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
        return matches == null || matches.isEmpty() || matches.get(0) == null ? "" : matches.get(0);
    }

    private static String errorCode(int error) {
        switch (error) {
            case SpeechRecognizer.ERROR_NO_MATCH:
            case SpeechRecognizer.ERROR_SPEECH_TIMEOUT:
                return "NO_SPEECH";
            case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS:
                return "PERMISSION_DENIED";
            case SpeechRecognizer.ERROR_AUDIO:
                return "AUDIO";
            case SpeechRecognizer.ERROR_RECOGNIZER_BUSY:
            case SpeechRecognizer.ERROR_TOO_MANY_REQUESTS:
                return "BUSY";
            case SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED:
            case SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE:
                return "LANGUAGE_UNAVAILABLE";
            case SpeechRecognizer.ERROR_NETWORK:
            case SpeechRecognizer.ERROR_NETWORK_TIMEOUT:
            case SpeechRecognizer.ERROR_SERVER:
            case SpeechRecognizer.ERROR_SERVER_DISCONNECTED:
                // On-device service failed or disconnected; there is no network fallback.
                return "UNAVAILABLE";
            default:
                return "ERROR";
        }
    }

    /** Listener bound to one recogniser; callbacks from an old session are ignored. */
    private final class SessionListener implements RecognitionListener {
        private final SpeechRecognizer session;

        SessionListener(SpeechRecognizer session) {
            this.session = session;
        }

        private boolean current() {
            return recognizer == session && activeCall != null;
        }

        @Override public void onReadyForSpeech(Bundle params) { if (current()) emitState("listening"); }
        @Override public void onBeginningOfSpeech() { if (current()) emitState("hearing"); }
        @Override public void onEndOfSpeech() { if (current()) emitState("processing"); }
        @Override public void onRmsChanged(float rmsdB) { }
        @Override public void onBufferReceived(byte[] buffer) { }
        @Override public void onEvent(int eventType, Bundle params) { }

        @Override
        public void onPartialResults(Bundle partialResults) {
            if (!current()) return;
            JSObject data = new JSObject();
            String text = firstResult(partialResults);
            data.put("text", text.length() > MAX_TEXT_CHARS ? text.substring(0, MAX_TEXT_CHARS) : text);
            notifyListeners("partialResult", data);
        }

        @Override
        public void onResults(Bundle results) {
            if (current()) finishWithText(firstResult(results));
        }

        @Override
        public void onError(int error) {
            if (current()) finishWithError(errorCode(error), "Speech recognition error " + error + ".");
        }
    }
}
